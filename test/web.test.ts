import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetRateLimits } from '../src/auth.js';
import { buildApp } from '../src/http.js';
import type { Mail } from '../src/mail.js';
import { harness, type Harness } from './helpers.js';

// Render the footer from the bundled template: no CDN fetch in tests.
process.env.PROFULLSTACK_FOOTER_OFFLINE ??= '1';

let h: Harness;
let mails: Mail[];
let app: ReturnType<typeof buildApp>;
const ORIGIN = 'http://localhost';

beforeEach(async () => {
  resetRateLimits();
  h = await harness();
  await h.fleet.loadBundledCatalog();
  mails = [];
  app = buildApp(h.fleet, { mailer: async (m) => void mails.push(m), publicOrigin: ORIGIN });
});
afterEach(() => h?.cleanup());

const jar = new Map<string, string>();
function cookies(res: Response) {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(';');
    const [k, v] = kv!.split('=');
    if (v) jar.set(k!, v);
    else jar.delete(k!);
  }
}
async function req(method: string, path: string, body?: unknown, opts: { origin?: string | null; cookie?: boolean; form?: boolean } = {}) {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.cookie !== false && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  let payload: string | undefined;
  if (body !== undefined) {
    headers['content-type'] = opts.form ? 'application/x-www-form-urlencoded' : 'application/json';
    payload = opts.form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body);
  }
  const res = await app.request(path, { method, headers, body: payload, redirect: 'manual' });
  cookies(res);
  return res;
}
const tokenFrom = (m: Mail) => /#t=([\w-]+)/.exec(m.text)![1]!;

