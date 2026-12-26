/**
 * Automatic submission for Pro customers.
 *
 * The owner turns it on once for the workspace. A worker (runners/auto) then takes their approved,
 * prepared submissions one at a time, files each form in a c0mpute browser rented for that customer
 * alone, and reports back here. This module decides what may be worked: who has it on and paid, what
 * is left of the allowance, which directories are worth trying, and what counts as submitted.
 *
 * - Allowance: AUTO_PER_PERIOD tries in AUTO_PERIOD_DAYS. A try is a directory the worker opened,
 *   whatever came of it. Directories known not to work are not tried, so they use nothing.
 * - Outlook: what happened at a directory last time, for anyone. A CAPTCHA or a paid-only form is the
 *   same for every customer.
 * - Recipe: which approved fact goes in which field of a directory's form. Facts are named, never
 *   stored, so a recipe holds nothing of the customer it was learned from.
 * - Mailbox: an address of ours per workspace for the accounts directories ask for. Its mail is
 *   passed on to the owner, so the accounts are theirs; passwords are not kept.
 */
import { randomBytes } from 'node:crypto';
import { all, one, run, type Db } from './db.js';
import type { Billing } from './billing.js';
import * as ledger from './ledger.js';
import { newId, nowIso, SubmitFleetError } from './util.js';
import type { Actor } from './workspaces.js';

export const AUTO_PERIOD_DAYS = 30;
const LEASE_MS = 25 * 60_000;
const MAIL_DOMAIN = 'in.submitfleet.com';
/** An outlook is believed for this long, then the directory is tried again. */
const OUTLOOK_DAYS = 90;

export const OUTLOOKS = ['works', 'captcha', 'sso', 'paid', 'no_form', 'blocked', 'community', 'unclear'] as const;
export type Outlook = (typeof OUTLOOKS)[number];
const BAD: Outlook[] = ['captcha', 'sso', 'paid', 'no_form', 'blocked', 'community'];
export const RUN_STATUSES = ['submitted', 'unconfirmed', 'needs_human', 'skipped', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
const COMMUNITY = /(^|\.)(reddit\.com|news\.ycombinator\.com|lobste\.rs|indiehackers\.com|facebook\.com|discord\.(com|gg)|t\.me|x\.com|twitter\.com|linkedin\.com)$/i;

export interface AutoConfig {
  runnerKey?: string;
  perPeriod: number;
  /** Workspaces another runner of ours already works: two would list a product twice. */
  elsewhere?: string[];
}
export const autoFromEnv = (env: NodeJS.ProcessEnv = process.env): AutoConfig => ({
  runnerKey: env.SUBMITFLEET_RUNNER_KEY || undefined,
  perPeriod: Math.max(0, Math.floor(Number(env.SUBMITFLEET_AUTO_PER_PERIOD ?? 100))) || 0,
  elsewhere: (env.SUBMITFLEET_AUTO_ELSEWHERE ?? '').split(',').map((s) => s.trim()).filter(Boolean),
});

export interface FinishInput {
  status: RunStatus;
  reason?: string | null;
  listing_url?: string | null;
  /** The directory's own words on the page after the form was sent. Required for `submitted`. */
  confirmation?: string | null;
  outlook?: Outlook | null;
  recipe?: Record<string, unknown> | null;
  account?: { email: string; username?: string | null } | null;
}

const https = (u: string | null | undefined) => {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' || x.protocol === 'http:' ? x : null;
  } catch {
    return null;
  }
};

export class Auto {
  constructor(
    private db: Db,
    private billing: () => Billing,
    readonly config: AutoConfig,
    private now: () => number = Date.now,
  ) {}

  private ago = (days: number) => new Date(this.now() - days * 86_400_000).toISOString();
  private async used(ws: string): Promise<number> {
    return Number((await one<{ n: number }>(this.db, "SELECT COUNT(*) AS n FROM auto_runs WHERE workspace_id = ? AND started_at > ? AND status <> 'released'", ws, this.ago(AUTO_PERIOD_DAYS)))?.n ?? 0);
  }

  // ── The customer's side ──

