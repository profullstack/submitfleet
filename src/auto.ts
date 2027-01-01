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
const SQL_BAD = BAD.map((o) => `'${o}'`).join(', ');
/** What a worker that has learned more may look at again. A paid form and a community stay shut whatever it knows. */
const SQL_REOPEN = "'captcha', 'sso', 'no_form', 'blocked'";
/**
 * From this engine on, a form that was sent and never confirmed gets one second look: the engine reads the
 * site's own answer, and a directory that already has the product says so, which is a confirmation.
 */
const SECOND_LOOK = 5;
/** One claim in this many is spent on a directory nobody has tried yet. */
const EXPLORE_EVERY = 4;
/** This many tries in a row without a confirmation, for any product, and a directory goes to the back of the line. */
const STUCK_AFTER = 3;
/** How long an owner has to open a browser they asked for, and then to finish in it. */
const HANDOFF_WAIT_MS = 30 * 60_000;
const HANDOFF_LEASE_MS = 30 * 60_000;
/**
 * A run a newer engine may take the place of: one that stopped or broke before anything was sent, and, once, an
 * older engine's form that was never confirmed. `r` is the run, the two parameters are the asking engine.
 */
const again = (r: string) => `((${r}.status IN ('needs_human', 'failed') AND ${r}.engine < ?) OR (${r}.status = 'unconfirmed' AND ${r}.engine < ${SECOND_LOOK} AND ? >= ${SECOND_LOOK}))`;
/**
 * When a run's finding leaves a directory's outlook as it was: it found nothing, or it found only `unclear` at a
 * directory whose form has been filed and confirmed. One product's trouble there (its badge is not up yet, its
 * mail did not arrive) says nothing about the directory; a CAPTCHA or a paid-only form does, and replaces it.
 */