describe('pages', () => {
  it('serves sitemap.xml and a robots.txt that points at it, on the public origin', async () => {
    const sm = await req('GET', '/sitemap.xml');
    expect(sm.status).toBe(200);
    expect(sm.headers.get('content-type')).toContain('application/xml');
    const xml = await sm.text();
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${ORIGIN}/</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/docs</loc>`);
    expect(xml).not.toContain('/app');
    const robots = await req('GET', '/robots.txt');
    expect(robots.status).toBe(200);
    expect(robots.headers.get('content-type')).toContain('text/plain');
    expect(await robots.text()).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
  });

  it('landing shows the live catalog counts and strict CSP', async () => {
    const res = await req('GET', '/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(res.headers.get('content-security-policy')).toContain('frame-src https://crawlproof.com');
    // no-referrer makes browsers send Origin: null on same-site form posts, which breaks the consent form.
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    const html = await res.text();
    expect(html).not.toContain('{{');
    expect(html).toMatch(/<b>1,026<\/b><span>destinations in the catalog/);
  });

  it('the pricing block has a way to start, and /signup is titled as a sign-up', async () => {
    const landing = await (await app.request('/')).text();
    const at = landing.indexOf('id="pricing"');
    const pricing = landing.slice(at, landing.indexOf('</section>', at));
    expect(pricing).toContain('href="/signup"');
    expect(pricing).toContain('href="/buy/full"');
    expect(pricing).toContain('href="/buy/pro"');
    expect(await (await app.request('/signup')).text()).toContain('<title>SubmitFleet: create your account</title>');
    expect(await (await app.request('/login')).text()).toContain('<title>SubmitFleet: sign in</title>');
  });

  it('/pricing leads with the full launch and a directory count that is never above the real one', async () => {
    const res = await req('GET', '/pricing');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain('{{');
    const { launchable } = await h.fleet.catalogStats();
    const shown = Number(/<h1>\$199 for ([\d,]+)\+ directories<\/h1>/.exec(html)![1]!.replace(',', ''));
    expect(shown).toBeGreaterThan(0);
    expect(launchable - shown).toBeGreaterThanOrEqual(0);
    expect(launchable - shown).toBeLessThan(100);
    // A new page never meets a stylesheet cached before the deploy.
    const css = /href="(\/assets\/site\.css\?v=[0-9a-f]+)"/.exec(html)![1]!;
    expect((await req('GET', css)).status).toBe(200);
  });

  it('the app redirects to sign-in when signed out, and pages carry no inline script or style', async () => {
    jar.clear();
    const res = await req('GET', '/app/products');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login?next=%2Fapp%2Fproducts');
    for (const p of ['/', '/login', '/signup', '/auth/link', '/docs', '/pricing']) {
      const html = await (await req('GET', p)).text();
      expect(html, p).not.toMatch(/<script>(?!<\/)/);
      expect(html, p).not.toMatch(/\sstyle="/);
      expect(html, p).not.toMatch(/\son\w+="/);
    }
    expect((await req('GET', '/assets/app.js')).status).toBe(200);
    expect((await req('GET', '/assets/../package.json')).status).toBe(404);
  });
});

describe('webring footer', () => {
  it('server-renders the Profullstack ring footer on the landing and docs pages, with its CSS from a route', async () => {
    for (const p of ['/', '/docs']) {
      const html = await (await req('GET', p)).text();
      expect(html, p).toContain('https://rssamplifier.com/ring/profullstack/next?from=https%3A%2F%2Fsubmitfleet.pwa.pit.world%2F');
      expect(html, p).toContain('/assets/pfs-footer.css');
      expect(html.match(/&copy;|©/g)?.length, p).toBe(1);
      // No ad pressed against the footer.
      expect(html.indexOf('cp-ad'), p).toBeLessThan(html.indexOf('<main'));
    }
    const css = await req('GET', '/assets/pfs-footer.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(await css.text()).toContain('.pfs-footer');
    const ring = await (await req('GET', '/.well-known/openwebring.json')).json();
    expect(ring.rings[0].ring).toContain('/ring/profullstack');
  });
});

describe('accounts', () => {
  it('signs up through the emailed link only, then signs in with the password', async () => {
    jar.clear();
    const r = await req('POST', '/api/auth/signup', { email: 'Ann@Example.com', password: 'correct horse battery', name: 'Ann', first_name: 'Ann', last_name: 'Example' });
    expect(r.status).toBe(200);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe('ann@example.com');
    expect(mails[0]!.subject).toMatch(/Confirm/);
    // No account (and no session) until the link is used.
    expect((await req('GET', '/api/me')).status).toBe(401);
    const link = await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    expect(await link.json()).toMatchObject({ ok: true, created: true });
    const me = await (await req('GET', '/api/me')).json();
    expect(me).toMatchObject({ role: 'owner', user: { email: 'ann@example.com', name: 'Ann' }, has_password: true });
    expect((await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) })).status).toBe(400);

    await req('POST', '/api/auth/logout', {});
    expect((await req('GET', '/api/me')).status).toBe(401);
    expect((await req('POST', '/api/auth/login', { email: 'ann@example.com', password: 'wrong password!!' })).status).toBe(401);
    expect((await req('POST', '/api/auth/login', { email: 'ann@example.com', password: 'correct horse battery' })).status).toBe(200);
    expect((await req('GET', '/app')).status).toBe(200);
  });

  it('asks for the profile on sign-up only, refuses a sign-up without a name, and stores the fields on confirm', async () => {
    jar.clear();
    const signupHtml = await (await req('GET', '/signup')).text();
    for (const f of ['first_name', 'last_name', 'company_domain', 'job_title', 'linkedin_url']) expect(signupHtml).toContain(`name="${f}"`);
    expect(signupHtml.match(/name="email"/g)).toHaveLength(1);
    expect(await (await req('GET', '/login')).text()).not.toContain('name="job_title"');
    expect((await req('GET', '/assets/profile-enhance.js')).headers.get('content-type')).toContain('javascript');

    const bad = await req('POST', '/api/auth/signup', { email: 'ada@acme.com', password: 'correct horse battery' });
    expect(bad.status).toBe(400);
    expect(mails).toHaveLength(0);

    await req('POST', '/api/auth/signup', {
      email: 'Ada@Acme.com',
      password: 'correct horse battery',
      first_name: 'Ada',
      last_name: 'Lovelace',
      company_domain: 'https://www.acme.com/about',
      job_title: 'VP Engineering',
      linkedin_url: 'in/ada-lovelace',
    });
    expect((await req('GET', '/api/v1/me/profile')).status).toBe(401);
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    const me = await (await req('GET', '/api/me')).json();
    expect(me.user.name).toBe('Ada Lovelace');
    const { profile } = await (await req('GET', '/api/v1/me/profile')).json();
    expect(profile).toMatchObject({
      email: 'ada@acme.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
      company_domain: 'acme.com',
      job_title: 'VP Engineering',
      linkedin_url: 'https://www.linkedin.com/in/ada-lovelace',
    });
    const patched = await (await req('PATCH', '/api/v1/me/profile', { job_title: 'CTO' })).json();
    expect(patched.profile.job_title).toBe('CTO');
    expect((await req('PATCH', '/api/v1/me/profile', { job_title: 'CEO' }, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('never reveals whether an address has an account', async () => {
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'new@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    jar.clear();
    const a = await (await req('POST', '/api/auth/signup', { email: 'new@example.com', password: 'another password 1', first_name: 'N', last_name: 'B' })).json();
    const b = await (await req('POST', '/api/auth/signup', { email: 'nobody@example.com', password: 'another password 1', first_name: 'N', last_name: 'B' })).json();
    expect(a).toEqual(b);
    // The existing account got a plain sign-in link; its (absent) password was not set by the sign-up attempt.
    expect(mails[1]!.subject).toMatch(/sign-in link/);
    const l1 = await (await req('POST', '/api/auth/login', { email: 'new@example.com', password: 'another password 1' })).json();
    const l2 = await (await req('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'another password 1' })).json();
    expect(l1).toEqual(l2);
  });

  it('locks password sign-in after ten failures but the emailed link still works', async () => {
    jar.clear();
    await req('POST', '/api/auth/signup', { email: 'lock@example.com', password: 'the real password', first_name: 'L', last_name: 'K' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    jar.clear();
    for (let i = 0; i < 10; i++) await req('POST', '/api/auth/login', { email: 'lock@example.com', password: `nope nope ${i}` });
    const locked = await req('POST', '/api/auth/login', { email: 'lock@example.com', password: 'the real password' });
    expect(locked.status).toBe(429);
    await req('POST', '/api/auth/magic', { email: 'lock@example.com' });
    expect((await req('POST', '/api/auth/link', { token: tokenFrom(mails[1]!) })).status).toBe(200);
  });

  it('refuses cookie-authenticated writes without our Origin (CSRF)', async () => {
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'csrf@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    expect((await req('POST', '/api/v1/products', { url: 'https://a.example', name: 'A' }, { origin: null })).status).toBe(403);
    expect((await req('POST', '/api/v1/products', { url: 'https://a.example', name: 'A' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await req('POST', '/api/v1/products', { url: 'https://a.example', name: 'A' })).status).toBe(201);
    expect((await req('POST', '/api/auth/magic', { email: 'x@example.com' }, { origin: null })).status).toBe(403);
  });

  it('each account gets its own workspace', async () => {
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'one@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    const p = await (await req('POST', '/api/v1/products', { url: 'https://one.example', name: 'One' })).json();
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'two@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[1]!) });
    expect(await (await req('GET', '/api/v1/products')).json()).toEqual([]);
    expect((await req('GET', `/api/v1/products/${p.id}`)).status).toBe(404);
  });
});

describe('OAuth 2.1 for the CLI', () => {
  async function signedIn() {
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'cli@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails.at(-1)!) });
  }
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirect = 'http://127.0.0.1:53111/callback';
  const q = new URLSearchParams({ response_type: 'code', client_id: 'submitfleet-cli', redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz' });

  it('code + PKCE, rotating refresh, and reuse revokes the family', async () => {
    jar.clear();
    const anon = await req('GET', `/oauth/authorize?${q}`);
    expect(anon.status).toBe(302);
    expect(anon.headers.get('location')).toMatch(/^\/login\?next=/);
    await signedIn();
    const consent = await req('GET', `/oauth/authorize?${q}`);
    expect(await consent.text()).toContain('Allow SubmitFleet CLI?');
    const allow = await req('POST', '/oauth/authorize', { client_id: 'submitfleet-cli', redirect_uri: redirect, code_challenge: challenge, state: 'xyz', decision: 'allow' }, { form: true });
    const loc = new URL(allow.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe(redirect);
    expect(loc.searchParams.get('state')).toBe('xyz');
    const code = loc.searchParams.get('code')!;

    const bad = await req('POST', '/oauth/token', { grant_type: 'authorization_code', code, client_id: 'submitfleet-cli', redirect_uri: redirect, code_verifier: 'wrong'.padEnd(43, 'x') }, { form: true, cookie: false, origin: null });
    expect(bad.status).toBe(400);
    // The failed attempt spent the code: a code is single-use even when the verifier was wrong.
    const again = await req('POST', '/oauth/token', { grant_type: 'authorization_code', code, client_id: 'submitfleet-cli', redirect_uri: redirect, code_verifier: verifier }, { form: true, cookie: false, origin: null });
    expect(again.status).toBe(400);

    const allow2 = await req('POST', '/oauth/authorize', { client_id: 'submitfleet-cli', redirect_uri: redirect, code_challenge: challenge, state: 's2', decision: 'allow' }, { form: true });
    const code2 = new URL(allow2.headers.get('location')!).searchParams.get('code')!;
    const t1 = await (await req('POST', '/oauth/token', { grant_type: 'authorization_code', code: code2, client_id: 'submitfleet-cli', redirect_uri: redirect, code_verifier: verifier }, { form: true, cookie: false, origin: null })).json();
    expect(t1.token_type).toBe('Bearer');
    const me = await app.request('/api/me', { headers: { authorization: `Bearer ${t1.access_token}` } });
    expect(await me.json()).toMatchObject({ role: 'owner', user: { email: 'cli@example.com' } });

    const t2 = await (await req('POST', '/oauth/token', { grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: 'submitfleet-cli' }, { form: true, cookie: false, origin: null })).json();
    expect(t2.refresh_token).not.toBe(t1.refresh_token);
    // Replaying the spent refresh token revokes everything issued from this sign-in.
    expect((await req('POST', '/oauth/token', { grant_type: 'refresh_token', refresh_token: t1.refresh_token, client_id: 'submitfleet-cli' }, { form: true, cookie: false, origin: null })).status).toBe(400);
    expect((await app.request('/api/me', { headers: { authorization: `Bearer ${t2.access_token}` } })).status).toBe(401);
    expect((await req('POST', '/oauth/token', { grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: 'submitfleet-cli' }, { form: true, cookie: false, origin: null })).status).toBe(400);
  });

  it('rejects non-loopback redirects and missing PKCE; denial returns access_denied', async () => {
    await signedIn();
    const evil = new URLSearchParams(q);
    evil.set('redirect_uri', 'https://evil.example/cb');
    expect((await req('GET', `/oauth/authorize?${evil}`)).status).toBe(400);
    const nopkce = new URLSearchParams(q);
    nopkce.delete('code_challenge');
    expect((await req('GET', `/oauth/authorize?${nopkce}`)).status).toBe(400);
    const deny = await req('POST', '/oauth/authorize', { client_id: 'submitfleet-cli', redirect_uri: redirect, code_challenge: challenge, state: 'z', decision: 'deny' }, { form: true });
    expect(new URL(deny.headers.get('location')!).searchParams.get('error')).toBe('access_denied');
    const meta = await (await req('GET', '/.well-known/oauth-authorization-server')).json();
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);
  });
});

describe('signing in from ChatGPT and Claude', () => {
  const chatgpt = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const bare = { cookie: false, origin: null } as const;
  const register = (redirect_uris: unknown, extra: object = {}) => req('POST', '/oauth/register', { client_name: 'ChatGPT', redirect_uris, ...extra }, bare);
  const mcp = (token?: string, method = 'tools/list') =>
    app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }) });

  it('walks from a 401 to a working tool list', async () => {
    // A person who opens the address gets the instructions; a program gets the 401 it needs.
    const person = await app.request('/mcp', { headers: { accept: 'text/html,application/xhtml+xml' } });
    expect([person.status, person.headers.get('location')]).toEqual([302, '/docs#chat']);
    expect((await app.request('/mcp', { headers: { accept: 'text/event-stream' } })).status).toBe(401);
    const refused = await mcp();
    expect(refused.status).toBe(401);
    const url = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate') ?? '')![1]!;
    const res = await (await req('GET', new URL(url).pathname, undefined, bare)).json();
    expect(res).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    expect(await (await req('GET', '/.well-known/oauth-protected-resource/mcp', undefined, bare)).json()).toEqual(res);
    const meta = await (await req('GET', '/.well-known/oauth-authorization-server', undefined, bare)).json();
    expect(meta).toMatchObject({ registration_endpoint: `${ORIGIN}/oauth/register`, authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ['none'] });

    const client = await (await register([chatgpt], { client_name: 'ChatGPT<script>' })).json();
    expect(client).toMatchObject({ client_name: 'ChatGPTscript', token_endpoint_auth_method: 'none' });
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'chat@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails.at(-1)!) });
    const q = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: chatgpt, code_challenge: challenge, code_challenge_method: 'S256', state: 'st', resource: res.resource });
    const consent = await req('GET', `/oauth/authorize?${q}`);
    expect(await consent.text()).toContain('at <b>chatgpt.com</b>');
    // The browser blocks the way back after the form unless the policy names it.
    expect(consent.headers.get('content-security-policy')).toMatch(/form-action[^;]*https:\/\/chatgpt\.com/);
    const form = { client_id: client.client_id, redirect_uri: chatgpt, code_challenge: challenge, state: 'st', decision: 'allow' };
    const back = new URL((await req('POST', '/oauth/authorize', form, { form: true })).headers.get('location')!);
    expect(back.origin + back.pathname).toBe(chatgpt);
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    const token = { grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: client.client_id, redirect_uri: chatgpt, code_verifier: verifier, resource: res.resource };
    const t = await (await req('POST', '/oauth/token', token, { form: true, ...bare })).json();
    const list = await (await mcp(t.access_token)).json();
    const tools = list.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    // ChatGPT asks the person before any tool that is not marked read-only.
    for (const name of ['submitfleet_campaign_run', 'submitfleet_product_batch_launch', 'submitfleet_directories_submit']) expect(tools.find((x) => x.name === name)!.annotations.readOnlyHint).toBe(false);
    // A form from another site cannot answer for the person.
    expect((await req('POST', '/oauth/authorize', form, { form: true, origin: 'https://evil.example' })).status).toBe(403);
  });

  it('refuses other redirects, secrets, another server and a redirect that was not registered', async () => {
    for (const uri of ['https://evil.example/cb', 'https://chatgpt.com.evil.example/connector_platform_oauth_redirect', 'https://chatgpt.com/share/x', 'https://chatgpt.com/connector/oauth/../../share', 'javascript:alert(1)', 'http://10.0.0.1/cb', `${chatgpt}#x`]) {
      expect((await register([uri])).status, uri).toBe(400);
    }
    expect((await register([])).status).toBe(400);
    expect((await register([chatgpt], { token_endpoint_auth_method: 'client_secret_post' })).status).toBe(400);
    for (const ok of ['https://chatgpt.com/connector/oauth/abc_123', 'https://claude.ai/api/mcp/auth_callback', 'http://localhost:1234/callback']) expect((await register([ok])).status, ok).toBe(201);
    const { client_id } = await (await register(['http://localhost:1234/callback'])).json();
    const ask = (over: Record<string, string>) => req('GET', `/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id, redirect_uri: 'http://localhost:999/callback', code_challenge: challenge, code_challenge_method: 'S256', ...over })}`);
    jar.clear();
    expect((await ask({})).status).toBe(302);
    expect((await ask({ redirect_uri: chatgpt })).status).toBe(400);
    expect((await ask({ redirect_uri: 'http://localhost:999/other' })).status).toBe(400);
    expect((await ask({ resource: 'https://other.example/mcp' })).status).toBe(400);
    expect((await ask({ client_id: 'constructor' })).status).toBe(400);
  });
});