  async status(ws: string) {
    const s = await one<{ enabled: number; mailbox: string; consent_at: string; forward_to: string | null }>(this.db, 'SELECT enabled, mailbox, consent_at, forward_to FROM auto_settings WHERE workspace_id = ?', ws);
    const pro = await this.billing().isPro(ws);
    const used = await this.used(ws);
    const admin = await this.billing().isAdmin(ws);
    const cols = 'r.id, r.status, r.reason, r.listing_url, r.confirmation, r.view_url, r.started_at, r.finished_at, r.intent_id, r.campaign_id, d.name, d.slug';
    const runs = await all<Record<string, unknown>>(this.db, `SELECT ${cols} FROM auto_runs r JOIN destinations d ON d.id = r.destination_id WHERE r.workspace_id = ? AND r.status <> 'released' ORDER BY r.started_at DESC LIMIT 50`, ws);
    return {
      available: Boolean(this.config.runnerKey) && this.config.perPeriod > 0,
      enabled: Boolean(s?.enabled),
      pro,
      elsewhere: Boolean(this.config.elsewhere?.includes(ws)),
      unlimited: admin,
      per_period: this.config.perPeriod,
      period_days: AUTO_PERIOD_DAYS,
      used,
      left: admin ? null : Math.max(0, this.config.perPeriod - used),
      mailbox: s?.mailbox ?? null,
      // null: the owner's sign-in email; '': kept, not passed on; else that address.
      forward_to: s?.forward_to ?? null,
      now: runs.filter((r) => r.status === 'running').map(({ view_url, name, started_at }) => ({ name, view_url, started_at })),
      runs: runs.filter((r) => r.status !== 'running').map(({ view_url: _v, ...r }) => r),
    };
  }

  async set(a: Actor, enabled: boolean, consent: boolean) {
    if (a.role !== 'owner') throw new SubmitFleetError('owner_required', 'only the owner can turn automatic submission on or off');
    if (enabled) {
      if (this.config.elsewhere?.includes(a.workspaceId)) throw new SubmitFleetError('invalid_state', 'Your campaigns are already being submitted.');
      if (!consent) throw new SubmitFleetError('invalid_request', 'agree to let SubmitFleet submit, create directory accounts and accept their terms for you');
      if (!(await this.billing().isPro(a.workspaceId))) throw new SubmitFleetError('payment_required', 'Automatic submission is part of Pro.');
    }
    const now = nowIso(this.now);
    await run(this.db, `INSERT INTO auto_settings (workspace_id, enabled, consent_by, consent_at, mailbox, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (workspace_id) DO UPDATE SET enabled = excluded.enabled, consent_by = excluded.consent_by, consent_at = excluded.consent_at, updated_at = excluded.updated_at`,
      a.workspaceId, enabled ? 1 : 0, a.id, now, `go-${randomBytes(6).toString('hex')}@${MAIL_DOMAIN}`, now);
    return this.status(a.workspaceId);
  }

  /** Where directory mail to this workspace's mailbox is passed on: null = the owner's email, '' = nowhere. */
  async setForward(a: Actor, to: string | null) {
    if (a.role !== 'owner') throw new SubmitFleetError('owner_required', 'only the owner can change where directory mail goes');
    const v = to === null ? null : to.trim().toLowerCase();
    const n = await run(this.db, 'UPDATE auto_settings SET forward_to = ?, updated_at = ? WHERE workspace_id = ?', v, nowIso(this.now), a.workspaceId);
    if (!n) throw new SubmitFleetError('invalid_state', 'turn automatic submission on first');
    return this.status(a.workspaceId);
  }

  // ── The worker's side ──

