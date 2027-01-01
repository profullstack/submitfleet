/**
 * What SubmitFleet charges for. The product is the prepared submission: every field of a
 * directory's form, ready to paste (or for an agent to file). An account opens FREE_SUBMISSIONS
 * of them for nothing; after that it takes Pro, bought through CoinPay's hosted checkout (any
 * coin or PayPal), or a Full launch: the whole catalog, uncapped, for FULL_DAYS. There is no card on file and nothing renews by itself: a payment adds Pro
 * days through Rewards.grantProDays(), the same path credit codes and invites use.
 *
 * Billing is on when the CoinPay key is configured, so a self-hosted copy is not metered.
 */
import { CoinPay, readWebhook, verifyWebhook } from '@profullstack/coinpay-onboard';
import { all, one, run, type Db } from './db.js';
import type { Rewards } from './rewards.js';
import { nowIso, SubmitFleetError } from './util.js';

const PROPERTY = 'submitfleet.pwa.pit.world';
const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export interface BillingConfig {
  apiKey?: string;
  webhookSecret?: string;
  priceUsd: number;
  days: number;
  freeSubmissions: number;
  /** Full launch: the whole catalog, with no cap on automatic submissions while it runs. */
  fullPriceUsd?: number;
  fullDays?: number;
  /** User ids that run this server: everything, without paying and without limits. */
  admins?: string[];
  /** The hosted checkout, replaceable in tests. */
  checkout?: (o: Parameters<CoinPay['createCheckoutSession']>[0]) => Promise<{ url: string }>;
}

export const PLANS = ['pro', 'full'] as const;
export type PaidPlan = (typeof PLANS)[number];