describe('assisted flow over HTTP', () => {
  it('a signed-in owner adds a product, launches, and marks a submission', async () => {
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'flow@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    const p = await (await req('POST', '/api/v1/products', { url: 'https://flow.example', name: 'Flow', tagline: 'Flow state for teams', description: 'Flow helps teams focus.' })).json();
    expect((await req('POST', `/api/v1/products/${p.id}/approve-facts`, {})).status).toBe(200);
    const plan = await (await req('POST', '/api/v1/campaigns', { product_id: p.id })).json();
    expect(plan.counts.assisted).toBeGreaterThan(50);
    const r = await (await req('POST', `/api/v1/campaigns/${plan.campaign.id}/approval-request`, {})).json();
    expect((await req('POST', `/api/v1/campaigns/${plan.campaign.id}/approve`, { scope_hash: r.scope_hash })).status).toBe(200);
    expect((await req('POST', `/api/v1/campaigns/${plan.campaign.id}/run`, {})).status).toBe(200);
    const queue = await (await req('GET', `/api/v1/campaigns/${plan.campaign.id}/queue`)).json();
    expect(queue.length).toBe(plan.counts.assisted);
    const kit = await (await req('GET', `/api/v1/submissions/${queue[0].id}/kit`)).json();
    expect(kit.fields.find((f: { key: string }) => f.key === 'name').value).toBe('Flow');
    const marked = await (await req('POST', `/api/v1/submissions/${queue[0].id}/mark`, { action: 'submitted', listing_url: 'https://dir.example/flow' })).json();
    expect(marked.state).toBe('submitted');
  });

  it('logo upload checks the image signature and serves it publicly', async () => {
    jar.clear();
    await req('POST', '/api/auth/magic', { email: 'logo@example.com' });
    await req('POST', '/api/auth/link', { token: tokenFrom(mails[0]!) });
    const p = await (await req('POST', '/api/v1/products', { url: 'https://logo.example', name: 'Logo' })).json();
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)]);
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const fake = await app.request(`/api/v1/products/${p.id}/logo`, { method: 'PUT', headers: { cookie, origin: ORIGIN, 'content-type': 'image/png' }, body: Buffer.from('<svg onload=alert(1)>') });
    expect(fake.status).toBe(400);
    const ok = await app.request(`/api/v1/products/${p.id}/logo`, { method: 'PUT', headers: { cookie, origin: ORIGIN, 'content-type': 'image/png' }, body: png });
    expect(ok.status).toBe(200);
    const pub = await app.request(`/p/${p.id}/logo`);
    expect(pub.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await pub.arrayBuffer()).equals(png)).toBe(true);
  });
});

describe('fact extraction', () => {
  it('splits "Name: tagline" titles, prefers the domain name, and skips slogans as names', async () => {
    const { parseFacts } = await import('../src/extract.js');
    const a = parseFacts('<title>typeheard: drop a recording, get the transcript</title>', 'https://typeheard.pwa.pit.world/');
    expect(a).toMatchObject({ name: 'typeheard', tagline: 'drop a recording, get the transcript' });
    const b = parseFacts('<meta property="og:site_name" content="Know before it drops"><title>Know before it drops</title><meta name="description" content="Follow a genre or a name and get told before it drops. Free.">', 'https://genrewatch.com/');
    expect(b.name).toBe('genrewatch');
    expect(b.tagline).toBe('Know before it drops');
    const c = parseFacts('<title>bl0ggers. | Human-in-the-loop AI publishing</title><link rel="icon" href="/i.svg"><link rel="apple-touch-icon" href="/a.png">', 'https://bl0ggers.com/');
    expect(c.name).toBe('bl0ggers');
    expect(c.icon_candidates[0]).toBe('https://bl0ggers.com/a.png');
    expect(c.icon_candidates.at(-1)).toBe('https://bl0ggers.com/i.svg');
  });
});
