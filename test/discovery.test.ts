import { afterEach, describe, expect, it } from 'vitest';
import { analyzeHome, analyzeSubmit, bareHosts, DIRECTORY_NAME, ignoredHost, isBadgeLink, pageLinks, siteName, textUrls, verdict, visibleText } from '../src/discover-analyze.js';
import { probeSite, type PageFetcher } from '../src/discover-probe.js';
import { all, one, run } from '../src/db.js';
import { buildApp } from '../src/http.js';
import { harness, type Harness } from './helpers.js';

process.env.PROFULLSTACK_FOOTER_OFFLINE ??= '1';

const listing = (n: number) => Array.from({ length: n }, (_, i) => `<a href="/tool/thing-${i}"><h3>Thing ${i}</h3><p>Launch your startup faster with Thing ${i}</p></a>`).join('');
const HOME = `<html><head><title>ToolPile | A curated directory of AI tools</title><meta name="description" content="Discover and browse the best AI tools. Submit your tool for free."><meta property="og:site_name" content="ToolPile"></head>
<body><nav><a href="/">Home</a><a href="/categories">Categories</a><a href="/submit">Submit your tool</a><a href="/blog/how-to-submit-your-startup">How to submit your startup to 100 directories, a long guide</a></nav>
${listing(12)}
<footer><a href="https://otherdir.example/p/toolpile"><img src="https://otherdir.example/badge.svg" alt="Featured on OtherDir"></a>
<a href="https://aitoolsindex.example/">AI Tools Index</a><a href="https://acmewidgets.example/?ref=toolpile">Acme</a><a href="https://twitter.com/toolpile">Twitter</a></footer></body></html>`;
const FORM = `<html><body><h1>Submit your tool</h1><p>Free listings are reviewed in 7 days. Skip the queue for $29.</p>
<form method="post"><input name="name" placeholder="Tool name"><input type="url" name="website" placeholder="https://"><input type="email" name="email"><textarea name="description"></textarea><button>Submit</button></form></body></html>`;

const site = (pages: Record<string, string | number>): PageFetcher & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    text: async (url: string) => {
      asked.push(url);
      const p = pages[url] ?? pages[url.replace(/\/$/, '')];
      if (p === undefined) throw Object.assign(new Error(`404 from ${url}`), { code: 'status', status: 404 });
      if (typeof p === 'number') throw Object.assign(new Error(`${p} from ${url}`), { code: p === 0 ? 'robots' : 'status', status: p });
      return { url, status: 200, text: p };
    },
  };
};

