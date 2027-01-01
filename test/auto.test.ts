import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run, one } from '../src/db.js';
import { buildApp } from '../src/http.js';
import type { Mail } from '../src/mail.js';
import { harness, type Harness } from './helpers.js';

process.env.PROFULLSTACK_FOOTER_OFFLINE ??= '1';
const KEY = 'runner-key';
let h: Harness;
let app: ReturnType<typeof buildApp>;
let mails: Mail[];
const worker = async (path: string, body: unknown, key = KEY) => {
  const r = await app.request(`/worker/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const claim = async () => (await worker('/claim', { worker: 'w1' })).body.job;

/** A second customer or the first: a workspace with an approved product and `n` prepared submissions. */
async function customer(ws: string, n: number, pro = true) {
  const db = h.fleet.db;
  const now = new Date().toISOString();
  await run(db, 'INSERT OR IGNORE INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', ws, ws, now);
  await run(db, 'INSERT INTO users (id, email, created_at, updated_at, pro_until) VALUES (?, ?, ?, ?, ?)', `u_${ws}`, `${ws}@acme.test`, now, now, pro ? new Date(Date.now() + 9e8).toISOString() : null);
  await run(db, "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'owner', ?)", `u_${ws}`, ws, now);
  const actor = { workspaceId: ws, role: 'owner' as const, id: `user:u_${ws}` };
  const p = (await h.fleet.productCreate(actor, { url: `https://${ws}.test/`, name: `Acme ${ws}`, tagline: 'Does things', description: 'It does things well.', categories: ['saas'] } as never)) as { id: string };
  await h.fleet.productApproveFacts(actor, p.id);
  for (let i = 0; i < n; i++) {
    await run(db, "INSERT OR IGNORE INTO destinations (id, slug, name, canonical_domain, kind, listing_group, submission_url, fee_status, created_at, updated_at) VALUES (?, ?, ?, ?, 'directory', ?, ?, 'source_labeled_free', ?, ?)", `d${i}`, `dir-${i}`, `Dir ${i}`, `dir${i}.example`, `dir${i}.example`, `https://dir${i}.example/submit`, now, now);
  }
  const plan = await h.fleet.campaignPlan(actor, { productId: p.id, destinations: Array.from({ length: n }, (_, i) => `dir-${i}`), includeUnknownPricing: true } as never);
  const req = await h.fleet.approvalRequest(actor, plan.campaign.id);
  await h.fleet.approvalGrant(actor, plan.campaign.id, (req as { scope_hash: string }).scope_hash);
  await h.fleet.campaignRun(actor, plan.campaign.id);
  return actor;
}
beforeEach(async () => {
  mails = [];
  h = await harness(undefined, { auto: { runnerKey: KEY, perPeriod: 3 }, billing: { apiKey: 'k', webhookSecret: 's', priceUsd: 19, days: 30, freeSubmissions: 2 } });
  app = buildApp(h.fleet, { mailer: async (m) => void mails.push(m), publicOrigin: 'http://localhost', crawlGate: null });
});
afterEach(() => h?.cleanup());

describe('automatic submission', () => {
  it('needs Pro, the owner and their agreement', async () => {
    const free = await customer('free', 1, false);
    await expect(h.fleet.auto.set(free, true, true)).rejects.toMatchObject({ code: 'payment_required' });
    const a = await customer('a', 1);
    await expect(h.fleet.auto.set({ ...a, role: 'agent' }, true, true)).rejects.toMatchObject({ code: 'owner_required' });
    await expect(h.fleet.auto.set(a, true, false)).rejects.toMatchObject({ code: 'invalid_request' });
    expect(await claim()).toBeNull();
    expect((await h.fleet.auto.set(a, true, true)).mailbox).toMatch(/^go-[0-9a-f]{12}@in\.submitfleet\.com$/);
  });
  it('a full launch queues every directory that fits, in steps, without the cap, and only once', async () => {
    const a = await customer('a', 1);
    const now = new Date().toISOString();
    for (let i = 1; i < 9; i++) {
      await run(h.fleet.db, "INSERT INTO destinations (id, slug, name, canonical_domain, kind, listing_group, submission_url, fee_status, created_at, updated_at) VALUES (?, ?, ?, ?, 'directory', ?, ?, ?, ?, ?)",
        `d${i}`, `dir-${i}`, `Dir ${i}`, `dir${i}.example`, `dir${i}.example`, `https://dir${i}.example/submit`, i === 8 ? 'paid' : i % 2 ? 'unknown' : 'source_labeled_free', now, now);
    }
    const p = (await h.fleet.productList(a))[0]!.id;
    await expect(h.fleet.fullLaunch(a, p)).rejects.toMatchObject({ code: 'payment_required' });
    await h.fleet.rewards.grantProDays('u_a', 90, 'test:full', true);
    await expect(h.fleet.fullLaunch({ ...a, role: 'agent' }, p)).rejects.toMatchObject({ code: 'owner_required' });
    const all9 = async () => {
      let after: string | null = '';
      let queued = 0;
      for (let n = 0; after !== null && n < 10; n++) { const r: { queued: number; next: string | null } = await h.fleet.fullLaunch(a, p, after, 3); queued += r.queued; after = r.next; }
      return queued;
    };
    expect(await all9()).toBe(7); // d1 to d7: d0 was already in line, d8 only takes paid listings
    expect(await all9()).toBe(0);
    await h.fleet.auto.set(a, true, true);
    let tried = 0;
    for (let j = await claim(); j; j = await claim()) { tried++; await worker(`/runs/${j.run_id}/finish`, { status: 'skipped', reason: 'x' }); }
    expect(tried).toBe(8); // perPeriod is 3
    await run(h.fleet.db, "UPDATE users SET full_until = ? WHERE id = 'u_a'", new Date().toISOString());
    expect(await h.fleet.auto.status('a')).toMatchObject({ unlimited: false, left: 3 });
  });
  it('gives one submission at a time per customer, their own facts and mailbox, and takes turns', async () => {
    const [a, b] = [await customer('a', 3), await customer('b', 3)];
    await h.fleet.auto.set(a, true, true);
    await h.fleet.auto.set(b, true, true);
    const [x, y] = [await claim(), await claim()];
    expect(new Set([x.workspace_id, y.workspace_id])).toEqual(new Set(['a', 'b']));
    expect(await claim()).toBeNull();
    expect(x.mailbox).not.toBe(y.mailbox);
    expect(x.fields.find((f: any) => f.key === 'name').value).toBe(`Acme ${x.workspace_id}`);
  });
  it('hands out again, to a newer engine only, what stopped or broke before anything was sent', async () => {
    const a = await customer('a', 3);
    await h.fleet.auto.set(a, true, true);
    const ended: Record<string, string> = {};
    for (const status of ['needs_human', 'unconfirmed', 'failed']) { const j = await claim(); ended[status] = j.intent_id; await worker(`/runs/${j.run_id}/finish`, { status, reason: 'x' }); }
    h.fleet.auto.config.perPeriod = 9;
    expect(await claim()).toBeNull();
    const again = [];
    for (let i = 0; i < 2; i++) {
      const j = (await worker('/claim', { worker: 'w2', engine: 2 })).body.job;
      again.push(j.intent_id);
      await worker(`/runs/${j.run_id}/finish`, { status: 'needs_human', reason: 'still' });
    }
    // The form that may have arrived is not sent a second time by an engine that reads its answer no better.
    expect(new Set(again)).toEqual(new Set([ended.needs_human, ended.failed]));
    expect((await worker('/claim', { worker: 'w2', engine: 2 })).body.job).toBeNull();
    expect((await one<{ n: number }>(h.fleet.db, 'SELECT COUNT(*) AS n FROM auto_runs'))!.n).toBe(3);
  });
  it('counts as submitted only with the directory\'s own words', async () => {
    const a = await customer('a', 2);
    await h.fleet.auto.set(a, true, true);
    const j = await claim();
    expect((await worker(`/runs/${j.run_id}/finish`, { status: 'submitted', confirmation: ' ' })).body.status).toBe('unconfirmed');
    expect((await one<{ state: string }>(h.fleet.db, 'SELECT state FROM intents WHERE id = ?', j.intent_id))!.state).toBe('needs_human');
    const k = await claim();
    expect(k.intent_id).not.toBe(j.intent_id);
    expect((await worker(`/runs/${k.run_id}/finish`, { status: 'submitted', confirmation: 'Thanks! We will review your tool.', recipe: { v: 1 } })).body.status).toBe('submitted');
    expect((await one<{ state: string }>(h.fleet.db, 'SELECT state FROM intents WHERE id = ?', k.intent_id))!.state).toBe('submitted');
    expect((await worker(`/runs/${k.run_id}/finish`, { status: 'failed' })).status).toBe(404);
  });
  it('stops at the allowance, and a run that opened nothing uses none of it', async () => {
    const a = await customer('a', 6);
    await h.fleet.auto.set(a, true, true);
    const first = await claim();
    await worker(`/runs/${first.run_id}/release`, {});
    for (let i = 0; i < 3; i++) await worker(`/runs/${(await claim()).run_id}/finish`, { status: 'needs_human', reason: 'captcha' });
    expect(await claim()).toBeNull();
    expect(await h.fleet.auto.status('a')).toMatchObject({ used: 3, left: 0 });
  });
  it('one customer\'s CAPTCHA is not tried for the next; what works comes first, with its recipe', async () => {
    const [a, b] = [await customer('a', 3), await customer('b', 3)];
    await h.fleet.auto.set(a, true, true);
    const j = await claim();
    await worker(`/runs/${j.run_id}/finish`, { status: 'needs_human', reason: 'captcha', outlook: 'captcha' });
    const k = await claim();
    await worker(`/runs/${k.run_id}/finish`, { status: 'submitted', confirmation: 'Received', recipe: { map: { Name: 'name' } } });
    await h.fleet.auto.set(a, false, false);
    await h.fleet.auto.set(b, true, true);
    const m = await claim();
    expect(m.destination.slug).toBe(k.destination.slug);
    expect(m.recipe).toEqual({ map: { Name: 'name' } });
    await worker(`/runs/${m.run_id}/finish`, { status: 'failed' });
    const n = await claim();
    expect(n.destination.slug).not.toBe(j.destination.slug);
    await worker(`/runs/${n.run_id}/finish`, { status: 'failed' });
    expect(await claim()).toBeNull();
  });
  it('a worker that died is never followed by a second try', async () => {
    const a = await customer('a', 1);
    await h.fleet.auto.set(a, true, true);
    const j = await claim();
    await run(h.fleet.db, "UPDATE auto_runs SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", j.run_id);
    expect(await claim()).toBeNull();
    expect((await h.fleet.auto.status('a')).runs[0]).toMatchObject({ status: 'unconfirmed' });
  });
  it('the worker door opens only with the worker key, and shows only c0mpute links', async () => {
    const a = await customer('a', 1);
    await h.fleet.auto.set(a, true, true);
    expect((await worker('/claim', { worker: 'x' }, 'nope')).status).toBe(401);
    const j = await claim();
    expect((await worker(`/runs/${j.run_id}/watch`, { view_url: 'https://evil.example/x' })).status).toBe(400);
    expect((await worker(`/runs/${j.run_id}/watch`, { view_url: 'https://c0mpute.com/browse#v=1' })).status).toBe(200);
    expect((await h.fleet.auto.status('a')).now[0]).toMatchObject({ view_url: 'https://c0mpute.com/browse#v=1' });
  });
  it('passes a directory\'s mail on to the owner of that mailbox', async () => {
    const a = await customer('a', 1);
    const { mailbox } = await h.fleet.auto.set(a, true, true);
    expect((await worker('/mail', { to: mailbox, from: 'Dir <x@dir.example>', subject: 'Confirm', text: '<b>hi</b>' })).body.forwarded).toBe(true);
    expect(mails[0]).toMatchObject({ to: 'a@acme.test', subject: '[Directory] Confirm' });
    expect(mails[0]!.html).toContain('&lt;b&gt;hi');
    expect((await worker('/mail', { to: 'go-x@in.submitfleet.com', from: 'x', subject: 's', text: 't' })).body.forwarded).toBe(false);
  });
  it('sends a directory\'s mail where the owner chose, or nowhere', async () => {
    const a = await customer('a', 1);
    const { mailbox } = await h.fleet.auto.set(a, true, true);
    const mail = () => worker('/mail', { to: mailbox, from: 'x@dir.example', subject: 'Hi', text: 't' });
    expect((await h.fleet.auto.setForward(a, 'Bot@Acme.test')).forward_to).toBe('bot@acme.test');
    expect((await mail()).body.forwarded).toBe(true);
    expect(mails.at(-1)).toMatchObject({ to: 'bot@acme.test' });
    await h.fleet.auto.setForward(a, '');
    const n = mails.length;
    expect((await mail()).body.forwarded).toBe(false);
    expect(mails.length).toBe(n);
    await h.fleet.auto.setForward(a, null);
    expect((await mail()).body.forwarded).toBe(true);
    expect(mails.at(-1)).toMatchObject({ to: 'a@acme.test' });
  });
  it('an admin pays nothing and has no limit, in their own workspace only', async () => {
    const a = await customer('a', 5, false);
    const b = await customer('b', 1, false);
    h.fleet.billing.config.admins = ['u_a'];
    await run(h.fleet.db, "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES ('u_a', 'b', 'member', ?)", new Date().toISOString());
    expect(await h.fleet.billing.status('a')).toMatchObject({ admin: true });
    await h.fleet.auto.set(a, true, true);
    for (let i = 0; i < 5; i++) await worker(`/runs/${(await claim()).run_id}/finish`, { status: 'failed' });
    expect(await h.fleet.auto.status('a')).toMatchObject({ used: 5, unlimited: true, left: null });
    await expect(h.fleet.auto.set(b, true, true)).rejects.toMatchObject({ code: 'payment_required' });
  });
  it('leaves alone a workspace another runner works', async () => {
    const a = await customer('a', 1);
    await h.fleet.auto.set(a, true, true);
    h.fleet.auto.config.elsewhere = ['a'];
    expect(await claim()).toBeNull();
    expect((await h.fleet.auto.status('a')).elsewhere).toBe(true);
  });
  it('an admin workspace gets several browsers, never two on one directory', async () => {
    const a = await customer('a', 4);
    await h.fleet.auto.set(a, true, true);
    h.fleet.billing.config.admins = ['u_a'];
    const jobs = [await claim(), await claim(), await claim()];
    expect(jobs.every(Boolean)).toBe(true);
    expect(new Set(jobs.map((j) => j.destination.slug)).size).toBe(3);
    // Three at once by default, however many are left.
    expect(await claim()).toBeNull();
  });
  it('a newer engine opens a directory an older one found shut, and takes one second look at a form that was never confirmed', async () => {
    const a = await customer('a', 2);
    await h.fleet.auto.set(a, true, true);
    const first = await claim();
    await worker(`/runs/${first.run_id}/finish`, { status: 'needs_human', reason: 'CAPTCHA on the form', outlook: 'captcha' });
    const second = await claim();
    await worker(`/runs/${second.run_id}/finish`, { status: 'unconfirmed', reason: 'the form was sent, but the site said nothing' });
    expect(await claim()).toBeNull();
    const at = async (engine: number) => (await worker('/claim', { worker: 'w1', engine })).body.job;
    // An engine that knows no more than the one that stopped gets nothing.
    expect(await at(1)).toBeNull();
    const again = [];
    for (let i = 0; i < 2; i++) {
      const j = await at(5);
      again.push(j);
      await worker(`/runs/${j.run_id}/finish`, j.intent_id === first.intent_id ? { status: 'needs_human', reason: 'CAPTCHA on the form', outlook: 'captcha' } : { status: 'unconfirmed', reason: 'the form was sent, but the site said nothing' });
    }
    expect(new Set(again.map((j) => j.intent_id))).toEqual(new Set([first.intent_id, second.intent_id]));
    // Seen by engine 5 now: neither is handed to it, or to a later one for the form that may have arrived twice.
    expect(await at(5)).toBeNull();
    const later = await at(6);
    expect(later?.intent_id).toBe(first.intent_id);
  });
  it('the overview says what is in line, sent, closed and submitted, and asks nothing of an owner with it on', async () => {
    const a = await customer('a', 4);
    expect(await h.fleet.auto.overview('a')).toMatchObject({ automatic: false, waiting: 4, queued: 0 });
    await h.fleet.auto.set(a, true, true);
    expect(await h.fleet.auto.overview('a')).toMatchObject({ automatic: true, waiting: 0, queued: 4, total: 4 });
    const one_ = await claim();
    expect(await h.fleet.auto.overview('a')).toMatchObject({ working: 1, queued: 3 });
    await worker(`/runs/${one_.run_id}/finish`, { status: 'submitted', confirmation: 'Thanks, your tool was submitted.' });
    const two = await claim();
    await worker(`/runs/${two.run_id}/finish`, { status: 'unconfirmed', reason: 'the form was sent, but the site said nothing' });
    const three = await claim();
    await worker(`/runs/${three.run_id}/finish`, { status: 'needs_human', reason: 'only signs in with Google, GitHub or similar', outlook: 'sso' });
    const o = await h.fleet.auto.overview('a');
    expect(o).toMatchObject({ waiting: 0, submitted: 1, sent: 1, closed: 1, queued: 1, working: 0 });
    expect(o.closed_why).toEqual([{ why: 'signs in with Google or GitHub only', n: 1 }]);
    const r = await app.request('/api/v1/overview');
    expect(r.status).toBe(401);
  });
  it('a worker that was killed closes its own open run when it starts again', async () => {
    const a = await customer('a', 2);
    await h.fleet.auto.set(a, true, true);
    const dead = await claim();
    expect(await claim()).toBeNull();
    expect((await worker('/claim', { worker: 'other', boot: true })).body.job).toBeNull();
    const job = (await worker('/claim', { worker: 'w1', boot: true })).body.job;
    expect(job.intent_id).not.toBe(dead.intent_id);
  });
  it('a directory that keeps failing goes behind the ones that may not', async () => {
    const a = await customer('a', 2);
    h.fleet.billing.config.admins = ['u_a', 'u_b'];
    await h.fleet.auto.set(a, true, true);
    const now = new Date().toISOString();
    const c = (await one<{ id: string }>(h.fleet.db, 'SELECT id FROM campaigns'))!.id;
    await run(h.fleet.db, "INSERT INTO directory_memory (destination_id, outlook, outlook_at) VALUES ('d0', 'works', ?)", now);
    for (let i = 0; i < 3; i++) await run(h.fleet.db, "INSERT INTO auto_runs (id, workspace_id, campaign_id, intent_id, destination_id, status, worker, engine, lease_expires_at, started_at) VALUES (?, 'a', ?, ?, 'd0', 'failed', 'w', 1, ?, ?)", `r${i}`, c, `x${i}`, now, now);
    expect((await claim()).destination.slug).toBe('dir-1');
    expect((await claim()).destination.slug).toBe('dir-0');
  });
  it('a campaign says where each submission stands: only what a person can finish is theirs', async () => {
    const a = await customer('a', 4);
    const c = (await one<{ id: string }>(h.fleet.db, 'SELECT id FROM campaigns'))!.id;
    const states = async () => Object.fromEntries((await h.fleet.campaignQueue(a, c)).map((r) => [(r as any).destination, (r as any).auto?.state ?? null]));
    expect(new Set(Object.values(await states()))).toEqual(new Set([null]));
    await h.fleet.auto.set(a, true, true);
    const now = new Date().toISOString();
    await run(h.fleet.db, "INSERT INTO directory_memory (destination_id, outlook, outlook_at, engine) VALUES ('d0', 'paid', ?, 1), ('d1', 'captcha', ?, 1), ('d2', 'no_form', ?, 1)", now, now, now);
    expect(await states()).toEqual({ 'dir-0': 'closed', 'dir-1': 'person', 'dir-2': 'closed', 'dir-3': 'queued' });
    expect(await h.fleet.auto.overview('a')).toMatchObject({ queued: 1, closed: 3, person: 1 });
  });
  it('hands the owner the browser for what only they can finish', async () => {
    const a = await customer('a', 1);
    await h.fleet.auto.set(a, true, true);
    const first = await claim();
    await expect(h.fleet.auto.askBrowser(a, first.intent_id)).rejects.toMatchObject({ code: 'invalid_state' });
    await worker(`/runs/${first.run_id}/finish`, { status: 'needs_human', reason: 'CAPTCHA on the form', outlook: 'captcha' });
    await expect(h.fleet.auto.askBrowser({ ...a, role: 'agent' }, first.intent_id)).rejects.toMatchObject({ code: 'owner_required' });
    expect(await h.fleet.auto.askBrowser(a, first.intent_id)).toMatchObject({ status: 'requested', link: null });
    expect(await claim()).toBeNull(); // a worker that cannot hand over is not given it
    const next = async () => (await worker('/claim', { worker: 'w1', handoff: true })).body.job;
    let job = await next();
    expect(job).toMatchObject({ intent_id: first.intent_id, handoff: true });
    // No browser to rent: it is asked for again.
    await worker(`/runs/${job.run_id}/release`, {});
    job = await next();
    const at = new Date(Date.now() + 9e5).toISOString();
    expect((await worker(`/runs/${job.run_id}/handoff`, { link: 'https://evil.test/browse#b=1', expires_at: at })).status).toBeGreaterThanOrEqual(400);
    expect((await worker(`/runs/${job.run_id}/handoff`, { link: 'https://c0mpute.com/browse#b=abc', reason: 'CAPTCHA on the form', expires_at: at })).body).toEqual({ open: true });
    expect(await h.fleet.auto.browserState(a, first.intent_id)).toMatchObject({ status: 'ready', link: 'https://c0mpute.com/browse#b=abc' });
    await expect(h.fleet.auto.browserState({ ...a, role: 'agent' }, first.intent_id)).rejects.toMatchObject({ code: 'owner_required' });
    await h.fleet.submissionMark(a, first.intent_id, 'submitted');
    expect((await worker(`/runs/${job.run_id}/handoff/state`, {})).body).toEqual({ open: false });
    await worker(`/runs/${job.run_id}/finish`, { status: 'needs_human', reason: 'CAPTCHA on the form', outlook: 'captcha' });
    expect(await h.fleet.auto.browserState(a, first.intent_id)).toMatchObject({ status: 'closed', link: null });
    expect(await h.fleet.auto.overview('a')).toMatchObject({ submitted: 1, closed: 0 });
  });
});
