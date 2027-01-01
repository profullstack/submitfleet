import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Mailer } from './mail.js';
import { requestOrigin, clientIp, mountWeb, resolveActor, sameOrigin, WEB_ROOT } from './web.js';
import { allow } from './auth.js';
import { PLANS } from './billing.js';
import { PLAN_MAX } from './campaigns.js';
import { SUBMIT_MAX } from './discovery.js';
import { buildMcpServer } from './mcp.js';
import { createCrawlGate, type CrawlGate } from './crawl-gate.js';
import { x402Gateway } from '@profullstack/x402-gateway/hono';
import { BATCH_MAX, LIST_MAX, type SubmitFleet } from './service.js';
import { safeEqual, SubmitFleetError } from './util.js';
import { OUTLOOKS, RUN_STATUSES } from './auto.js';
import { directoryMail } from './mail.js';
import { createProfileStore, mountProfileRoutes } from '@profullstack/profile';
import { getUser } from './auth.js';
import { requireOwner, type Actor } from './workspaces.js';
import { webhooksApi } from '@profullstack/webhooks';

type Env = { Variables: { actor: Actor } };

const STATUS: Record<string, number> = {
  payment_required: 402,
  billing_unavailable: 503,
  not_found: 404,
  owner_required: 403,
  unauthorized: 401,
  invalid_request: 400,
  validation_failed: 400,
  invalid_url_scheme: 400,
  canonical_identity_immutable: 409,
  product_exists: 409,
  product_has_submissions: 409,
  coverage_insufficient: 409,
  approval_invalidated: 409,
  no_pending_approval: 409,
  not_approved: 409,
  invalid_state: 409,
  invalid_transition: 409,
  campaign_not_replannable: 409,
  unsupported_operation: 409,
  secret_key_missing: 503,
  vault_missing: 409,
  vault_exists: 409,
  vault_locked: 423,
  vault_key_invalid: 403,
  origin_not_allowed: 403,
  invalid_credentials: 401,
  locked: 429,
  rate_limited: 429,
  link_invalid: 400,
  weak_password: 400,
  passkey_failed: 400,
  url_not_public: 400,
  url_unresolvable: 400,
  fetch_failed: 502,
  mail_unavailable: 503,
  person_required: 403,
  invites_exhausted: 409,
};