describe('reading a site', () => {
  it('finds the submit link by its short call to action, not a listing or an article that uses the same words', () => {
    const home = analyzeHome(HOME, 'https://toolpile.example/');
    expect(home.submit[0]).toBe('https://toolpile.example/submit');
    expect(home.submit).not.toContain('https://toolpile.example/blog/how-to-submit-your-startup');
    expect(home.score).toBeGreaterThanOrEqual(6);
    expect(siteName(home, 'toolpile.example')).toBe('ToolPile');
  });
  it('calls a plain listing form likely, and says free with paid upgrades', () => {
    const home = analyzeHome(HOME, 'https://toolpile.example/');
    const v = verdict(home, 'https://toolpile.example/submit', analyzeSubmit(FORM, 'https://toolpile.example/submit'));
    expect(v).toMatchObject({ directory: true, hint: 'likely', why: 'form', fee: 'source_labeled_free' });
    expect(v.fee_note).toMatch(/paid upgrades from \$29/);
  });
  it('calls a CAPTCHA, a Google-only sign-in and a paid-only form unlikely', () => {
    const home = analyzeHome(HOME, 'https://toolpile.example/');
    const v = (html: string, url = 'https://toolpile.example/submit') => verdict(home, 'https://toolpile.example/submit', analyzeSubmit(html, url, 'https://toolpile.example/submit'));
    expect(v(FORM.replace('<button>', '<div class="cf-turnstile" data-sitekey="x"></div><button>'))).toMatchObject({ hint: 'unlikely', why: 'captcha' });
    expect(v('<html><body><h1>Sign in to submit</h1><a href="/auth/google">Continue with Google</a><a href="/auth/github">Continue with GitHub</a></body></html>', 'https://toolpile.example/login')).toMatchObject({ hint: 'unlikely', why: 'sso' });
    expect(v('<html><body><h1>Submit</h1><p>One-time listing fee: $49.</p><form><input name="url" type="url"><input name="name"></form><script src="https://js.stripe.com/v3"></script></body></html>')).toMatchObject({ hint: 'unlikely', why: 'paid', fee: 'paid' });
  });
  it('does not call a form likely when a sign-in button sits beside it or it is one field of several steps', () => {
    const home = analyzeHome(HOME, 'https://toolpile.example/');
    const v = (html: string) => verdict(home, 'https://toolpile.example/submit', analyzeSubmit(html, 'https://toolpile.example/submit'));
    expect(v(FORM.replace('<h1>', '<a href="/auth/google">Sign in with Google</a><h1>'))).toMatchObject({ hint: 'maybe', why: 'sign_in_first' });
    expect(v('<html><body><form><input type="url" name="url" placeholder="https://yoursite.com"><button>Next</button></form></body></html>')).toMatchObject({ hint: 'maybe', why: 'first_step' });
  });
  it('notices a free listing that depends on a badge', () => {
    const s = analyzeSubmit(FORM.replace('Free listings are reviewed in 7 days.', 'Free listings require our badge on your homepage. We verify the badge before approval.'), 'https://toolpile.example/submit');
    expect(s.badge).toBe('required');
    expect(verdict(analyzeHome(HOME, 'https://toolpile.example/'), 'https://toolpile.example/submit', s).fee_note).toMatch(/badge/);
    expect(analyzeSubmit(FORM, 'https://toolpile.example/submit').badge).toBeNull();
  });
  it('tells a badge link, a directory-named host and a platform apart', () => {
    const home = analyzeHome(HOME, 'https://toolpile.example/');
    const by = Object.fromEntries(home.outbound.map((l) => [l.host, l]));
    expect(isBadgeLink(by['otherdir.example']!)).toBe(true);
    expect(isBadgeLink(by['acmewidgets.example']!)).toBe(false);
    expect(ignoredHost('twitter.com')).toBe(true);
    expect(ignoredHost('docs.google.com')).toBe(true);
    expect(ignoredHost('aitoolsindex.example')).toBe(false);
  });
  it('is not a directory without a way to submit, or when the submit link is for something else', () => {
    const blog = '<html><head><title>My blog</title></head><body><a href="/about">About</a><a href="/contact">Submit a request</a><a href="/jobs/new">Post a job</a></body></html>';
    const home = analyzeHome(blog, 'https://blog.example/');
    expect(home.submit).toEqual([]);
    expect(verdict(home, null, null).directory).toBe(false);
  });
  it('reads a page of unclosed anchors and scripts in bounded time', () => {
    const bad = '<a href="/x">'.repeat(60_000);
    const t = Date.now();
    expect(pageLinks(bad, 'https://bad.example/').length).toBe(4000);
    expect(visibleText(`<script>${'x'.repeat(50_000)}${bad}`)).toBe('');
    expect(visibleText(`${'<style>a{}</style><p>hi</p>'.repeat(20_000)}`).startsWith('hi hi')).toBe(true);
    analyzeHome(bad, 'https://bad.example/');
    analyzeSubmit(bad, 'https://bad.example/');
    expect(Date.now() - t).toBeLessThan(1500);
  });
  it('pulls addresses out of a README', () => {
    expect(textUrls('- [Dir](https://dir.example/submit), and https://other.example. Also <https://third.example/a?b=1>')).toEqual(['https://dir.example/submit', 'https://other.example', 'https://third.example/a?b=1']);
  });
  it('reads site names printed as plain text, for lists that do not link them', () => {
    expect(bareHosts('1. toolpile.com | DA 40\n2. www.saas-hub.io, free\nsee README.md and v1.2.3 and foo.example')).toEqual(['toolpile.com', 'saas-hub.io']);
  });
  it('keeps a bulk host name only when the name itself says directory', () => {
    const keep = (h: string) => DIRECTORY_NAME.test(h);
    expect(['aitoolhunt', 'saashub', 'startupbase', 'launchingnext', 'webdirectory', 'indiehackers', 'toolify'].filter((h) => !keep(h))).toEqual([]);
    expect(['bankofamerica', 'nytimes', 'weather', 'shoes4u', 'mariospizza'].filter(keep)).toEqual([]);
  });
  it('ships a seed file of list pages the daemon can load', async () => {
    const { loadSeeds } = await import('../src/discovery-daemon.js');
    const seeds = loadSeeds();
    expect(seeds.lists.length).toBeGreaterThan(100);
    for (const l of seeds.lists) expect(() => new URL(l.url)).not.toThrow();
    expect(new Set(seeds.lists.map((l) => l.url)).size).toBe(seeds.lists.length);
  });
  it('probes home then submit, and takes a listing form on the home page itself', async () => {
    const f = site({ 'https://toolpile.example/': HOME, 'https://toolpile.example/submit': FORM });
    const p = await probeSite(f, 'https://toolpile.example/');
    expect(p).toMatchObject({ outcome: 'directory', host: 'toolpile.example' });
    expect(f.asked).toEqual(['https://toolpile.example/', 'https://toolpile.example/submit']);
    const onHome = HOME.replace('<a href="/submit">Submit your tool</a>', '').replace('<footer>', '<form><input name="title"><input name="url" type="url"><textarea name="about"></textarea></form><footer>');
    expect(await probeSite(site({ 'https://toolpile.example/': onHome }), 'https://toolpile.example/')).toMatchObject({ outcome: 'directory', verdict: { submission_url: 'https://toolpile.example/', hint: 'likely' } });
    expect(await probeSite(site({ 'https://x.example/': 403 }), 'https://x.example/')).toMatchObject({ outcome: 'blocked' });
    expect(await probeSite(site({ 'https://x.example/': 0 }), 'https://x.example/')).toMatchObject({ outcome: 'robots' });
    expect(await probeSite(site({}), 'https://gone.example/')).toMatchObject({ outcome: 'dead' });
  });
});