const KEEPS = "(excluded.outlook IS NULL OR (outlook = 'works' AND excluded.outlook = 'unclear'))";
export const RUN_STATUSES = ['submitted', 'unconfirmed', 'needs_human', 'skipped', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
const COMMUNITY = /(^|\.)(reddit\.com|news\.ycombinator\.com|lobste\.rs|indiehackers\.com|facebook\.com|discord\.(com|gg)|t\.me|x\.com|twitter\.com|linkedin\.com)$/i;

export interface AutoConfig {
  runnerKey?: string;
  perPeriod: number;
  /** Workspaces another runner of ours already works: two would list a product twice. */
  elsewhere?: string[];
  /** Browsers an admin's own workspace may have open at once, each on a different directory. A customer has one. */
  lanes?: number;
}
export const autoFromEnv = (env: NodeJS.ProcessEnv = process.env): AutoConfig => ({
  runnerKey: env.SUBMITFLEET_RUNNER_KEY || undefined,
  perPeriod: Math.max(0, Math.floor(Number(env.SUBMITFLEET_AUTO_PER_PERIOD ?? 100))) || 0,
  elsewhere: (env.SUBMITFLEET_AUTO_ELSEWHERE ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  lanes: Math.max(1, Math.min(12, Math.floor(Number(env.SUBMITFLEET_AUTO_LANES ?? 3)) || 3)),
});

/** Where a prepared submission stands with automatic submission on. `person`: only its owner can finish it. */
export interface Standing {
  state: 'waiting' | 'queued' | 'working' | 'sent' | 'held' | 'person' | 'closed';
  why: string | null;
}
interface StandingRow { mode: string; campaign: string; run: string | null; again: number; paid: number; shut: string | null; reason: string | null }
/** Shut for everyone, a person included: there is nothing free to file there. */
const NOTHING_THERE = ['paid', 'no_form'];
function standing(r: StandingRow, on: boolean): Standing {
  if (!on || r.mode !== 'assisted') return { state: 'waiting', why: null };
  if (r.run === 'running') return { state: 'working', why: null };
  if (r.run === 'unconfirmed' && !r.again) return { state: 'sent', why: null };
  if (r.campaign !== 'running') return { state: 'held', why: null };
  if (!r.paid && r.again && !r.shut) return { state: 'queued', why: null };
  const why = (r.paid || r.shut === 'paid' ? CLOSED.paid : r.shut ? CLOSED[r.shut as Outlook] ?? r.shut : null) ?? plain(r.reason);
  return { state: r.paid || r.run === 'skipped' || NOTHING_THERE.includes(r.shut ?? '') ? 'closed' : 'person', why };
}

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

export interface Job {
  run_id: string;
  intent_id: string;
  workspace_id: string;
  mailbox: string;
  recipe: unknown;
  account: { email: string; username: string | null } | null;
  /** The owner is waiting to finish this one: fill what can be filled, then hand over the browser. */
  handoff?: boolean;
}

export class Auto {
  constructor(
    private db: Db,
    private billing: () => Billing,
    readonly config: AutoConfig,
    private now: () => number = Date.now,
  ) {}

  private ago = (days: number) => new Date(this.now() - days * 86_400_000).toISOString();
  /** Automatic submissions in the current period. What a Full launch filed before it ended is not held against Pro. */
  private async used(ws: string): Promise<number> {
    const full = await this.billing().fullUntil(ws);
    const since = [this.ago(AUTO_PERIOD_DAYS), full && Date.parse(full) <= this.now() ? full : ''].sort().pop()!;
    return Number((await one<{ n: number }>(this.db, "SELECT COUNT(*) AS n FROM auto_runs WHERE workspace_id = ? AND started_at > ? AND status <> 'released'", ws, since))?.n ?? 0);
  }

  // ── The customer's side ──

  async status(ws: string) {
    const s = await one<{ enabled: number; mailbox: string; consent_at: string; forward_to: string | null }>(this.db, 'SELECT enabled, mailbox, consent_at, forward_to FROM auto_settings WHERE workspace_id = ?', ws);
    const pro = await this.billing().isPro(ws);
    const used = await this.used(ws);
    const unlimited = await this.billing().isFull(ws);
    const cols = 'r.id, r.status, r.reason, r.listing_url, r.confirmation, r.view_url, r.started_at, r.finished_at, r.intent_id, r.campaign_id, d.name, d.slug';
    const runs = await all<Record<string, unknown>>(this.db, `SELECT ${cols} FROM auto_runs r JOIN destinations d ON d.id = r.destination_id WHERE r.workspace_id = ? AND r.status <> 'released' ORDER BY r.started_at DESC LIMIT 50`, ws);
    return {
      available: Boolean(this.config.runnerKey) && this.config.perPeriod > 0,
      enabled: Boolean(s?.enabled),
      pro,
      elsewhere: Boolean(this.config.elsewhere?.includes(ws)),
      unlimited,
      per_period: this.config.perPeriod,
      period_days: AUTO_PERIOD_DAYS,
      used,
      left: unlimited ? null : Math.max(0, this.config.perPeriod - used),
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

  /** The newest engine a worker has asked with: what the overview calls "still to be tried" depends on it. */
  private engine = 1;
  private claims = 0;
  private async newest(): Promise<number> {
    const ran = Number((await one<{ e: number }>(this.db, 'SELECT MAX(engine) AS e FROM auto_runs'))?.e ?? 1);
    return Math.max(this.engine, ran);
  }

  /** One submission to do next, for the workspace that has waited longest, or null. */
  async claim(worker: string, engine = 1, handoff = false, boot = false): Promise<Job | null> {
    const now = nowIso(this.now);
    this.engine = Math.max(this.engine, engine);
    const n = this.claims++ % EXPLORE_EVERY;
    const explore = n === EXPLORE_EVERY - 1;
    // Half the claims go by campaign, the one that has waited longest first: a campaign started now is seen to move.
    const turn = n === 1 || n === 2;
    // A worker that died leaves its run open. It may have sent the form, so it is never tried again.
    // `boot`: this worker has just started, so a run still open under its name is such a one, whatever its lease says.
    await run(this.db, "UPDATE auto_runs SET status = 'unconfirmed', reason = 'the browser session ended early', finished_at = ?, view_url = NULL WHERE status = 'running' AND (lease_expires_at < ? OR (? AND worker = ?))", now, now, boot ? 1 : 0, worker);
    await run(this.db, "UPDATE handoffs SET status = 'closed', link = NULL WHERE status IN ('working', 'ready') AND NOT EXISTS (SELECT 1 FROM auto_runs r WHERE r.id = handoffs.run_id AND r.status = 'running')");
    if (handoff) {
      const job = await this.claimHandoff(worker, engine, now);
      if (job) return job;
    }
    const waiting = await all<{ workspace_id: string; mailbox: string; running: number }>(
      this.db,
      `SELECT s.workspace_id, s.mailbox, (SELECT COUNT(*) FROM auto_runs r WHERE r.workspace_id = s.workspace_id AND r.status = 'running') AS running
       FROM auto_settings s JOIN workspaces w ON w.id = s.workspace_id
       WHERE s.enabled = 1 AND w.paused = 0
       ORDER BY COALESCE((SELECT MAX(started_at) FROM auto_runs r WHERE r.workspace_id = s.workspace_id), '') LIMIT 50`,
    );
    for (const w of waiting) {
      if (this.config.elsewhere?.includes(w.workspace_id) || !(await this.billing().isPro(w.workspace_id))) continue;
      const admin = await this.billing().isAdmin(w.workspace_id);
      // A customer's sign-ins live in one browser. Our own workspace has thousands to file, so it gets several.
      if (Number(w.running) >= (admin ? (this.config.lanes ?? 3) : 1)) continue;
      if (!(await this.billing().isFull(w.workspace_id)) && (await this.used(w.workspace_id)) >= this.config.perPeriod) continue;
      const rows = await all<{ id: string; campaign_id: string; destination_id: string; submission_url: string | null; outlook: string | null; recipe_json: string | null }>(
        this.db,
        `WITH ok AS (SELECT destination_id, MAX(started_at) AS at FROM auto_runs WHERE status = 'submitted' GROUP BY 1),
           stuck AS (SELECT r.destination_id FROM auto_runs r LEFT JOIN ok ON ok.destination_id = r.destination_id
             WHERE r.status IN ('needs_human', 'failed', 'unconfirmed') AND r.engine >= ? AND (ok.at IS NULL OR r.started_at > ok.at)
             GROUP BY 1 HAVING COUNT(*) >= ${STUCK_AFTER}),
           turns AS (SELECT campaign_id, MAX(started_at) AS at FROM auto_runs WHERE workspace_id = ? GROUP BY 1)
         SELECT i.id, i.campaign_id, i.destination_id, d.submission_url, m.outlook, m.recipe_json
         FROM intents i JOIN campaigns c ON c.id = i.campaign_id JOIN destinations d ON d.id = i.destination_id
         LEFT JOIN directory_memory m ON m.destination_id = d.id LEFT JOIN turns t ON t.campaign_id = c.id
         WHERE i.workspace_id = ? AND i.state = 'needs_human' AND i.mode = 'assisted' AND c.status = 'running'
           AND d.submission_url IS NOT NULL AND d.fee_status <> 'paid'
           AND NOT EXISTS (SELECT 1 FROM auto_runs r WHERE r.intent_id = i.id AND NOT ${again('r')})
           -- Two browsers on one directory would both make the customer's account there.
           AND NOT EXISTS (SELECT 1 FROM auto_runs x WHERE x.workspace_id = i.workspace_id AND x.destination_id = i.destination_id AND x.status = 'running')
           AND (m.outlook IS NULL OR m.outlook_at < ? OR m.outlook NOT IN (${SQL_BAD}) OR (m.engine < ? AND m.outlook IN (${SQL_REOPEN})))
         -- Known to work first. Every ${EXPLORE_EVERY}th claim goes to a directory nobody has tried whose HTML says the form
         -- can be filed: without that, new directories wait behind everything that already works.
         -- Before all that: a directory that keeps failing, whatever the product, waits behind the ones that may not.
         ORDER BY (i.destination_id IN (SELECT destination_id FROM stuck)),
           CASE WHEN ? THEN COALESCE(t.at, '') END, CASE WHEN ? THEN c.created_at END DESC,
           CASE WHEN ? THEN (m.outlook IS NULL AND d.auto_hint = 'likely') ELSE (m.outlook = 'works') END DESC,
           (m.outlook = 'works') DESC, (m.recipe_json IS NOT NULL) DESC, (m.outlook IS NULL AND d.auto_hint = 'likely') DESC, (d.auto_hint = 'unlikely'),
           (d.kind = 'launch') DESC, (COALESCE(d.domain_rating, 0) >= 80), COALESCE(d.domain_rating, 0) DESC LIMIT 60`,
        engine, w.workspace_id, w.workspace_id, engine, engine, this.ago(OUTLOOK_DAYS), engine, turn ? 1 : 0, turn ? 1 : 0, explore ? 1 : 0,
      );
      for (const i of rows) {
        const url = https(i.submission_url);
        if (!url || COMMUNITY.test(url.hostname)) continue;
        // An older engine's try that a newer one may repeat: this try takes its place.
        await run(this.db, `DELETE FROM auto_runs WHERE intent_id = ? AND ${again('auto_runs')}`, i.id, engine, engine);
        const id = newId('run');
        // The unique indexes settle two workers reaching for the same submission, or the same directory.
        const n = await run(this.db, `INSERT INTO auto_runs (id, workspace_id, campaign_id, intent_id, destination_id, status, worker, engine, lease_expires_at, started_at)
          VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?) ON CONFLICT DO NOTHING`, id, w.workspace_id, i.campaign_id, i.id, i.destination_id, worker, engine, new Date(this.now() + LEASE_MS).toISOString(), now);
        if (!n) continue;
        const account = await one<{ email: string; username: string | null }>(this.db, 'SELECT email, username FROM directory_accounts WHERE workspace_id = ? AND destination_id = ?', w.workspace_id, i.destination_id);
        return { run_id: id, intent_id: i.id, workspace_id: w.workspace_id, mailbox: w.mailbox, recipe: i.recipe_json ? JSON.parse(i.recipe_json) : null, account };
      }
    }
    return null;
  }

  /** A browser an owner asked for comes before the line: someone is waiting for it. One at a time per workspace. */
  private async claimHandoff(worker: string, engine: number, now: string): Promise<Job | null> {
    const asked = await all<{ intent_id: string; workspace_id: string; campaign_id: string; destination_id: string; mailbox: string; recipe_json: string | null; running: number }>(
      this.db,
      `SELECT h.intent_id, h.workspace_id, i.campaign_id, i.destination_id, s.mailbox, m.recipe_json,
         (SELECT COUNT(*) FROM auto_runs r WHERE r.workspace_id = h.workspace_id AND r.status = 'running') AS running
       FROM handoffs h JOIN intents i ON i.id = h.intent_id JOIN auto_settings s ON s.workspace_id = h.workspace_id AND s.enabled = 1
       JOIN workspaces w ON w.id = h.workspace_id AND w.paused = 0 LEFT JOIN directory_memory m ON m.destination_id = i.destination_id
       WHERE h.status = 'requested' AND h.requested_at > ? AND i.state = 'needs_human'
         AND NOT EXISTS (SELECT 1 FROM handoffs x WHERE x.workspace_id = h.workspace_id AND x.status IN ('working', 'ready'))
         AND NOT EXISTS (SELECT 1 FROM auto_runs x WHERE x.workspace_id = h.workspace_id AND x.destination_id = i.destination_id AND x.status = 'running')
       ORDER BY h.requested_at LIMIT 20`,
      new Date(this.now() - HANDOFF_WAIT_MS).toISOString(),
    );
    for (const h of asked) {
      if (this.config.elsewhere?.includes(h.workspace_id) || !(await this.billing().isPro(h.workspace_id))) continue;
      if (Number(h.running) >= ((await this.billing().isAdmin(h.workspace_id)) ? (this.config.lanes ?? 3) : 1)) continue;
      const id = newId('run');
      if (!(await run(this.db, "UPDATE handoffs SET status = 'working', run_id = ? WHERE intent_id = ? AND status = 'requested'", id, h.intent_id))) continue;
      await run(this.db, "DELETE FROM auto_runs WHERE intent_id = ? AND status <> 'running'", h.intent_id);
      const n = await run(this.db, `INSERT INTO auto_runs (id, workspace_id, campaign_id, intent_id, destination_id, status, worker, engine, lease_expires_at, started_at)
        VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?) ON CONFLICT DO NOTHING`, id, h.workspace_id, h.campaign_id, h.intent_id, h.destination_id, worker, engine, new Date(this.now() + LEASE_MS).toISOString(), now);
      if (!n) {
        await run(this.db, "UPDATE handoffs SET status = 'requested', run_id = NULL WHERE intent_id = ?", h.intent_id);
        continue;
      }
      const account = await one<{ email: string; username: string | null }>(this.db, 'SELECT email, username FROM directory_accounts WHERE workspace_id = ? AND destination_id = ?', h.workspace_id, h.destination_id);
      return { run_id: id, intent_id: h.intent_id, workspace_id: h.workspace_id, mailbox: h.mailbox, recipe: h.recipe_json ? JSON.parse(h.recipe_json) : null, account, handoff: true };
    }
    return null;
  }

  /** The owner wants to finish this one themselves, in a c0mpute browser with the form already filled in. */
  async askBrowser(a: Actor, intentId: string) {
    if (a.role !== 'owner') throw new SubmitFleetError('owner_required', 'only the owner can take over the browser');
    const i = await ledger.getIntent(this.db, a.workspaceId, intentId);
    if (i.state !== 'needs_human') throw new SubmitFleetError('invalid_state', `state is ${i.state}`);
    if (!(await this.on(a.workspaceId))) throw new SubmitFleetError('invalid_state', 'turn automatic submission on in Settings first');
    const d = await one<{ submission_url: string | null }>(this.db, 'SELECT submission_url FROM destinations WHERE id = ?', i.destination_id);
    const url = https(d?.submission_url);
    if (!url || COMMUNITY.test(url.hostname)) throw new SubmitFleetError('invalid_state', 'this one is posted by hand, from your own account');
    if (await one(this.db, "SELECT 1 AS x FROM auto_runs r WHERE r.intent_id = ? AND r.status = 'running' AND NOT EXISTS (SELECT 1 FROM handoffs h WHERE h.run_id = r.id)", intentId)) {
      throw new SubmitFleetError('invalid_state', 'it is being filed right now');
    }
    await run(this.db, `INSERT INTO handoffs (intent_id, workspace_id, requested_by, requested_at, status) VALUES (?, ?, ?, ?, 'requested')
      ON CONFLICT (intent_id) DO UPDATE SET requested_by = excluded.requested_by, requested_at = excluded.requested_at, status = 'requested', run_id = NULL, link = NULL, reason = NULL, expires_at = NULL
      WHERE handoffs.status NOT IN ('working', 'ready')`, intentId, a.workspaceId, a.id, nowIso(this.now));
    return this.browserState(a, intentId);
  }

  /** What the owner sees while they wait. The link opens the browser with full control, so only the owner gets it. */
  async browserState(a: Actor, intentId: string) {
    if (a.role !== 'owner') throw new SubmitFleetError('owner_required', 'only the owner can take over the browser');
    const h = await one<{ status: string; link: string | null; reason: string | null; expires_at: string | null; requested_at: string }>(
      this.db, 'SELECT status, link, reason, expires_at, requested_at FROM handoffs WHERE intent_id = ? AND workspace_id = ?', intentId, a.workspaceId);
    if (!h) return { status: 'none' as const, link: null, reason: null, expires_at: null };
    const late = h.status === 'requested' && Date.parse(h.requested_at) < this.now() - HANDOFF_WAIT_MS;
    return { status: late ? 'closed' : h.status, link: h.link, reason: h.reason, expires_at: h.expires_at };
  }

  async closeBrowser(a: Actor, intentId: string) {
    if (a.role !== 'owner') throw new SubmitFleetError('owner_required', 'only the owner can close the browser');
    await run(this.db, "UPDATE handoffs SET status = 'closed', link = NULL WHERE intent_id = ? AND workspace_id = ?", intentId, a.workspaceId);
    return this.browserState(a, intentId);
  }

  /** The worker has gone as far as it can: here is the browser. */
  async handOver(runId: string, link: string, reason: string | null, expiresAt: string) {
    await this.open(runId);
    const u = https(link);
    if (u?.protocol !== 'https:' || u.hostname !== 'c0mpute.com' || !u.pathname.startsWith('/browse')) throw new SubmitFleetError('invalid_request', 'not a c0mpute browser link');
    const until = new Date(Math.min(Date.parse(expiresAt) || 0, this.now() + HANDOFF_LEASE_MS)).toISOString();
    await run(this.db, "UPDATE handoffs SET status = 'ready', link = ?, reason = ?, expires_at = ? WHERE run_id = ? AND status = 'working'", u.href, reason?.slice(0, 300) ?? null, until, runId);
    await run(this.db, 'UPDATE auto_runs SET lease_expires_at = ? WHERE id = ?', new Date(this.now() + HANDOFF_LEASE_MS + 5 * 60_000).toISOString(), runId);
    return this.handedOver(runId);
  }

  /** Whether the owner still has the browser: no longer once they say how it went, or close it. */
  async handedOver(runId: string): Promise<{ open: boolean }> {
    return { open: Boolean(await one(this.db, "SELECT 1 AS x FROM handoffs h JOIN intents i ON i.id = h.intent_id WHERE h.run_id = ? AND h.status = 'ready' AND h.expires_at > ? AND i.state = 'needs_human'", runId, nowIso(this.now))) };
  }

  private async on(ws: string): Promise<boolean> {
    const s = await one<{ enabled: number }>(this.db, 'SELECT enabled FROM auto_settings WHERE workspace_id = ?', ws);
    return Boolean(s?.enabled) && Boolean(this.config.runnerKey) && !this.config.elsewhere?.includes(ws) && (await this.billing().isPro(ws));
  }

  private standingSql(e: number) {
    return {
      cols: `i.mode, c.status AS campaign, r.status AS run, (r.id IS NULL OR ${again('r')}) AS again,
         (d.submission_url IS NULL OR d.fee_status = 'paid') AS paid,
         CASE WHEN m.outlook IN (${SQL_BAD}) AND m.outlook_at >= ? AND NOT (m.engine < ? AND m.outlook IN (${SQL_REOPEN})) THEN m.outlook END AS shut,
         CASE WHEN r.status IN ('needs_human', 'failed', 'skipped') THEN r.reason END AS reason`,
      from: `FROM intents i JOIN campaigns c ON c.id = i.campaign_id JOIN destinations d ON d.id = i.destination_id
       LEFT JOIN auto_runs r ON r.intent_id = i.id LEFT JOIN directory_memory m ON m.destination_id = d.id`,
      args: [e, e, this.ago(OUTLOOK_DAYS), e],
    };
  }

  /** Where each prepared submission of a campaign stands, by submission id. */
  async standings(ws: string, campaignId: string): Promise<{ automatic: boolean; of: Map<string, Standing> }> {
    const on = await this.on(ws);
    const q = this.standingSql(await this.newest());
    const rows = await all<StandingRow & { id: string }>(this.db, `SELECT i.id, ${q.cols} ${q.from} WHERE i.workspace_id = ? AND i.campaign_id = ? AND i.state = 'needs_human'`, ...q.args, ws, campaignId);
    return { automatic: on, of: new Map(rows.map((r) => [r.id, standing(r, on)])) };
  }

  /**
   * The workspace at a glance. With automatic submission on, a prepared submission is not waiting for its
   * owner: it is in line for a browser, being filed, sent, or closed because the directory cannot be filed
   * automatically (and then it says why).
   */
  async overview(ws: string) {
    const on = await this.on(ws);
    const q = this.standingSql(await this.newest());
    const rows = await all<StandingRow & { state: string; n: number }>(
      this.db,
      `SELECT i.state, ${q.cols}, COUNT(*) AS n ${q.from} WHERE i.workspace_id = ? GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
      ...q.args, ws,
    );
    const out = { automatic: on, waiting: 0, queued: 0, working: 0, sent: 0, held: 0, closed: 0, person: 0, submitted: 0, live: 0, total: 0, closed_why: [] as Array<{ why: string; n: number }> };
    const why = new Map<string, number>();
    for (const r of rows) {
      const n = Number(r.n);
      out.total += n;
      if (r.state === 'published_verified') { out.live += n; continue; }
      if (['submitted', 'scheduled', 'under_review'].includes(r.state)) { out.submitted += n; continue; }
      if (r.state === 'uncertain') { out.sent += n; continue; }
      if (r.state !== 'needs_human') continue;
      const s = standing(r, on);
      if (s.state !== 'closed' && s.state !== 'person') { out[s.state] += n; continue; }
      out.closed += n;
      if (s.state === 'person') out.person += n;
      why.set(s.why!, (why.get(s.why!) ?? 0) + n);
    }
    out.closed_why = [...why].map(([w, n]) => ({ why: w, n })).sort((a, b) => b.n - a.n).slice(0, 12);
    return out;
  }

  private async open(runId: string) {
    const r = await one<{ id: string; workspace_id: string; intent_id: string; destination_id: string; engine: number }>(this.db, "SELECT id, workspace_id, intent_id, destination_id, engine FROM auto_runs WHERE id = ? AND status = 'running'", runId);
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
    await run(this.db, "UPDATE handoffs SET status = 'requested', run_id = NULL, link = NULL WHERE run_id = ? AND status IN ('working', 'ready')", r.id);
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
    await run(this.db, "UPDATE handoffs SET status = 'closed', link = NULL WHERE run_id = ?", runId);
    if (f.outlook || f.recipe || status === 'submitted') {
      // Which engine saw it: one that has learned more since may open the directory again.
      await run(this.db, `INSERT INTO directory_memory (destination_id, outlook, outlook_at, recipe_json, engine) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (destination_id) DO UPDATE SET outlook = CASE WHEN ${KEEPS} THEN outlook ELSE excluded.outlook END, outlook_at = CASE WHEN ${KEEPS} THEN outlook_at ELSE excluded.outlook_at END,
          engine = CASE WHEN ${KEEPS} THEN engine ELSE excluded.engine END, recipe_json = COALESCE(excluded.recipe_json, recipe_json)`,
        r.destination_id, status === 'submitted' ? 'works' : (f.outlook ?? null), now, f.recipe ? JSON.stringify(f.recipe) : null, Number(r.engine) || 1);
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

/** Why a directory is closed to automatic submission, in the owner's words. */
const CLOSED: Partial<Record<Outlook, string>> = {
  paid: 'only paid listings',
  sso: 'signs in with Google or GitHub only',
  captcha: 'a CAPTCHA we could not pass',
  no_form: 'no submission form found',
  blocked: 'the site refuses automated browsers',
  community: 'a community, left to people',
};
/** A run's reason without the part that differs from form to form, so the same kind of stop counts together. */
const KINDS: Array<[RegExp, string]> = [
  [/^the form asks for\b/, 'the form asks for something the profile does not have'],
  [/^sign-up asks for\b/, 'sign-up asks for something the profile does not have'],
  [/^the form refused it\b/, 'the form refused what was sent'],
  [/^could not finish signing in\b/, 'could not finish signing in'],
  [/^browser trouble\b/, 'the site did not load'],
];
const plain = (reason: string | null) => {
  const r = reason ?? 'not filed';
  return (KINDS.find(([re]) => re.test(r))?.[1] ?? r).slice(0, 80);
};