  /** One submission to do next, for the workspace that has waited longest, or null. */
  async claim(worker: string, engine = 1): Promise<{ run_id: string; intent_id: string; workspace_id: string; mailbox: string; recipe: unknown; account: { email: string; username: string | null } | null } | null> {
    const now = nowIso(this.now);
    // A worker that died leaves its run open. It may have sent the form, so it is never tried again.
    await run(this.db, "UPDATE auto_runs SET status = 'unconfirmed', reason = 'the browser session ended early', finished_at = ?, view_url = NULL WHERE status = 'running' AND lease_expires_at < ?", now, now);
    const waiting = await all<{ workspace_id: string; mailbox: string }>(
      this.db,
      `SELECT s.workspace_id, s.mailbox FROM auto_settings s JOIN workspaces w ON w.id = s.workspace_id
       WHERE s.enabled = 1 AND w.paused = 0 AND NOT EXISTS (SELECT 1 FROM auto_runs r WHERE r.workspace_id = s.workspace_id AND r.status = 'running')
       ORDER BY COALESCE((SELECT MAX(started_at) FROM auto_runs r WHERE r.workspace_id = s.workspace_id), '') LIMIT 50`,
    );
    for (const w of waiting) {
      if (this.config.elsewhere?.includes(w.workspace_id) || !(await this.billing().isPro(w.workspace_id))) continue;
      if ((await this.used(w.workspace_id)) >= this.config.perPeriod && !(await this.billing().isAdmin(w.workspace_id))) continue;
      const rows = await all<{ id: string; campaign_id: string; destination_id: string; submission_url: string | null; outlook: string | null; recipe_json: string | null }>(
        this.db,
        `SELECT i.id, i.campaign_id, i.destination_id, d.submission_url, m.outlook, m.recipe_json
         FROM intents i JOIN campaigns c ON c.id = i.campaign_id JOIN destinations d ON d.id = i.destination_id
         LEFT JOIN directory_memory m ON m.destination_id = d.id
         WHERE i.workspace_id = ? AND i.state = 'needs_human' AND i.mode = 'assisted' AND c.status = 'running'
           AND d.submission_url IS NOT NULL AND d.fee_status <> 'paid'
           AND NOT EXISTS (SELECT 1 FROM auto_runs r WHERE r.intent_id = i.id AND NOT (r.status = 'needs_human' AND r.engine < ?))
           AND (m.outlook IS NULL OR m.outlook_at < ? OR m.outlook NOT IN ('captcha', 'sso', 'paid', 'no_form', 'blocked', 'community'))
         ORDER BY (m.outlook = 'works') DESC, (m.recipe_json IS NOT NULL) DESC, (d.kind = 'launch') DESC, (COALESCE(d.domain_rating, 0) >= 80), COALESCE(d.domain_rating, 0) DESC LIMIT 40`,
        w.workspace_id, engine, this.ago(OUTLOOK_DAYS),
      );
      for (const i of rows) {
        const url = https(i.submission_url);
        if (!url || COMMUNITY.test(url.hostname)) continue;
        // Stopped before anything was sent, by a worker that knew less: this try takes that one's place.
        await run(this.db, "DELETE FROM auto_runs WHERE intent_id = ? AND status = 'needs_human' AND engine < ?", i.id, engine);
        const id = newId('run');
        // The unique index on intent_id settles two workers reaching for the same one.
        const n = await run(this.db, `INSERT INTO auto_runs (id, workspace_id, campaign_id, intent_id, destination_id, status, worker, engine, lease_expires_at, started_at)
          VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?) ON CONFLICT DO NOTHING`, id, w.workspace_id, i.campaign_id, i.id, i.destination_id, worker, engine, new Date(this.now() + LEASE_MS).toISOString(), now);
        if (!n) continue;
        const account = await one<{ email: string; username: string | null }>(this.db, 'SELECT email, username FROM directory_accounts WHERE workspace_id = ? AND destination_id = ?', w.workspace_id, i.destination_id);
        return { run_id: id, intent_id: i.id, workspace_id: w.workspace_id, mailbox: w.mailbox, recipe: i.recipe_json ? JSON.parse(i.recipe_json) : null, account };
      }
    }
    return null;
  }

  private async open(runId: string) {
    const r = await one<{ id: string; workspace_id: string; intent_id: string; destination_id: string }>(this.db, "SELECT id, workspace_id, intent_id, destination_id FROM auto_runs WHERE id = ? AND status = 'running'", runId);
    if (!r) throw new SubmitFleetError('not_found', 'run');
    return r;
  }