describe('the discovery queue', () => {
  let h: Harness;
  afterEach(() => h?.cleanup());

  it('answers for every address handed in, and tries the form a deep link names', async () => {
    h = await harness();
    const d = h.fleet.discovery;
    const r = await d.submit(['toolpile.example/hidden-form', 'https://www.toolpile.example/', 'plain.example', 'twitter.com', 'not an address', 'javascript:alert(1)', '']);
    expect(r).toMatchObject({ accepted: 2, queued: 2, rejected: 4 });
    // Home first, then the page that was named, though nothing on the home page links to it.
    const home = HOME.replace('<a href="/submit">Submit your tool</a>', '');
    const f = site({ 'https://toolpile.example/': home, 'https://toolpile.example/hidden-form': FORM });
    const row = (await d.claim(10)).find((x) => x.host === 'toolpile.example')!;
    expect(await d.read(f, row)).toMatchObject({ state: 'directory', promoted: true });
    expect(f.asked).toEqual(['https://toolpile.example/', 'https://toolpile.example/hidden-form']);
    expect((await h.fleet.catalogGet('toolpile-example')).submission_url).toBe('https://toolpile.example/hidden-form');
    expect((await d.submit(['toolpile.example', 'plain.example'])).results.map((x) => x.status)).toEqual(['listed', 'waiting']);
    // Read and turned down once: the bare name is not read again, its submit page is.
    await d.read(site({ 'https://plain.example/': '<title>Plain</title><p>Hello there</p>' }), { host: 'plain.example', role: 'candidate', url: null, destination_id: null });
    expect((await d.submit(['plain.example'])).results[0]).toMatchObject({ status: 'read' });
    expect((await d.submit(['plain.example/submit'])).queued).toBe(1);
  });

  it('reads known directories again for products it has not seen, so the queue refills itself', async () => {
    h = await harness();
    const d = h.fleet.discovery;
    const db = h.fleet.db;
    await d.add([{ host: 'toolpile.example', source: 'seed' }]);
    await d.read(site({ 'https://toolpile.example/': HOME, 'https://toolpile.example/submit': FORM }), (await d.claim(1))[0]!);
    // Not due yet, then due.
    expect(await d.claimRevisits(5)).toEqual([]);
    await run(db, "UPDATE discovery_hosts SET next_at = '2020-01-01T00:00:00.000Z' WHERE host = 'toolpile.example'");
    await run(db, "UPDATE discovery_hosts SET state = 'harvested' WHERE role = 'product'");
    const [due] = await d.claimRevisits(5);
    expect(due).toMatchObject({ host: 'toolpile.example' });
    expect(await d.claimRevisits(5)).toEqual([]);

    const home = '<title>ToolPile</title><a href="/tool/alpha">New one</a><a href="/tool/submit">x</a>';
    const pages = { 'https://toolpile.example/': home, 'https://toolpile.example/tool/alpha': '<a href="https://acmewidget.example/">Visit</a><a href="/tool/other">Other</a>' };
    expect(await d.revisit(site(pages), due!)).toMatchObject({ ok: true, leads: 1 });
    expect(await one(db, "SELECT role, state, via FROM discovery_hosts WHERE host = 'acmewidget.example'")).toEqual({ role: 'product', state: 'new', via: 'toolpile.example' });
    // The same page again has nothing new, and a site that is down waits longest. Neither leaves the catalog.
    const next = async () => Date.parse((await one<{ next_at: string }>(db, "SELECT next_at FROM discovery_hosts WHERE host = 'toolpile.example'"))!.next_at) - Date.now();
    const soon = await next();
    expect(await d.revisit(site(pages), due!)).toMatchObject({ leads: 0 });
    const quiet = await next();
    expect(await d.revisit(site({}), due!)).toMatchObject({ ok: false });
    expect(soon).toBeLessThan(quiet);
    expect(quiet).toBeLessThan(await next());
    expect(await d.stats()).toMatchObject({ directories: 1, revisits_due: 0, revisited_last_day: 1 });
    expect((await h.fleet.catalogGet('toolpile-example')).archived).toBe(false);
  });

  it('takes leads from pit.world and NicheDB, and serves the catalog as public facts', async () => {
    h = await harness();
    const d = h.fleet.discovery;
    const db = h.fleet.db;
    const app = buildApp(h.fleet, { publicOrigin: 'http://localhost', crawlGate: null });
    await app.request('/api/v1/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ urls: ['toolpile.example/submit'], via: 'pitbot' }) });
    expect(await one(db, 'SELECT source, via, role FROM discovery_hosts')).toEqual({ source: 'pitbot', via: 'pit.world', role: 'candidate' });
    const item = (id: number, collection: string, data: object) => ({ id, collection, data });
    expect(await d.nichedbLeads([
      item(4, 'launches', { website: 'https://acme.example/p?utm=1' }),
      item(3, 'directory', { row: { url: 'https://plumber.example' } }),
      item(2, 'directory', { row: { url: 'https://saashub-list.example' } }),
      item(1, 'mcp', { homepage: null }),
    ])).toBe(2);
    expect(await all(db, "SELECT host, role, url FROM discovery_hosts WHERE source = 'nichedb' ORDER BY host")).toEqual([
      { host: 'acme.example', role: 'product', url: 'https://acme.example/' },
      { host: 'saashub-list.example', role: 'candidate', url: null },
    ]);
    const row = (await d.claim(10)).find((x) => x.host === 'toolpile.example')!;
    await d.read(site({ 'https://toolpile.example/': HOME, 'https://toolpile.example/submit': FORM }), row);
    const get = async (q = '') => (await (await app.request(`/api/v1/directories${q}`)).json()) as any;
    const all1 = await get();
    expect(all1.directories).toHaveLength(1);
    expect(all1.directories[0]).toMatchObject({ slug: 'toolpile-example', price: 'free', automatic: 'likely', submit_url: 'https://toolpile.example/submit' });
    expect(all1.next).toBeNull();
    expect((await get('?limit=1')).next).toBe(all1.directories[0].id);
    expect((await get(`?after=${all1.directories[0].id}`)).directories).toEqual([]);
    expect((await get('?since=2999-01-01')).directories).toEqual([]);
  });

  it('takes a list over the public API as JSON or plain text', async () => {
    h = await harness();
    const app = buildApp(h.fleet, { publicOrigin: 'http://localhost', crawlGate: null });
    const post = (type: string, body: string) => app.request('/api/v1/submit', { method: 'POST', headers: { 'content-type': type }, body });
    expect(await (await post('text/plain', 'one.example\r\n\r\ntwo.example/submit\n')).json()).toMatchObject({ queued: 2 });
    expect(await (await post('application/json', JSON.stringify({ urls: ['one.example', 'three.example'] }))).json()).toMatchObject({ queued: 1, waiting: 1 });
    expect((await post('application/json', '{"urls":[]}')).status).toBe(400);
    expect((await post('text/plain', 'x.example\n'.repeat(5001))).status).toBe(400);
  });

  it('adds a directory it read to the catalog with a guess, and queues what the page points at', async () => {
    h = await harness();
    const d = h.fleet.discovery;
    expect(await d.add([{ host: 'www.toolpile.example', source: 'seed' }, { host: 'toolpile.example', source: 'link' }, { host: 'twitter.com', source: 'seed' }])).toBe(1);
    const [row] = await d.claim(10);
    expect(row).toMatchObject({ host: 'toolpile.example', role: 'candidate' });
    expect(await d.claim(10)).toEqual([]);
    const r = await d.read(site({ 'https://toolpile.example/': HOME, 'https://toolpile.example/submit': FORM }), row!);
    expect(r).toMatchObject({ state: 'directory', promoted: true });
    const dest = await h.fleet.catalogGet('toolpile-example');
    expect(dest).toMatchObject({ name: 'ToolPile', channel: 'directory', fee_status: 'source_labeled_free', auto_hint: 'likely', submission_url: 'https://toolpile.example/submit', adapter_id: null, automation_permission: 'unknown' });
    expect(dest.categories).toContain('ai');
    expect(dest.source).toBe('discovery:seed');
    expect(dest.qualification.stages.release_qualifying).toBe(false);
    const queued = await all<{ host: string; role: string; source: string }>(h.fleet.db, "SELECT host, role, source FROM discovery_hosts WHERE state = 'new' ORDER BY score DESC");
    expect(queued).toEqual([
      { host: 'otherdir.example', role: 'candidate', source: 'badge' },
      { host: 'aitoolsindex.example', role: 'candidate', source: 'link' },
      { host: 'acmewidgets.example', role: 'product', source: 'product' },
    ]);
    // Reading it again changes nothing: the catalog already has it.
    expect(await d.add([{ host: 'toolpile.example', source: 'badge' }])).toBe(0);
    expect((await h.fleet.catalogStats()).discovered).toBe(1);
  });

  it('reads a listed product only for the badges on its page', async () => {
    h = await harness();
    const d = h.fleet.discovery;
    await d.add([{ host: 'acmewidgets.example', role: 'product', source: 'product' }]);
    const [row] = await d.claim(1);
    const page = '<html><body><a href="https://launchpile.example/p/acme"><img src="https://launchpile.example/badges/featured.svg" alt="Featured on LaunchPile"></a><a href="https://partner.example/">Partner</a></body></html>';
    const f = site({ 'https://acmewidgets.example/': page });
    expect(await d.read(f, row!)).toMatchObject({ state: 'harvested', leads: 1, promoted: false });
    expect(f.asked).toEqual(['https://acmewidgets.example/']);
    expect(await one(h.fleet.db, "SELECT source FROM discovery_hosts WHERE host = 'launchpile.example'")).toEqual({ source: 'badge' });
    expect(await one(h.fleet.db, "SELECT 1 AS x FROM discovery_hosts WHERE host = 'partner.example'")).toBeNull();
  });

  it('only writes the guess on a destination the catalog already had', async () => {
    h = await harness();
    await h.fleet.catalogUpsert(h.owner, { slug: 'toolpile', name: 'Tool Pile (reviewed)', canonical_domain: 'toolpile.example', kind: 'directory', fee_status: 'paid', website_url: 'https://toolpile.example/', submission_url: 'https://toolpile.example/submit' });
    const d = h.fleet.discovery;
    expect(await d.syncCatalog()).toBe(1);
    const [row] = await d.claim(1);
    expect(row).toMatchObject({ role: 'catalog' });
    await d.read(site({ 'https://toolpile.example/': HOME, 'https://toolpile.example/submit': FORM }), row!);
    expect(await h.fleet.catalogGet('toolpile')).toMatchObject({ name: 'Tool Pile (reviewed)', fee_status: 'paid', auto_hint: 'likely', discovered_at: null });
    expect((await all(h.fleet.db, 'SELECT id FROM destinations')).length).toBe(1);
  });

  it('takes bulk host names through the worker key only, keeping the ones that read like a directory', async () => {
    h = await harness(undefined, { auto: { runnerKey: 'k', perPeriod: 3 } });
    const app = buildApp(h.fleet, { publicOrigin: 'http://localhost', crawlGate: null });
    const post = (key: string, body: unknown) => app.request('/worker/v1/discovery/hosts', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await post('wrong', { hosts: ['aitools.example'] })).status).toBe(401);
    const r = await post('k', { hosts: ['https://www.aitools.example/x', 'saasdirectory.example', 'bank.example', 'not a host', 'github.com'] });
    expect(await r.json()).toEqual({ added: 2, skipped: 3 });
    const status = (await (await app.request('/api/v1/daemon')).json()) as { on: boolean; queue: { waiting: number } };
    expect(status).toMatchObject({ on: false, queue: { waiting: 2 } });
  });
});