const productBody = z.object({
  url: z.string().url().optional(),
  name: z.string().max(200).nullable().optional(),
  tagline: z.string().max(200).nullable().optional(),
  description: z.string().max(20_000).nullable().optional(),
  categories: z.array(z.string().max(100)).max(50).optional(),
  contact_email: z.string().email().nullable().optional(),
  logo_path: z.string().max(500).nullable().optional(),
  facts: z.record(z.string(), z.unknown()).optional(),
  destination_fields: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

const planBody = z.object({
  product_id: z.string(),
  min_executable_destinations: z.number().int().min(1).optional(),
  spend_limit_cents: z.number().int().min(0).optional(),
  earliest_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  latest_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  release_scope: z.string().max(100).optional(),
  destinations: z.array(z.string()).max(PLAN_MAX).optional(),
  mode: z.enum(['all', 'auto_only']).optional(),
  channels: z.array(z.string().max(50)).max(20).optional(),
  include_unknown_pricing: z.boolean().optional(),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown = {};
  const text = await c.req.text();
  if (text) {
    try {
      raw = JSON.parse(text);
    } catch {
      throw new SubmitFleetError('invalid_request', 'body must be JSON');
    }
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new SubmitFleetError('invalid_request', 'invalid body', r.error.issues);
  return r.data;
}

function bearer(c: Context): string | null {
  const h = c.req.header('authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

export function buildApp(fleet: SubmitFleet, opts: { allowedOrigins?: string[]; mailer?: Mailer; publicOrigin?: string; crawlGate?: CrawlGate | null } = {}): Hono<Env> {
  const app = new Hono<Env>();
  const allowed = new Set(opts.allowedOrigins ?? []);

  app.onError((err, c) => {
    if (err instanceof SubmitFleetError) {
      return c.json({ error: err.code, message: err.message, detail: err.detail ?? null }, (STATUS[err.code] ?? 400) as 400);
    }
    console.error('[submitfleet] unhandled', err);
    return c.json({ error: 'internal_error' }, 500);
  });

  app.use('*', async (c, next) => {
    await next();
    c.header('x-content-type-options', 'nosniff');
    // same-origin, not no-referrer: with no-referrer browsers send "Origin: null" on our own form POSTs.
    c.header('referrer-policy', 'same-origin');
    c.header('x-frame-options', 'DENY');
  });

  // Training crawlers buy a day pass before anything else is done for them.
  const crawlGate = opts.crawlGate !== undefined ? opts.crawlGate : createCrawlGate();
  if (crawlGate) app.use('*', x402Gateway(crawlGate));

  app.get('/healthz', (c) => c.json({ ok: true }));
  // The house updater's status page (npx @profullstack/scraper-daemon status <site>): queue sizes and run times only.
  app.get('/api/v1/daemon', async (c) => c.json(await fleet.discoveryStatus(), 200, { 'cache-control': 'no-store' }));
  // What /status shows, as JSON: counts, directory names and times. No customer, product or workspace.
  app.get('/api/v1/status', async (c) => c.json(await fleet.publicStatus(), 200, { 'cache-control': 'public, max-age=10', 'access-control-allow-origin': '*' }));
  // The catalog as public facts: ?after=<next> pages through it, ?since=<ISO time> is what changed. NicheDB reads it.
  app.get('/api/v1/directories', async (c) =>
    c.json(await fleet.discovery.publicDirectories({ after: c.req.query('after'), since: c.req.query('since'), limit: Number(c.req.query('limit') ?? 200) }), 200, { 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' }),
  );
  // Directories handed in by anyone, one address or thousands: JSON { urls: [...] } or plain text, one per line. No account.
  app.post('/api/v1/submit', async (c) => {
    if (!allow(`submit:${clientIp(c)}`, 60, 10 * 60_000)) throw new SubmitFleetError('rate_limited', 'too many submissions; wait a few minutes, or send up to 5,000 addresses in one');
    if (Number(c.req.header('content-length') ?? 0) > 2_000_000) throw new SubmitFleetError('invalid_request', 'send at most 5,000 addresses at a time');
    const plain = (c.req.header('content-type') ?? '').startsWith('text/plain');
    let from: 'pitbot' | undefined;
    const urls = plain ? (await c.req.text()).split(/\r?\n/).map((l) => l.trim().slice(0, 2000)).filter(Boolean) : await body(c, z.object({ urls: z.array(z.string().max(2000)), via: z.string().max(50).optional() })).then((b) => {
          if (b.via === 'pitbot') from = 'pitbot';
          return b.urls;
        });
    if (!urls.length || urls.length > SUBMIT_MAX) throw new SubmitFleetError('invalid_request', `send between 1 and ${SUBMIT_MAX} addresses`);
    return c.json(await fleet.discovery.submit(urls, from ? { source: from, via: 'pit.world' } : { via: 'submit page' }), 202);
  });
  app.get('/readyz', async (c) => {
    const checks = await fleet.doctor();
    const ready = checks.find((x) => x.check === 'database')?.ok === true;
    return c.json({ ready, checks }, ready ? 200 : 503);
  });
  // The listings of one of our sites, for its footer.
  app.get('/badges/:file{[A-Za-z0-9.-]+\\.json}', async (c) => {
    c.header('access-control-allow-origin', '*');
    c.header('cache-control', 'public, max-age=300, stale-while-revalidate=86400');
    const site = c.req.param('file').replace(/\.json$/, '');
    return c.json({ site, listings: await fleet.siteBadges(site) });
  });
  // CoinPay tells us about payments here; the signature is over the raw body.
  app.post('/hooks/coinpay', async (c) => c.json(await fleet.billing.webhook(await c.req.text(), c.req.header('x-coinpay-signature'))));
  // The house npm-CLI installer (w3bs.org template): brings its own Node when the machine has none.
  const installSh = readFileSync(join(WEB_ROOT, 'install.sh'), 'utf8');
  app.get('/install.sh', (c) => c.body(installSh, 200, { 'content-type': 'text/x-shellscript; charset=utf-8', 'cache-control': 'no-cache' }));
  // Bearer tokens (agents, CLI) or the browser session. A cookie-authenticated write must
  // come from our own pages (CSRF); cross-site browser calls are refused either way.
  const auth = async (c: Context<Env>, next: () => Promise<void>) => {
    const origin = c.req.header('origin');
    if (origin && !allowed.has(origin) && !sameOrigin(c)) return c.json({ error: 'origin_not_allowed' }, 403);
    const r = await resolveActor(fleet, c);
    if (!r) {
      // A chat app starts its sign-in from this header.
      if (new URL(c.req.url).pathname === '/mcp') c.header('www-authenticate', `Bearer resource_metadata="${(opts.publicOrigin ?? requestOrigin(c)).replace(/\/+$/, '')}/.well-known/oauth-protected-resource", scope="submitfleet"`);
      return c.json({ error: 'unauthorized' }, 401);
    }
    if (r.viaCookie && !['GET', 'HEAD'].includes(c.req.method) && !sameOrigin(c)) return c.json({ error: 'origin_not_allowed' }, 403);
    c.set('actor', r.actor);
    await next();
  };
  const originGuard = async (_c: Context<Env>, next: () => Promise<void>) => next();

  mountWeb(app, fleet, { mailer: opts.mailer ?? (async () => {}), publicOrigin: opts.publicOrigin });

  // ── MCP over Streamable HTTP (stateless: one server per request) ──
  // Somebody opened the address in a browser: show how to connect a chat app, not a bare 401.
  app.get('/mcp', async (c, next) => ((c.req.header('accept') ?? '').includes('text/html') ? c.redirect('/docs#chat') : next()));
  app.all('/mcp', originGuard, auth, async (c) => {
    const server = buildMcpServer(fleet, c.get('actor'));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      void server.close();
    }
  });

  // ── The automatic-submission worker (runners/auto): its own key, nothing else opens these ──
  const worker = new Hono<Env>();
  worker.use('*', async (c, next) => {
    const key = fleet.auto.config.runnerKey;
    if (!key || !safeEqual(bearer(c) ?? '', key)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });
  worker.post('/claim', async (c) => {
    const b = await body(c, z.object({ worker: z.string().min(1).max(60), engine: z.number().int().min(1).max(1000).default(1), handoff: z.boolean().default(false), boot: z.boolean().default(false) }));
    const job = await fleet.auto.claim(b.worker, b.engine, b.handoff, b.boot);
    if (!job) return c.json({ job: null });
    const kit = await fleet.submissionKit({ id: 'auto', role: 'agent', workspaceId: job.workspace_id }, job.intent_id);
    return c.json({ job: { ...job, destination: kit.destination, fields: kit.fields } });
  });
  worker.post('/runs/:id/watch', async (c) => {
    const b = await body(c, z.object({ view_url: z.string().url().max(4000).nullable() }));
    await fleet.auto.watch(c.req.param('id'), b.view_url);
    return c.json({ ok: true });
  });
  // The form is as far as the worker can take it: the owner gets the browser, and the worker asks when they are done.
  worker.post('/runs/:id/handoff', async (c) => {
    const b = await body(c, z.object({ link: z.string().url().max(4000), reason: z.string().max(1000).nullish(), expires_at: z.string().max(40) }));
    return c.json(await fleet.auto.handOver(c.req.param('id'), b.link, b.reason ?? null, b.expires_at));
  });
  worker.post('/runs/:id/handoff/state', async (c) => c.json(await fleet.auto.handedOver(c.req.param('id'))));
  worker.post('/runs/:id/release', async (c) => {
    await fleet.auto.release(c.req.param('id'));
    return c.json({ ok: true });
  });
  worker.post('/runs/:id/finish', async (c) => {
    const b = await body(c, z.object({
      status: z.enum(RUN_STATUSES), reason: z.string().max(1000).nullish(), listing_url: z.string().max(2000).nullish(), confirmation: z.string().max(2000).nullish(),
      outlook: z.enum(OUTLOOKS).nullish(), recipe: z.record(z.string(), z.unknown()).nullish(), account: z.object({ email: z.string().email(), username: z.string().max(100).nullish() }).nullish(),
    }));
    return c.json(await fleet.auto.finish(c.req.param('id'), b));
  });
  worker.post('/learn', async (c) => {
    const b = await body(c, z.object({ items: z.array(z.object({ slug: z.string().max(200), outlook: z.enum(OUTLOOKS) })).max(2000) }));
    return c.json({ learned: await fleet.auto.learn(b.items) });
  });
  // Mail a directory sent to a customer's submission address goes on to them: the accounts are theirs.
  worker.post('/mail', async (c) => {
    const b = await body(c, z.object({ to: z.string().max(200), from: z.string().max(300), subject: z.string().max(500), text: z.string().max(20_000) }));
    const owner = await fleet.auto.mailboxOwner(b.to);
    const to = owner?.email || null;
    if (to) await (opts.mailer ?? (async () => {}))(directoryMail(to, b));
    return c.json({ forwarded: Boolean(to) });
  });
  // Bulk leads for discovery: host names from a domain ranking or a search export. Names that do not read like
  // a directory are dropped unless `any` is set (a list someone already vetted).
  worker.post('/discovery/hosts', async (c) => {
    const b = await body(c, z.object({ hosts: z.array(z.string().max(300)).min(1).max(20_000), source: z.enum(['domains', 'seed', 'search']).default('domains'), any: z.boolean().optional(), via: z.string().max(200).optional() }));
    return c.json(await fleet.discovery.importHosts(b.hosts, b.source, { any: b.any, via: b.via }));
  });
  worker.get('/discovery', async (c) => c.json(await fleet.discoveryStatus()));
  app.route('/worker/v1', worker);

  const api = new Hono<Env>();
  api.use('*', originGuard, auth);
  const A = (c: Context<Env>) => c.get('actor');
  const page = (c: Context) => ({ limit: Math.min(Number(c.req.query('limit') ?? 100) || 100, 500), offset: Number(c.req.query('offset') ?? 0) || 0 });

  // GET/PUT/PATCH /api/v1/me/profile: the signed-in person's profile (session or a user's token).
  mountProfileRoutes(api, {
    path: '/me/profile',
    store: createProfileStore(fleet.db),
    getUser: async (_req: Request, c: Context<Env>) => {
      const id = c.get('actor').id;
      const user = id.startsWith('user:') ? await getUser(fleet.db, id.slice(5)) : null;
      return user ? { id: user.id, email: user.email } : null;
    },
  });

  // ── Plan, credit codes and invites (a signed-in person, not a workspace key) ──
  const person = async (c: Context<Env>) => {
    const id = A(c).id;
    const user = id.startsWith('user:') ? await getUser(fleet.db, id.slice(5)) : null;
    if (!user) throw new SubmitFleetError('person_required', 'sign in as a person (browser or submitfleet login); workspace API keys have no plan');
    return user;
  };
  const throttle = (c: Context<Env>, key: string, n: number, minutes: number) => {
    if (!allow(`${key}:${A(c).id}`, n, minutes * 60_000) || !allow(`${key}:ip:${clientIp(c)}`, n * 3, minutes * 60_000)) {
      throw new SubmitFleetError('rate_limited', 'too many attempts; wait a few minutes');
    }
  };
  api.get('/plan', async (c) => c.json({ ...(await fleet.rewards.plan((await person(c)).id)), ...(await fleet.billing.status(A(c).workspaceId)) }));
  api.get('/auto', async (c) => c.json(await fleet.auto.status(A(c).workspaceId)));
  // The whole workspace in a few numbers: what is in line, filed, live, and what is left for a person.
  api.get('/overview', async (c) => c.json(await fleet.auto.overview(A(c).workspaceId)));
  api.put('/auto', async (c) => {
    const b = await body(c, z.object({ enabled: z.boolean(), consent: z.boolean().optional() }));
    return c.json(await fleet.auto.set(A(c), b.enabled, b.consent === true));
  });
  // PUT /api/v1/auto/forward {to}: null = the owner's email, '' = keep it, or an address.
  api.put('/auto/forward', async (c) => {
    const b = await body(c, z.object({ to: z.union([z.string().email().max(200), z.literal(''), z.null()]) }));
    return c.json(await fleet.auto.setForward(A(c), b.to));
  });
  api.post('/billing/checkout', async (c) => {
    const u = await person(c);
    throttle(c, 'checkout', 10, 10);
    const b = await body(c, z.object({ plan: z.enum(PLANS).default('pro') }));
    return c.json(await fleet.billing.checkout(u, opts.publicOrigin ?? requestOrigin(c), b.plan));
  });
  api.post('/credits/redeem', async (c) => {
    const u = await person(c);
    throttle(c, 'redeem', 10, 10);
    const b = await body(c, z.object({ code: z.string().min(1).max(64) }));
    return c.json(await fleet.rewards.redeem(u.id, b.code));
  });
  api.get('/invites', async (c) => c.json(await fleet.rewards.invites((await person(c)).id)));
  api.post('/invites', async (c) => {
    const u = await person(c);
    throttle(c, 'invite-create', 10, 60);
    const b = await body(c, z.object({ note: z.string().max(80).optional() }));
    return c.json(await fleet.rewards.createInvite(u, b.note, clientIp(c)), 201);
  });
  api.post('/invites/accept', async (c) => {
    const u = await person(c);
    throttle(c, 'invite-accept', 10, 10);
    const b = await body(c, z.object({ code: z.string().min(1).max(64) }));
    return c.json(await fleet.rewards.acceptInvite(u.id, b.code, clientIp(c)));
  });

  api.get('/whoami', (c) => c.json({ workspace_id: A(c).workspaceId, role: A(c).role, key_id: A(c).id }));

  api.get('/products', async (c) => c.json(await fleet.productList(A(c), page(c).limit, page(c).offset)));
  api.post('/products', async (c) => {
    const b = await body(c, productBody.extend({ url: z.string().url() }));
    return c.json(await fleet.productCreate(A(c), b as never), 201);
  });
  api.get('/products/:id', async (c) => c.json(await fleet.productGet(A(c), c.req.param('id'))));
  api.patch('/products/:id', async (c) => c.json(await fleet.productUpdate(A(c), c.req.param('id'), (await body(c, productBody)) as never)));
  api.delete('/products/:id', async (c) => {
    await fleet.productDelete(A(c), c.req.param('id'));
    return c.json({ deleted: c.req.param('id'), remote_listings_deleted: false });
  });
  api.get('/products/:id/listings', async (c) => c.json(await fleet.listingList(A(c), c.req.param('id'))));
  api.post('/products/:id/listings', async (c) => {
    const b = await body(c, z.object({ url: z.string().url().max(1000), name: z.string().max(80).optional(), badge_url: z.string().url().max(1000).optional() }));
    return c.json(await fleet.listingAdd(A(c), c.req.param('id'), b), 201);
  });
  api.delete('/products/:id/listings/:listing', async (c) => {
    await fleet.listingRemove(A(c), c.req.param('id'), c.req.param('listing'));
    return c.json({ removed: c.req.param('listing') });
  });
  api.post('/products/:id/approve-facts', async (c) => c.json(await fleet.productApproveFacts(A(c), c.req.param('id'))));
  // Full launch: one step over the whole catalog; call again with `after` = the last answer's `next` until it is null.
  api.post('/products/:id/full-launch', async (c) => {
    const b = await body(c, z.object({ after: z.string().max(100).default('') }));
    return c.json(await fleet.fullLaunch(A(c), c.req.param('id'), b.after));
  });
  // Mass paste: create, approve and launch a campaign for each URL/domain, with no human step.
  api.post('/products/batch', async (c) => {
    const b = await body(
      c,
      z.object({
        urls: z.array(z.string().max(2000)).min(1).max(BATCH_MAX),
        channels: z.array(z.string().max(50)).max(20).optional(),
        include_unknown_pricing: z.boolean().optional(),
      }),
    );
    const results = await fleet.productBatchLaunch(A(c), { urls: b.urls, channels: b.channels, includeUnknownPricing: b.include_unknown_pricing });
    return c.json({ results }, 201);
  });

  // A list of any length up to LIST_MAX, kept on the server and launched in the background.
  api.post('/launch-list', async (c) => {
    const b = await body(c, z.object({ urls: z.array(z.string().max(2000)).min(1).max(LIST_MAX), include_unknown_pricing: z.boolean().optional() }));
    return c.json(await fleet.launchListAdd(A(c), { urls: b.urls, includeUnknownPricing: b.include_unknown_pricing }), 202);
  });
  api.get('/launch-list', async (c) => c.json(await fleet.launchList(A(c))));

  api.get('/catalog', async (c) => {
    const list = (k: string) => (c.req.query(k) ? c.req.query(k)!.split(',').filter(Boolean) : undefined);
    if (c.req.query('product')) return c.json(await fleet.catalogForProduct(A(c), c.req.query('product')!, { channels: list('channel'), pricing: list('pricing'), query: c.req.query('q') }));
    const auto = c.req.query('auto');
    return c.json(await fleet.catalogSearch(c.req.query('q'), page(c).limit, page(c).offset, {
      channels: list('channel'), pricing: list('pricing'), auto: auto === 'works' || auto === 'likely' ? auto : undefined, badge: c.req.query('badge') === '1', discovered: c.req.query('new') === '1',
    }));
  });
  api.get('/catalog/:slug', async (c) => c.json(await fleet.catalogGet(c.req.param('slug'))));
  api.post('/catalog/import', async (c) => {
    const b = await body(c, z.object({ source: z.string(), license: z.string(), records: z.array(z.object({ name: z.string(), url: z.string().url(), kind: z.string().optional(), categories: z.array(z.string()).optional(), labeled_free: z.boolean().optional() })).max(5000) }));
    return c.json(await fleet.catalogImport(A(c), b.records, b.source, b.license));
  });
  api.post('/catalog/:slug/health', async (c) => {
    const b = await body(c, z.object({ health: z.enum(['healthy', 'quarantined', 'broken']), reason: z.string().min(1).max(500) }));
    await fleet.catalogSetHealth(A(c), c.req.param('slug'), b.health, b.reason);
    return c.json(await fleet.catalogGet(c.req.param('slug')));
  });
  api.get('/coverage', async (c) => c.json(await fleet.coverageReport()));

  api.get('/campaigns', async (c) => c.json(await fleet.campaignList(A(c))));
  const plan = (c: Context<Env>, b: z.infer<typeof planBody>, id?: string) =>
    fleet.campaignPlan(A(c), { productId: b.product_id, minExecutableDestinations: b.min_executable_destinations, spendLimitCents: b.spend_limit_cents, earliestDate: b.earliest_date, latestDate: b.latest_date, releaseScope: b.release_scope, destinations: b.destinations, mode: b.mode, channels: b.channels, includeUnknownPricing: b.include_unknown_pricing }, id);
  api.post('/campaigns', async (c) => c.json(await plan(c, await body(c, planBody)), 201));
  api.post('/campaigns/:id/plan', async (c) => c.json(await plan(c, await body(c, planBody), c.req.param('id'))));
  api.get('/campaigns/:id/preview', async (c) => c.json(await fleet.campaignPreview(A(c), c.req.param('id'))));
  api.post('/campaigns/:id/approval-request', async (c) => c.json(await fleet.approvalRequest(A(c), c.req.param('id'))));
  api.post('/campaigns/:id/approve', async (c) => {
    const b = await body(c, z.object({ scope_hash: z.string().length(64) }));
    return c.json(await fleet.approvalGrant(A(c), c.req.param('id'), b.scope_hash));
  });
  api.post('/campaigns/:id/run', async (c) => c.json(await fleet.campaignRun(A(c), c.req.param('id'))));
  api.get('/campaigns/:id/status', async (c) => c.json(await fleet.campaignStatus(A(c), c.req.param('id'))));
  api.post('/campaigns/:id/pause', async (c) => {
    await fleet.campaignPause(A(c), c.req.param('id'));
    return c.json({ paused: c.req.param('id') });
  });
  api.post('/campaigns/:id/cancel', async (c) => c.json({ ...(await fleet.campaignCancel(A(c), c.req.param('id'))), remote_listings_deleted: false }));

  api.get('/pause', async (c) => c.json({ paused: await fleet.pausedState(A(c)) }));
  api.post('/pause', async (c) => {
    await fleet.pauseAll(A(c));
    return c.json({ paused: true });
  });
  api.post('/resume', async (c) => {
    await fleet.resumeAll(A(c));
    return c.json({ paused: false });
  });

  api.get('/accounts', async (c) => c.json(await fleet.accountStatus(A(c))));
  api.post('/accounts/connect/start', async (c) => {
    const b = await body(c, z.object({ destination: z.string(), email: z.string().email() }));
    return c.json(await fleet.accountConnectStart(A(c), b.destination, b.email));
  });
  api.post('/accounts/connect/finish', async (c) => {
    const b = await body(c, z.object({ destination: z.string(), email: z.string().email(), code: z.string().regex(/^\d{4,8}$/), label: z.string().max(100).optional() }));
    return c.json(await fleet.accountConnectFinish(A(c), b.destination, b.email, b.code, b.label));
  });
  api.delete('/accounts/:id', async (c) => {
    await fleet.accountDisconnect(A(c), c.req.param('id'));
    return c.json({ disconnected: c.req.param('id') });
  });

  // Workspace key vault: the passphrase never comes here, only the sealed record (create) or the derived data key (unlock).
  api.get('/vault', async (c) => c.json(await fleet.vaultStatus(A(c))));
  api.post('/vault', async (c) => {
    const b = await body(c, z.object({ seal: z.record(z.string(), z.unknown()) }));
    return c.json(await fleet.vaultCreate(A(c), b.seal), 201);
  });
  api.post('/vault/unlock', async (c) => {
    const b = await body(c, z.object({ data_key: z.string().max(100), ttl: z.union([z.string().max(10), z.number()]).optional() }));
    return c.json(await fleet.vaultUnlock(A(c), b.data_key, b.ttl ?? null));
  });
  api.post('/vault/lock', async (c) => c.json(await fleet.vaultLock(A(c))));

  api.get('/human-queue', async (c) => c.json(await fleet.humanQueue(A(c))));
  api.get('/submissions/:id', async (c) => c.json(await fleet.submissionGet(A(c), c.req.param('id'))));
  api.post('/submissions/:id/badge', async (c) => {
    const b = await body(c, z.object({ html: z.string().min(10).max(5000) }));
    return c.json(await fleet.badgeAdd(A(c), c.req.param('id'), b.html), 201);
  });
  api.post('/submissions/:id/reconcile', async (c) => c.json({ state: await fleet.submissionReconcile(A(c), c.req.param('id')) }));
  // A c0mpute browser with the form filled in, for the owner to finish: ask, look, close.
  api.post('/submissions/:id/browser', async (c) => c.json(await fleet.auto.askBrowser(A(c), c.req.param('id')), 202));
  api.get('/submissions/:id/browser', async (c) => c.json(await fleet.auto.browserState(A(c), c.req.param('id'))));
  api.delete('/submissions/:id/browser', async (c) => c.json(await fleet.auto.closeBrowser(A(c), c.req.param('id'))));
  api.post('/submissions/:id/requeue', async (c) => c.json({ requeued: await fleet.submissionRequeue(A(c), c.req.param('id')) }));
  api.post('/submissions/:id/update', async (c) => c.json(await fleet.submissionUpdate(A(c), c.req.param('id')), 409));
  api.post('/submissions/:id/withdraw', async (c) => c.json(await fleet.submissionWithdraw(A(c), c.req.param('id')), 409));

  api.get('/reports/:campaignId', async (c) => {
    const format = (c.req.query('format') ?? 'json') as 'markdown' | 'json' | 'csv';
    if (!['markdown', 'json', 'csv'].includes(format)) throw new SubmitFleetError('invalid_request', 'format must be markdown, json or csv');
    const out = await fleet.reportExport(A(c), c.req.param('campaignId'), format);
    const type = format === 'markdown' ? 'text/markdown' : format === 'csv' ? 'text/csv' : 'application/json';
    return c.body(out, 200, { 'content-type': `${type}; charset=utf-8` });
  });
  api.post('/effort', async (c) => {
    const b = await body(c, z.object({ campaign_id: z.string().nullable(), activity: z.string().max(200), minutes: z.number().min(0).max(10_000), note: z.string().max(1000).optional() }));
    await fleet.logEffort(A(c), b.campaign_id, b.activity, b.minutes, b.note);
    return c.json({ ok: true });
  });

  api.post('/products/extract', async (c) => {
    const b = await body(c, z.object({ url: z.string().url().max(2000) }));
    return c.json(await fleet.productExtract(b.url));
  });
  api.put('/products/:id/logo', async (c) => {
    const bytes = Buffer.from(await c.req.arrayBuffer());
    return c.json(await fleet.productSetLogo(A(c), c.req.param('id'), bytes, c.req.header('content-type') ?? ''));
  });
  api.post('/products/:id/logo/from-url', async (c) => {
    const b = await body(c, z.object({ url: z.string().url().max(2000).optional(), urls: z.array(z.string().url().max(2000)).max(10).optional() }));
    const urls = b.urls ?? (b.url ? [b.url] : []);
    if (!urls.length) throw new SubmitFleetError('invalid_request', 'url or urls is required');
    return c.json(await fleet.productLogoFromCandidates(A(c), c.req.param('id'), urls));
  });
  api.get('/catalog-stats', async (c) => c.json(await fleet.catalogStats()));
  api.get('/campaigns/:id/queue', async (c) => c.json(await fleet.campaignQueue(A(c), c.req.param('id'))));
  api.get('/submissions/:id/kit', async (c) => c.json(await fleet.submissionKit(A(c), c.req.param('id'))));
  api.post('/submissions/:id/mark', async (c) => {
    const b = await body(c, z.object({ action: z.enum(['submitted', 'live', 'rejected', 'skipped']), listing_url: z.string().max(2000).nullable().optional(), note: z.string().max(2000).nullable().optional() }));
    return c.json(await fleet.submissionMark(A(c), c.req.param('id'), b.action, { listing_url: b.listing_url, note: b.note }));
  });
  api.get('/keys', async (c) => c.json(await fleet.apiKeyList(A(c))));
  api.post('/keys', async (c) => {
    const b = await body(c, z.object({ role: z.enum(['owner', 'agent']), label: z.string().max(80) }));
    return c.json(await fleet.apiKeyCreate(A(c), b.role, b.label), 201);
  });
  api.delete('/keys/:id', async (c) => {
    await fleet.apiKeyRevoke(A(c), c.req.param('id'));
    return c.json({ revoked: c.req.param('id') });
  });

  // ── Customer webhooks: the @profullstack/webhooks API, owned by the caller's workspace.
  // Same key/session auth as every other route; owner keys only (endpoints carry signing secrets).
  const hookOwner = new WeakMap<Request, string>();
  const hooksApi = webhooksApi(fleet.hooks, { basePath: '/api/v1/webhooks', owner: (req) => hookOwner.get(req) });
  const hooksRoute = async (c: Context<Env>) => {
    requireOwner(A(c));
    hookOwner.set(c.req.raw, A(c).workspaceId);
    return (await hooksApi(c.req.raw)) ?? c.json({ error: 'not_found' }, 404);
  };
  api.all('/webhooks', hooksRoute);
  api.all('/webhooks/*', hooksRoute);

  app.route('/api/v1', api);
  return app;
}