export function billingFromEnv(env: NodeJS.ProcessEnv = process.env): BillingConfig {
  return {
    apiKey: env.COINPAY_API_KEY || undefined,
    webhookSecret: env.COINPAY_WEBHOOK_SECRET || undefined,
    priceUsd: num(env.SUBMITFLEET_PRO_USD, 19) || 19,
    days: Math.floor(num(env.SUBMITFLEET_PRO_DAYS, 30)) || 30,
    freeSubmissions: Math.floor(num(env.SUBMITFLEET_FREE_SUBMISSIONS, 10)),
    fullPriceUsd: num(env.SUBMITFLEET_FULL_USD, 199) || 199,
    fullDays: Math.floor(num(env.SUBMITFLEET_FULL_DAYS, 90)) || 90,
    admins: (env.SUBMITFLEET_ADMIN_USERS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

export class Billing {
  constructor(
    private db: Db,
    private rewards: () => Rewards,
    readonly config: BillingConfig,
    private now: () => number = Date.now,
  ) {}

  /** What a plan costs and how long it runs. */
  offer(plan: PaidPlan): { name: string; priceUsd: number; days: number } {
    return plan === 'full'
      ? { name: 'Full launch', priceUsd: this.config.fullPriceUsd ?? 199, days: this.config.fullDays ?? 90 }
      : { name: 'Pro', priceUsd: this.config.priceUsd, days: this.config.days };
  }

  /** On only when a payment can be both taken and heard about. */
  get enabled(): boolean {
    return Boolean(this.config.apiKey && this.config.webhookSecret);
  }

  /** A workspace is Pro while anyone in it is. */
  /** An admin's own workspace. One they were only invited to is its owner's to pay for. */
  async isAdmin(workspaceId: string): Promise<boolean> {
    const ids = this.config.admins ?? [];
    if (!ids.length) return false;
    const owners = await all<{ user_id: string }>(this.db, "SELECT user_id FROM memberships WHERE workspace_id = ? AND role = 'owner'", workspaceId);
    return owners.some((o) => ids.includes(o.user_id));
  }

  async isPro(workspaceId: string): Promise<boolean> {
    if (await this.isAdmin(workspaceId)) return true;
    return Boolean(
      await one(this.db, 'SELECT 1 AS x FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.pro_until > ? LIMIT 1', workspaceId, new Date(this.now()).toISOString()),
    );
  }

  /** When the workspace's Full launch ends or ended; null when nobody in it ever had one. */
  async fullUntil(workspaceId: string): Promise<string | null> {
    return (await one<{ t: string | null }>(this.db, 'SELECT MAX(u.full_until) AS t FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?', workspaceId))?.t ?? null;
  }

  /** The whole catalog, uncapped: a Full launch that is running, or an admin's own workspace. */
  async isFull(workspaceId: string): Promise<boolean> {
    const until = await this.fullUntil(workspaceId);
    return (until !== null && Date.parse(until) > this.now()) || (await this.isAdmin(workspaceId));
  }

  private async used(workspaceId: string): Promise<number> {
    return Number((await one<{ n: number }>(this.db, 'SELECT COUNT(*) AS n FROM opened_submissions WHERE workspace_id = ?', workspaceId))?.n ?? 0);
  }

  async status(workspaceId: string) {
    const { priceUsd, days, freeSubmissions } = this.config;
    return {
      billing: this.enabled,
      admin: await this.isAdmin(workspaceId),
      price_usd: priceUsd,
      price_days: days,
      full_price_usd: this.offer('full').priceUsd,
      full_days: this.offer('full').days,
      free_submissions: freeSubmissions,
      free_left: this.enabled ? Math.max(0, freeSubmissions - (await this.used(workspaceId))) : null,
    };
  }

  /**
   * Opens these submissions for the workspace, or refuses with payment_required. One that was opened
   * before stays open; Pro opens everything and uses none of the free ones.
   */
  async open(workspaceId: string, intentIds: string[]): Promise<void> {
    if (!this.enabled || !intentIds.length || (await this.isPro(workspaceId))) return;
    const { freeSubmissions, priceUsd, days } = this.config;
    const have = new Set((await all<{ intent_id: string }>(this.db, 'SELECT intent_id FROM opened_submissions WHERE workspace_id = ?', workspaceId)).map((r) => r.intent_id));
    const fresh = [...new Set(intentIds)].filter((id) => !have.has(id));
    const refuse = () => {
      throw new SubmitFleetError('payment_required', `You have used your ${freeSubmissions} free submissions. Pro is $${priceUsd} for ${days} days, with no limit on submissions.`, { upgrade_url: `https://${PROPERTY}/app/settings#code`, price_usd: priceUsd, days });
    };
    if (have.size + fresh.length > freeSubmissions) refuse();
    for (const id of fresh) {
      // Counted inside the insert, so two requests at once cannot both take the last free one.
      const n = await run(this.db, `INSERT INTO opened_submissions (workspace_id, intent_id, opened_at)
        SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM opened_submissions WHERE workspace_id = ?) < ? ON CONFLICT (workspace_id, intent_id) DO NOTHING`,
        workspaceId, id, nowIso(this.now), workspaceId, freeSubmissions);
      if (!n && !(await one(this.db, 'SELECT 1 AS x FROM opened_submissions WHERE workspace_id = ? AND intent_id = ?', workspaceId, id))) refuse();
    }
  }

  /** A CoinPay page where this person pays for one more period of a plan. */
  async checkout(user: { id: string; email: string }, origin: string, plan: PaidPlan = 'pro'): Promise<{ url: string; price_usd: number; days: number }> {
    if (!this.enabled) throw new SubmitFleetError('billing_unavailable', 'Payments are not set up on this server.');
    const { apiKey } = this.config;
    const { name, priceUsd, days } = this.offer(plan);
    const create = this.config.checkout ?? ((o) => new CoinPay({ token: apiKey! }).createCheckoutSession(o));
    try {
      const s = await create({
        amount: priceUsd,
        description: `SubmitFleet ${name}, ${days} days`,
        customerEmail: user.email,
        accountId: user.id,
        property: PROPERTY,
        metadata: { plan, days: String(days), user_id: user.id },
        successUrl: `${origin}/app/settings?paid=1`,
        cancelUrl: `${origin}/app/settings`,
      });
      return { url: s.url, price_usd: priceUsd, days };
    } catch (e) {
      console.error('[submitfleet] checkout failed:', e instanceof Error ? e.message : e);
      throw new SubmitFleetError('billing_unavailable', 'The payment page could not be opened just now. Try again in a minute.');
    }
  }

  /** CoinPay's webhook. Confirmed and forwarded both arrive for one payment; the grant is keyed on its checkout session. */
  async webhook(raw: string, signature: string | undefined): Promise<{ granted: boolean; reason?: string }> {
    if (!this.enabled || !signature || !verifyWebhook(raw, signature, this.config.webhookSecret!)) throw new SubmitFleetError('unauthorized', 'bad signature');
    const ev = readWebhook(JSON.parse(raw));
    const meta = (ev.metadata ?? {}) as Record<string, unknown>;
    if (!ev.paid) return { granted: false, reason: 'not a payment' };
    if (meta.plan !== 'pro' && meta.plan !== 'full') return { granted: false, reason: 'not for a plan' };
    const userId = String(meta.user_id ?? ev.accountId ?? '');
    const session = ev.checkoutSessionId;
    const days = Math.floor(Number(meta.days));
    if (!session || !userId || !(days > 0)) return { granted: false, reason: 'incomplete event' };
    if (!(await one(this.db, 'SELECT 1 AS x FROM users WHERE id = ?', userId))) {
      console.error(`[submitfleet] paid session ${session} names an unknown account`);
      return { granted: false, reason: 'unknown account' };
    }
    const until = await this.rewards().grantProDays(userId, days, `coinpay:${session}`, meta.plan === 'full');
    return until ? { granted: true } : { granted: false, reason: 'already granted' };
  }
}