describe('our own workspaces', () => {
  let h: Harness;
  afterEach(() => h?.cleanup());

  it('scouts a directory once across our workspaces, and one product\'s trouble does not unseat a directory that works', async () => {
    h = await harness(undefined, { auto: { runnerKey: 'k', perPeriod: 3, lanes: 3 }, billing: { apiKey: 'k', webhookSecret: 's', priceUsd: 19, days: 30, freeSubmissions: 2, admins: ['u_a', 'u_b'] } });
    const db = h.fleet.db;
    const now = new Date().toISOString();
    for (const ws of ['a', 'b']) {
      await run(db, 'INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', ws, ws, now);
      await run(db, 'INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)', `u_${ws}`, `${ws}@x.test`, now, now);
      await run(db, "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'owner', ?)", `u_${ws}`, ws, now);
      const a = { workspaceId: ws, role: 'owner' as const, id: `user:u_${ws}` };
      const p = (await h.fleet.productCreate(a, { url: `https://${ws}.test/`, name: `Product ${ws}`, tagline: 'Does things', description: 'It does things well.', categories: ['saas'] } as never)) as { id: string };
      await h.fleet.productApproveFacts(a, p.id);
      await h.fleet.auto.set(a, true, true);
    }
    const d = h.fleet.discovery;
    await d.add([{ host: 'toolpile.example', source: 'seed' }]);
    await d.read(site({ 'https://toolpile.example/': HOME.replace('AI tools', 'tools').replace('best AI tools', 'best tools'), 'https://toolpile.example/submit': FORM }), (await d.claim(1))[0]!);

    expect(await h.fleet.houseTopUp()).toMatchObject({ workspaces: 2, scouted: 1 });
    expect((await all(db, 'SELECT 1 FROM intents')).length).toBe(1);

    const app = buildApp(h.fleet, { publicOrigin: 'http://localhost', crawlGate: null });
    const worker = async (path: string, body: unknown) => (await (await app.request(`/worker/v1${path}`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any;
    const first = (await worker('/claim', { worker: 'w', engine: 7 })).job;
    await worker(`/runs/${first.run_id}/finish`, { status: 'submitted', confirmation: 'Thanks! Your tool was submitted for review.', outlook: 'works' });
    // The other workspace follows now that the form is known to work.
    expect(await h.fleet.houseTopUp()).toMatchObject({ fanned: 1 });
    const second = (await worker('/claim', { worker: 'w', engine: 7 })).job;
    expect(second.workspace_id).not.toBe(first.workspace_id);
    await worker(`/runs/${second.run_id}/finish`, { status: 'needs_human', reason: 'the form refused it: The badge must be on your homepage', outlook: 'unclear' });
    expect(await one(db, 'SELECT outlook FROM directory_memory')).toEqual({ outlook: 'works' });
    expect((await h.fleet.catalogStats()).automated).toBe(1);
    // A CAPTCHA is about the directory, and does replace it.
    await h.fleet.auto.learn([{ slug: 'toolpile-example', outlook: 'works' }]);
    await run(db, "UPDATE auto_runs SET status = 'running' WHERE id = ?", second.run_id);
    await worker(`/runs/${second.run_id}/finish`, { status: 'needs_human', reason: 'CAPTCHA on the form', outlook: 'captcha' });
    expect(await one(db, 'SELECT outlook FROM directory_memory')).toEqual({ outlook: 'captcha' });
  });

  it('scouts a new directory with one product, then fans out to every product once the form is known to work', async () => {
    h = await harness(undefined, { auto: { runnerKey: 'k', perPeriod: 3 }, billing: { apiKey: 'k', webhookSecret: 's', priceUsd: 19, days: 30, freeSubmissions: 2, admins: ['u_house'] } });
    const db = h.fleet.db;
    const now = new Date().toISOString();
    for (const [ws, user] of [['house', 'u_house'], ['cust', 'u_cust']] as const) {
      await run(db, 'INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', ws, ws, now);
      await run(db, 'INSERT INTO users (id, email, created_at, updated_at, pro_until) VALUES (?, ?, ?, ?, ?)', user, `${user}@x.test`, now, now, new Date(Date.now() + 9e8).toISOString());
      await run(db, "INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'owner', ?)", user, ws, now);
      const a = { workspaceId: ws, role: 'owner' as const, id: `user:${user}` };
      for (const n of ['one', 'two', 'three']) {
        const p = (await h.fleet.productCreate(a, { url: `https://${n}-${ws}.test/`, name: `${n} ${ws}`, tagline: 'Does things', description: 'It does things well.', categories: ['saas'] } as never)) as { id: string };
        await h.fleet.productApproveFacts(a, p.id);
      }
      await h.fleet.auto.set(a, true, true);
    }
    const d = h.fleet.discovery;
    await d.add([{ host: 'toolpile.example', source: 'seed' }]);
    await d.read(site({ 'https://toolpile.example/': HOME.replace('AI tools', 'tools').replace('best AI tools', 'best tools'), 'https://toolpile.example/submit': FORM }), (await d.claim(1))[0]!);

    expect(await h.fleet.houseTopUp()).toMatchObject({ workspaces: 1, scouted: 1, fanned: 0 });
    const scout = await all<{ workspace_id: string; state: string }>(db, 'SELECT workspace_id, state FROM intents');
    expect(scout).toEqual([{ workspace_id: 'house', state: 'needs_human' }]);
    // Nothing more until the runner has been there.
    expect(await h.fleet.houseTopUp()).toMatchObject({ scouted: 0, fanned: 0, campaigns: 0 });

    const app = buildApp(h.fleet, { publicOrigin: 'http://localhost', crawlGate: null });
    const worker = async (path: string, body: unknown) => (await (await app.request(`/worker/v1${path}`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any;
    const job = (await worker('/claim', { worker: 'w', engine: 5 })).job;
    expect(job.workspace_id).toBe('house');
    await worker(`/runs/${job.run_id}/finish`, { status: 'submitted', confirmation: 'Thanks! Your tool was submitted for review.', outlook: 'works' });

    expect(await h.fleet.houseTopUp()).toMatchObject({ fanned: 2 });
    expect((await all(db, "SELECT 1 FROM intents WHERE workspace_id = 'house'")).length).toBe(3);
    expect((await all(db, "SELECT 1 FROM intents WHERE workspace_id = 'cust'")).length).toBe(0);
    expect(await h.fleet.houseTopUp()).toMatchObject({ scouted: 0, fanned: 0, campaigns: 0 });
    expect(await h.fleet.catalogStats()).toMatchObject({ automated: 1, discovered: 1 });
    expect((await h.fleet.catalogSearch(undefined, 10, 0, { auto: 'works' })).map((x) => x.slug)).toEqual(['toolpile-example']);
  });
});
