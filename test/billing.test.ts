import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actorForUser, createEmailToken, resetRateLimits } from '../src/auth.js';
import { Billing, billingFromEnv, type BillingConfig } from '../src/billing.js';
import { all, one } from '../src/db.js';
import { buildApp } from '../src/http.js';
import { harness, type Harness } from './helpers.js';

process.env.PROFULLSTACK_FOOTER_OFFLINE ??= '1';
const ORIGIN = 'http://localhost';
const SECRET = 'whsec_test';
let h: Harness;
let app: ReturnType<typeof buildApp>;
let user: { id: string; email: string };
let ws: string;
const checkout = vi.fn(async () => ({ url: 'https://coinpayportal.com/checkout/cs_1' }));
const config: BillingConfig = { apiKey: 'cp_live_x', webhookSecret: SECRET, priceUsd: 19, days: 30, freeSubmissions: 3, checkout };
let billing: Billing;

beforeEach(async () => {
  resetRateLimits();
  checkout.mockClear();
  h = await harness(undefined, { billing: config });
  app = buildApp(h.fleet, { mailer: async () => {}, publicOrigin: ORIGIN, crawlGate: null });
  const t = await createEmailToken(h.fleet.db, 'buyer@acme.test', 'signup', { first_name: 'A', last_name: 'B' });
  const r = await app.request('/api/auth/link', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ token: t }) });
  expect(r.status).toBe(200);
  user = (await one<{ id: string; email: string }>(h.fleet.db, 'SELECT id, email FROM users'))!;
  ws = (await actorForUser(h.fleet.db, user.id))!.workspaceId;
  billing = h.fleet.billing;
});
afterEach(() => h?.cleanup());

const event = (over: Record<string, unknown> = {}, type = 'payment.confirmed') =>
  JSON.stringify({ id: 'evt_1', type, data: { payment_id: 'pay_1', status: type.split('.')[1], checkout_session_id: 'cs_1', account_id: user.id, metadata: { plan: 'pro', days: '30', user_id: user.id }, ...over } });
const sign = (raw: string, secret = SECRET) => {
  const t = Math.floor(Date.now() / 1000);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
};
const hook = (raw: string, sig = sign(raw)) => app.request('/hooks/coinpay', { method: 'POST', headers: { 'x-coinpay-signature': sig }, body: raw });

describe('billing', () => {
  it('opens the free submissions once each, then asks for payment', async () => {
    await billing.open(ws, ['a']);
    await billing.open(ws, ['a', 'b']);
    await billing.open(ws, ['c']);
    expect((await billing.status(ws)).free_left).toBe(0);
    await billing.open(ws, ['a', 'c']); // already opened: still readable
    await expect(billing.open(ws, ['d'])).rejects.toMatchObject({ code: 'payment_required' });
  });
  it('does not hand out part of a batch that does not fit', async () => {
    await expect(billing.open(ws, ['a', 'b', 'c', 'd'])).rejects.toMatchObject({ code: 'payment_required' });
    expect((await billing.status(ws)).free_left).toBe(3);
  });
  it('cannot be raced past the allowance', async () => {
    await Promise.allSettled(['a', 'b', 'c', 'd', 'e', 'f'].map((x) => billing.open(ws, [x])));
    expect(await all(h.fleet.db, 'SELECT * FROM opened_submissions')).toHaveLength(3);
  });
  it('a signed payment gives Pro once, however often it is reported', async () => {
    const raw = event();
    expect(await (await hook(raw)).json()).toEqual({ granted: true });
    const until = (await h.fleet.rewards.plan(user.id)).pro_until;
    expect(await (await hook(event({}, 'payment.forwarded'))).json()).toMatchObject({ granted: false });
    expect((await h.fleet.rewards.plan(user.id)).pro_until).toBe(until);
    await billing.open(ws, ['1', '2', '3', '4', '5']);
    expect((await billing.status(ws)).free_left).toBe(3);
  });
  it('refuses a bad signature and ignores what is not a Pro payment', async () => {
    const raw = event();
    expect((await hook(raw, sign(raw, 'other'))).status).toBe(401);
    expect((await app.request('/hooks/coinpay', { method: 'POST', body: raw })).status).toBe(401);
    expect(await (await hook(event({}, 'payment.expired'))).json()).toMatchObject({ granted: false });
    expect(await (await hook(event({ metadata: { plan: 'x' } }))).json()).toMatchObject({ granted: false });
    expect((await h.fleet.rewards.plan(user.id)).plan).toBe('free');
  });
  it('the price is ours, not the browser\'s', async () => {
    await billing.checkout(user, ORIGIN);
    expect(checkout).toHaveBeenCalledWith(expect.objectContaining({ amount: 19, accountId: user.id, metadata: { plan: 'pro', days: '30', user_id: user.id } }));
  });
  it('a full launch costs its own price, and its payment lifts the cap and includes Pro', async () => {
    await billing.checkout(user, ORIGIN, 'full');
    expect(checkout).toHaveBeenCalledWith(expect.objectContaining({ amount: 199, metadata: { plan: 'full', days: '90', user_id: user.id } }));
    expect(await billing.isFull(ws)).toBe(false);
    const paid = event({ checkout_session_id: 'cs_full', metadata: { plan: 'full', days: '90', user_id: user.id } });
    expect(await (await hook(paid)).json()).toEqual({ granted: true });
    expect(await (await hook(paid)).json()).toMatchObject({ granted: false });
    expect(await h.fleet.rewards.plan(user.id)).toMatchObject({ plan: 'full', full_active: true, pro_active: true, days_left: 90 });
    expect(await billing.isFull(ws)).toBe(true);
    expect(await billing.isPro(ws)).toBe(true);
    expect(await h.fleet.auto.status(ws)).toMatchObject({ unlimited: true, left: null });
  });
  it('paying for Pro does not give a full launch', async () => {
    await hook(event());
    expect(await billing.isFull(ws)).toBe(false);
  });
  it('a buy link asks a stranger to sign up, then takes the new account to the payment page once', async () => {
    const out = await app.request('/buy/full');
    expect(out.headers.get('location')).toBe('/signup?next=%2Fbuy%2Ffull');
    const buy = out.headers.getSetCookie().find((c) => c.startsWith('sf_buy='))!.split(';')[0]!;
    const t = await createEmailToken(h.fleet.db, 'buyer@acme.test', 'login', {});
    const r = await app.request('/api/auth/link', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ token: t }) });
    const session = r.headers.getSetCookie().find((c) => c.startsWith('sf_session='))!.split(';')[0]!;
    const back = await app.request('/app?welcome=1', { headers: { cookie: `${session}; ${buy}` } });
    expect(back.headers.get('location')).toBe('/buy/full');
    const pay = await app.request('/buy/full', { headers: { cookie: `${session}; ${buy}` } });
    expect(pay.headers.get('location')).toBe('https://coinpayportal.com/checkout/cs_1');
    expect(pay.headers.getSetCookie().join()).toMatch(/sf_buy=;/);
    expect(checkout).toHaveBeenLastCalledWith(expect.objectContaining({ amount: 199 }));
    expect((await app.request('/buy/nothing')).headers.get('location')).toBe('/pricing');
  });
  it('meters nothing without CoinPay keys (self-hosted)', async () => {
    const free = new Billing(h.fleet.db, () => h.fleet.rewards, billingFromEnv({}));
    await free.open(ws, Array.from({ length: 50 }, (_, i) => String(i)));
    await expect(free.checkout(user, ORIGIN)).rejects.toMatchObject({ code: 'billing_unavailable' });
  });
});
