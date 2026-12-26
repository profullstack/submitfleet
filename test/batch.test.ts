import { afterEach, describe, expect, it } from 'vitest';
import { all } from '../src/db.js';
import { normalizeLaunchUrl } from '../src/service.js';
import { fakeAdapter, harness, seedDestinations, type Harness } from './helpers.js';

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
