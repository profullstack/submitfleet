import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../src/db.js';
import { buildApp } from '../src/http.js';
import { harness, type Harness } from './helpers.js';

process.env.PROFULLSTACK_FOOTER_OFFLINE ??= '1';

describe('the public status page', () => {
  let h: Harness;
  afterEach(() => h?.cleanup());

  async function seeded() {
    h = await harness(undefined, { auto: { runnerKey: 'k', perPeriod: 9 }, billing: { apiKey: 'k', webhookSecret: 's', priceUsd: 19, days: 30, freeSubmissions: 2 } });
    const db = h.fleet.db;
    const now = new Date().toISOString();
    const hostile = 'Evil</script><img src=x onerror=alert(1)> $& Dir';
    await run(db, "INSERT INTO destinations (id, slug, name, canonical_domain, kind, channel, listing_group, submission_url, fee_status, badge_program, auto_hint, discovered_at, created_at, updated_at) VALUES ('d1', 'evil-example', ?, 'evil.example', 'directory', 'directory', 'evil.example', 'https://evil.example/submit', 'source_labeled_free', 'required', 'likely', ?, ?, ?)", hostile, now, now, now);
    await run(db, "INSERT INTO discovery_hosts (host, role, source, score, state, found_at, checked_at) VALUES ('evil.example', 'candidate', 'badge', 80, 'directory', ?, ?), ('later.example', 'candidate', 'seed', 70, 'new', ?, NULL)", now, now, now);
    await run(db, "INSERT INTO workspaces (id, name, created_at) VALUES ('secretws', 'Secret Workspace Name', ?)", now);
    await run(db, "INSERT INTO users (id, email, created_at, updated_at, pro_until) VALUES ('u1', 'private-person@customer.test', ?, ?, ?)", now, now, new Date(Date.now() + 9e8).toISOString());
    await run(db, "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES ('u1', 'secretws', 'owner', ?)", now);
    const a = { workspaceId: 'secretws', role: 'owner' as const, id: 'user:u1' };
    const p = (await h.fleet.productCreate(a, { url: 'https://confidential-product.test/', name: 'ConfidentialProduct', tagline: 'Does things', description: 'It does things well.', categories: ['saas'] } as never)) as { id: string };
    await h.fleet.productApproveFacts(a, p.id);
    const plan = await h.fleet.campaignPlan(a, { productId: p.id, destinations: ['evil-example'], includeUnknownPricing: true } as never);
    const req = await h.fleet.approvalRequest(a, plan.campaign.id);
    await h.fleet.approvalGrant(a, plan.campaign.id, (req as { scope_hash: string }).scope_hash);
    await h.fleet.campaignRun(a, plan.campaign.id);
    await h.fleet.auto.set(a, true, true);
    const app = buildApp(h.fleet, { publicOrigin: 'http://localhost', crawlGate: null });
    const worker = async (path: string, body: unknown) => (await (await app.request(`/worker/v1${path}`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any;
    return { app, worker, hostile };
  }

  it('gives counts, directory names and times to anyone, and never a customer, a product or a workspace', async () => {
    const { app, worker } = await seeded();
    const before = (await (await app.request('/api/v1/status')).json()) as any;
    expect(before.runner).toMatchObject({ waiting: 1, working_now: 0, state: 'idle' });
    const job = (await worker('/claim', { worker: 'w', engine: 7 })).job;
    await worker(`/runs/${job.run_id}/finish`, { status: 'submitted', confirmation: 'Thanks, your listing was received.', outlook: 'works' });

    // The numbers are kept for ten seconds; a fresh service reads them again.
    const fresh = buildApp(await h.reopen(), { publicOrigin: 'http://localhost', crawlGate: null });
    const r = await fresh.request('/api/v1/status');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toContain('max-age=10');
    const st = (await r.json()) as any;
    expect(st.catalog).toMatchObject({ total: 1, free: 1, badge: 1, automated: 1, discovered: 1, discovered_last_day: 1, discovered_last_hour: 1 });
    expect(st.discovery).toMatchObject({ state: 'off', hosts: 2, waiting: 1, read: 1, read_last_hour: 1 });
    expect(st.discovery.sources).toEqual([
      { source: 'Badges on listed products', waiting: 0, read: 1, directories: 1 },
      { source: 'List pages', waiting: 1, read: 0, directories: 0 },
    ]);
    expect(st.runner).toMatchObject({ waiting: 0, runs_last_day: 1, confirmed_last_day: 1, runs_last_hour: 1, confirmed_last_hour: 1, state: 'working' });
    expect(st.runner.outcomes_last_day).toEqual([{ outcome: 'Confirmed by the directory', n: 1 }]);
    expect(st.hours).toHaveLength(24);
    expect(st.hours.at(-1)).toMatchObject({ read: 1, added: 1, runs: 1, confirmed: 1 });
    expect(st.hours.slice(0, -1).every((x: any) => x.read + x.added + x.runs + x.confirmed === 0)).toBe(true);
    expect(st.confirmed).toHaveLength(1);
    expect(st.confirmed[0]).toMatchObject({ domain: 'evil.example' });
    expect(st.new_directories[0]).toMatchObject({ domain: 'evil.example', free: true, badge: true, likely: true });
    const text = JSON.stringify(st);
    for (const secret of ['ConfidentialProduct', 'confidential-product', 'secretws', 'Secret Workspace', 'private-person', 'customer.test', 'u1"', 'Thanks, your listing']) expect(text).not.toContain(secret);
  });

  it('serves a page that reads without scripts and cannot be broken out of by a directory name', async () => {
    const { app, hostile } = await seeded();
    const r = await app.request('/status');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
    const html = await r.text();
    expect(html).toContain('<h1>Status</h1>');
    expect(html).toContain('id="t-total">1<');
    expect(html).not.toContain('{{');
    expect(html).not.toContain('</script><img');
    expect(html).toContain('Evil\\u003c/script>\\u003cimg src=x onerror=alert(1)> $& Dir');
    const block = /<script type="application\/json" id="st-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(JSON.parse(block).new_directories[0].name).toBe(hostile);
    expect((await app.request('/assets/status.js')).status).toBe(200);
    expect((await app.request('/assets/status.css')).status).toBe(200);
    expect(await (await app.request('/sitemap.xml')).text()).toContain('/status</loc>');
  });
});
