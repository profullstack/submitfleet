import { afterEach, describe, expect, it } from 'vitest';
import { all } from '../src/db.js';
import { normalizeLaunchUrl } from '../src/service.js';
import { approvedProduct, fakeAdapter, harness, seedDestinations, type Harness } from './helpers.js';

// A public IP literal: the fetch guard accepts it without a DNS lookup, so these tests stay offline.
const PUB_IP = '93.184.216.34';

let h: Harness;
afterEach(() => h?.cleanup());

// Every URL below is on a reserved, non-resolving TLD (.example / .invalid), so the page read
// fails fast and offline and the batch falls back to creating the product from the URL alone.
describe('mass paste: productBatchLaunch', () => {
  it('creates, approves and launches a campaign for each URL, with no human step', async () => {
    const adapter = fakeAdapter();
    h = await harness([adapter]);
    await seedDestinations(h.fleet, h.owner, 4, () => ({ channel: 'directory' }));

    const out = await h.fleet.productBatchLaunch(h.owner, { urls: ['https://acme.example/', 'widgets.example'] });

    expect(out).toHaveLength(2);
    for (const r of out) {
      expect(r.state).toBe('launched');
      expect(r.product_id).toBeTruthy();
      expect(r.campaign_id).toBeTruthy();
      expect(r.queued).toBe(4);
    }
    // Two products, two running campaigns, eight queued intents — nothing waited on a person.
    expect(await all(h.fleet.db, 'SELECT id FROM products')).toHaveLength(2);
    const campaigns = await all<{ status: string }>(h.fleet.db, 'SELECT status FROM campaigns');
    expect(campaigns).toHaveLength(2);
    expect(campaigns.every((c) => c.status === 'running' || c.status === 'completed')).toBe(true);
    expect(await all(h.fleet.db, 'SELECT id FROM intents')).toHaveLength(8);
  });

  it('skips a duplicate line, reports an unusable one, and never stops the rest', async () => {
    h = await harness();
    await seedDestinations(h.fleet, h.owner, 2, () => ({ channel: 'directory' }));

    const out = await h.fleet.productBatchLaunch(h.owner, {
      urls: ['https://acme.example/', 'https://acme.example', 'not a url', 'https://ok.example'],
    });

    expect(out.map((r) => r.state)).toEqual(['launched', 'skipped', 'failed', 'launched']);
    expect(out[1]!.error).toMatch(/duplicate/i);
    expect(out[2]!.error).toMatch(/not a valid/i);
    // The duplicate created no second product.
    expect(await all(h.fleet.db, 'SELECT id FROM products')).toHaveLength(2);
  });

  it('reuses a product that already exists instead of launching it twice', async () => {
    h = await harness();
    await seedDestinations(h.fleet, h.owner, 2, () => ({ channel: 'directory' }));
    const first = await h.fleet.productBatchLaunch(h.owner, { urls: ['https://acme.example/'] });
    expect(first[0]!.state).toBe('launched');

    // Same URL again: the product is reused and nothing new is queued (all duplicates).
    const second = await h.fleet.productBatchLaunch(h.owner, { urls: ['https://acme.example/'] });
    expect(second[0]!.state).toBe('exists');
    expect(second[0]!.product_id).toBe(first[0]!.product_id);
    expect(await all(h.fleet.db, 'SELECT id FROM products')).toHaveLength(1);
  });

  it('a pasted list is kept and launched line by line, and only its owner sees it', async () => {
    h = await harness();
    await seedDestinations(h.fleet, h.owner, 2, () => ({ channel: 'directory' }));
    const l = await h.fleet.launchListAdd(h.owner, { urls: ['acme.example', ' acme.example ', 'not_a_url', 'ok.example'] });
    expect(l).toMatchObject({ left: 3 });
    await expect(h.fleet.launchListAdd({ ...h.owner, role: 'agent' }, { urls: ['x.example'] })).rejects.toMatchObject({ code: 'owner_required' });
    while (await h.fleet.launchListStep());
    const done = await h.fleet.launchList(h.owner);
    expect(done.left).toBe(0);
    expect(done.items.map((i) => i.state)).toEqual(['launched', 'failed', 'launched']);
    expect((await h.fleet.launchList({ ...h.owner, workspaceId: 'other' })).items).toEqual([]);
  });

  it('reports no-destination products as created, without a campaign', async () => {
    h = await harness();
    // No destinations seeded at all.
    const out = await h.fleet.productBatchLaunch(h.owner, { urls: ['https://acme.example/'] });
    expect(out[0]!.state).toBe('created');
    expect(out[0]!.campaign_id).toBeUndefined();
    expect(out[0]!.product_id).toBeTruthy();
  });

  it('a slow or hanging logo fetch never blocks or fails the launch', async () => {
    // The page returns instantly; every image request hangs forever. The launch must still be
    // recorded, and the call must return well within the logo budget rather than waiting on the
    // icon host — the regression that let a per-URL request outlast the proxy and 502.
    const publicFetch = (async (_input: string | URL, init?: RequestInit) => {
      const accept = String((init?.headers as Record<string, string> | undefined)?.accept ?? '');
      if (accept.includes('image')) return new Promise<Response>(() => {}); // hang
      return new Response(`<title>Acme - a demo</title><link rel="icon" href="http://${PUB_IP}/icon.png">`, { headers: { 'content-type': 'text/html' } });
    }) as unknown as typeof fetch;
    h = await harness([fakeAdapter()], { publicFetch });
    await seedDestinations(h.fleet, h.owner, 3, () => ({ channel: 'directory' }));

    const started = Date.now();
    const out = await h.fleet.productBatchLaunch(h.owner, { urls: [`http://${PUB_IP}/`] });
    const elapsed = Date.now() - started;

    expect(out[0]!.state).toBe('launched');
    expect(out[0]!.queued).toBe(3);
    // Launched despite the logo never arriving, and bounded (did not hang on the icon host).
    expect(elapsed).toBeLessThan(8000);
  }, 15000);

  it('is owner-only: an agent key cannot mass-launch', async () => {
    h = await harness();
    await seedDestinations(h.fleet, h.owner, 1, () => ({ channel: 'directory' }));
    await expect(h.fleet.productBatchLaunch(h.agent, { urls: ['https://acme.example/'] })).rejects.toMatchObject({ code: 'owner_required' });
  });
});