  /** The link the owner can watch the browser on, while it works. Watch only: the worker sends no other kind. */
  async watch(runId: string, viewUrl: string | null) {
    await this.open(runId);
    const u = viewUrl ? https(viewUrl) : null;
    if (viewUrl && (u?.protocol !== 'https:' || u.hostname !== 'c0mpute.com')) throw new SubmitFleetError('invalid_request', 'not a c0mpute link');
    await run(this.db, 'UPDATE auto_runs SET view_url = ? WHERE id = ?', u?.href ?? null, runId);
  }

  /** Nothing was opened (no browser to rent, say): forget the run, so it is free to try later. */
  async release(runId: string) {
    const r = await this.open(runId);
    await run(this.db, 'DELETE FROM auto_runs WHERE id = ?', r.id);
  }

  async finish(runId: string, f: FinishInput) {
    const r = await this.open(runId);
    let status = f.status;
    const confirmation = f.confirmation?.replace(/\s+/g, ' ').trim().slice(0, 300) || null;
    // Submitted is what the directory said, not what a worker or a model thinks.
    if (status === 'submitted' && !confirmation) status = 'unconfirmed';
    const listing = https(f.listing_url)?.href ?? null;
    const now = nowIso(this.now);
    const reason = f.reason?.slice(0, 300) ?? null;
    const n = await run(this.db, "UPDATE auto_runs SET status = ?, reason = ?, listing_url = ?, confirmation = ?, view_url = NULL, finished_at = ? WHERE id = ? AND status = 'running'", status, reason, listing, confirmation, now, runId);
    if (!n) throw new SubmitFleetError('not_found', 'run');
    if (f.outlook || f.recipe || status === 'submitted') {
      await run(this.db, `INSERT INTO directory_memory (destination_id, outlook, outlook_at, recipe_json) VALUES (?, ?, ?, ?)
        ON CONFLICT (destination_id) DO UPDATE SET outlook = COALESCE(excluded.outlook, outlook), outlook_at = CASE WHEN excluded.outlook IS NULL THEN outlook_at ELSE excluded.outlook_at END, recipe_json = COALESCE(excluded.recipe_json, recipe_json)`,
        r.destination_id, status === 'submitted' ? 'works' : (f.outlook ?? null), now, f.recipe ? JSON.stringify(f.recipe) : null);
    }
    if (f.account?.email) {
      await run(this.db, `INSERT INTO directory_accounts (workspace_id, destination_id, email, username, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (workspace_id, destination_id) DO UPDATE SET email = excluded.email, username = excluded.username`, r.workspace_id, r.destination_id, f.account.email, f.account.username ?? null, now);
    }
    if (status === 'submitted') {
      const i = await ledger.getIntent(this.db, r.workspace_id, r.intent_id);
      if (i.state === 'needs_human') {
        await ledger.transition(this.db, i, 'submitted', { external_action_performed: true, receipt_id: `auto:${runId}`, listing_url: listing, submitted_at: now, reason_code: 'auto_submitted', evidence: { by: 'auto', run: runId, confirmation } });
      }
    }
    return { status };
  }

  /** What our own campaigns already found out about directories. */
  async learn(items: Array<{ slug: string; outlook: Outlook }>): Promise<number> {
    let n = 0;
    for (const i of items) {
      n += await run(this.db, `INSERT INTO directory_memory (destination_id, outlook, outlook_at) SELECT id, ?, ? FROM destinations WHERE slug = ?
        ON CONFLICT (destination_id) DO UPDATE SET outlook = excluded.outlook, outlook_at = excluded.outlook_at WHERE outlook IS NOT 'works' OR excluded.outlook = 'works'`, i.outlook, nowIso(this.now), i.slug);
    }
    return n;
  }

  /** Whose mailbox this is, and where its mail is passed on. */
  /** Who gets a directory's mail to this address; email '' means the workspace keeps it to itself. */
  async mailboxOwner(address: string): Promise<{ workspace_id: string; email: string } | null> {
    return one(this.db, `SELECT s.workspace_id, COALESCE(s.forward_to, u.email) AS email FROM auto_settings s JOIN memberships m ON m.workspace_id = s.workspace_id AND m.role = 'owner' JOIN users u ON u.id = m.user_id WHERE s.mailbox = ? ORDER BY m.created_at LIMIT 1`, address.trim().toLowerCase());
  }
}

export const isBad = (o: Outlook) => BAD.includes(o);
