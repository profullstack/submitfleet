import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/http.js';
import { harness, type Harness } from './helpers.js';

process.env.PROFULLSTACK_FOOTER_OFFLINE ??= '1';
let h: Harness;
let app: ReturnType<typeof buildApp>;
let id: string;
const publicFetch = vi.fn(async (u: string | URL | Request) => (String(u) === 'https://93.184.215.14/badge/acme.svg' ? new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }) : new Response('no', { status: 404 })));
const badges = async (host: string) => ((await (await app.request(`/badges/${host}.json`)).json()) as { listings: Array<Record<string, unknown>> }).listings;
const open = async (trusted: boolean) => {
  h = await harness(undefined, { publicFetch: publicFetch as unknown as typeof fetch, badgeWorkspaces: '' });
  if (trusted) h.fleet.config.badgeWorkspaces = h.owner.workspaceId;
  app = buildApp(h.fleet, { mailer: async () => {}, publicOrigin: 'http://localhost', crawlGate: null });
  id = ((await h.fleet.productCreate(h.owner, { url: 'https://www.acme.test/', name: 'Acme' } as never)) as { id: string }).id;
};
beforeEach(() => open(true));
afterEach(() => h?.cleanup());

describe('listings', () => {
  it("serves a site its own ids, with the directory's badge when there is one", async () => {
    await h.fleet.listingAdd(h.owner, id, { url: 'https://93.184.215.14/product/acme' });
    await h.fleet.listingAdd(h.owner, id, { url: 'https://other.example/tools/acme-1', name: 'Other' });
    expect(await badges('acme.test')).toEqual([
      { directory: '93.184.215.14', name: '93.184.215.14', url: 'https://93.184.215.14/product/acme', badge_url: 'https://93.184.215.14/badge/acme.svg' },
      { directory: 'other.example', name: 'Other', url: 'https://other.example/tools/acme-1', badge_url: null },
    ]);
    expect(await badges('someone-else.test')).toEqual([]);
    expect(await badges('notacme.test')).toEqual([]);
  });
  it('one per directory: adding again corrects it', async () => {
    await h.fleet.listingAdd(h.owner, id, { url: 'https://93.184.215.14/product/wrong' });
    await h.fleet.listingAdd(h.owner, id, { url: 'https://93.184.215.14/product/acme' });
    expect((await h.fleet.listingList(h.owner, id)).map((l) => l.url)).toEqual(['https://93.184.215.14/product/acme']);
  });
  it('is only for the owner to change, and only https', async () => {
    await expect(h.fleet.listingAdd(h.agent, id, { url: 'https://93.184.215.14/product/acme' })).rejects.toMatchObject({ code: 'owner_required' });
    await expect(h.fleet.listingAdd(h.owner, id, { url: 'http://93.184.215.14/x' })).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(h.fleet.listingAdd(h.owner, id, { url: 'https://93.184.215.14/x', badge_url: 'javascript:alert(1)' })).rejects.toMatchObject({ code: 'invalid_request' });
  });
  it('a workspace that is not trusted cannot put anything in a site footer', async () => {
    h.cleanup();
    await open(false);
    await h.fleet.listingAdd(h.owner, id, { url: 'https://93.184.215.14/product/acme' });
    expect(await badges('acme.test')).toEqual([]);
  });
});