// One launch is several hundred rows. Written one statement at a time, each row was its own
// commit; the local libSQL client is synchronous, so on a busy disk a launch held the whole
// server for 10 to 25 seconds, the health check timed out, the container was restarted in the
// middle of a paste, and the campaigns it was writing were left half-made.
describe('mass paste: a launch is written as whole transactions', () => {
  const ROW_INSERT = /INSERT INTO (campaign_targets|intents|intent_events)\b/;

  it('writes targets, intents and events in batches, never one commit per row', async () => {
    h = await harness([fakeAdapter()]);
    await seedDestinations(h.fleet, h.owner, 30, () => ({ channel: 'directory' }));
    const db = h.fleet.db;
    const execute = db.execute.bind(db);
    const batch = db.batch.bind(db);
    let singleRowWrites = 0;
    let batchedRowWrites = 0;
    db.execute = ((stmt: unknown, ...rest: unknown[]) => {
      const sql = typeof stmt === 'string' ? stmt : (stmt as { sql: string }).sql;
      if (ROW_INSERT.test(sql)) singleRowWrites++;
      return (execute as (...a: unknown[]) => unknown)(stmt, ...rest);
    }) as typeof db.execute;
    db.batch = ((stmts: unknown[], ...rest: unknown[]) => {
      batchedRowWrites += stmts.filter((x) => ROW_INSERT.test(typeof x === 'string' ? x : (x as { sql: string }).sql)).length;
      return (batch as (...a: unknown[]) => unknown)(stmts, ...rest);
    }) as typeof db.batch;

    const out = await h.fleet.productBatchLaunch(h.owner, { urls: ['https://acme.example/'] });

    expect(out[0]!.state).toBe('launched');
    expect(out[0]!.queued).toBe(30);
    expect(singleRowWrites).toBe(0);
    // 30 targets, then 30 intents each with its first event.
    expect(batchedRowWrites).toBe(90);
    expect(await all(db, 'SELECT id FROM intents')).toHaveLength(30);
    expect(await all(db, 'SELECT intent_id FROM intent_events')).toHaveLength(30);
  });

  it('a launch that dies part-way queues nothing, and running it again queues everything', async () => {
    h = await harness([fakeAdapter()]);
    await seedDestinations(h.fleet, h.owner, 5, () => ({ channel: 'directory' }));
    const p = await approvedProduct(h.fleet, h.owner);
    const plan = await h.fleet.campaignPlan(h.agent, { productId: p.id, minExecutableDestinations: 1 });
    await h.fleet.approvalRequest(h.agent, plan.campaign.id);
    await h.fleet.approvalGrant(h.owner, plan.campaign.id);

    // Fail the launch for real, after its rows were written: a statement that cannot run is
    // appended to the same transaction, so the database itself has to undo the rows before it.
    const db = h.fleet.db;
    const batch = db.batch.bind(db);
    db.batch = ((stmts: unknown[], ...rest: unknown[]) =>
      (batch as (...a: unknown[]) => unknown)(
        stmts.some((x) => /INSERT INTO intents\b/.test((x as { sql: string }).sql)) ? [...stmts, 'INSERT INTO no_such_table VALUES (1)'] : stmts,
        ...rest,
      )) as typeof db.batch;
    await expect(h.fleet.campaignRun(h.owner, plan.campaign.id)).rejects.toThrow();
    expect(await all(db, 'SELECT id FROM intents')).toHaveLength(0);
    expect(await all(db, 'SELECT intent_id FROM intent_events')).toHaveLength(0);
    expect((await all<{ status: string }>(db, 'SELECT status FROM campaigns WHERE id = ?', plan.campaign.id))[0]!.status).toBe('approved');

    db.batch = batch as typeof db.batch;
    const run = await h.fleet.campaignRun(h.owner, plan.campaign.id);
    expect(run.queued).toBe(5);
    expect((await all<{ status: string }>(db, 'SELECT status FROM campaigns WHERE id = ?', plan.campaign.id))[0]!.status).toBe('running');
  });

  it('a plan that dies part-way leaves no campaign behind', async () => {
    h = await harness([fakeAdapter()]);
    await seedDestinations(h.fleet, h.owner, 5, () => ({ channel: 'directory' }));
    const p = await approvedProduct(h.fleet, h.owner);
    const db = h.fleet.db;
    const batch = db.batch.bind(db);
    db.batch = ((stmts: unknown[], ...rest: unknown[]) =>
      (batch as (...a: unknown[]) => unknown)(
        stmts.some((x) => /INSERT INTO campaign_targets\b/.test((x as { sql: string }).sql)) ? [...stmts, 'INSERT INTO no_such_table VALUES (1)'] : stmts,
        ...rest,
      )) as typeof db.batch;
    await expect(h.fleet.campaignPlan(h.agent, { productId: p.id, minExecutableDestinations: 1 })).rejects.toThrow();
    expect(await all(db, 'SELECT id FROM campaigns')).toHaveLength(0);
    expect(await all(db, 'SELECT id FROM campaign_targets')).toHaveLength(0);
  });

  it('a destination the product is already queued on is reported as a duplicate and leaves no stray event', async () => {
    h = await harness([fakeAdapter()]);
    await seedDestinations(h.fleet, h.owner, 3, () => ({ channel: 'directory' }));
    const p = await approvedProduct(h.fleet, h.owner);
    // Two campaigns planned before either runs, so both believe all three destinations are open.
    const a = await h.fleet.campaignPlan(h.agent, { productId: p.id, minExecutableDestinations: 1 });
    const b = await h.fleet.campaignPlan(h.agent, { productId: p.id, minExecutableDestinations: 1 });
    for (const c of [a, b]) {
      await h.fleet.approvalRequest(h.agent, c.campaign.id);
      await h.fleet.approvalGrant(h.owner, c.campaign.id);
    }
    expect((await h.fleet.campaignRun(h.owner, a.campaign.id)).queued).toBe(3);
    const second = await h.fleet.campaignRun(h.owner, b.campaign.id);
    expect(second.queued).toBe(0);
    expect(second.duplicates.sort()).toEqual(['dest-0', 'dest-1', 'dest-2']);
    expect(await all(h.fleet.db, 'SELECT id FROM intents')).toHaveLength(3);
    expect(await all(h.fleet.db, 'SELECT intent_id FROM intent_events')).toHaveLength(3);
  });
});

describe('normalizeLaunchUrl', () => {
  it('adds https to bare domains and rejects non-domains', () => {
    expect(normalizeLaunchUrl('acme.com')).toBe('https://acme.com/');
    expect(normalizeLaunchUrl('acme.com/launch')).toBe('https://acme.com/launch');
    expect(normalizeLaunchUrl('https://acme.com')).toBe('https://acme.com/');
    expect(normalizeLaunchUrl('  <https://acme.com>  ')).toBe('https://acme.com/');
    expect(normalizeLaunchUrl('localhost')).toBeNull();
    expect(normalizeLaunchUrl('not a url')).toBeNull();
    expect(normalizeLaunchUrl('ftp://acme.com')).toBeNull();
    expect(normalizeLaunchUrl('')).toBeNull();
  });
});
