/**
 * Finding more places to submit to, all the time.
 *
 * A queue of hosts (`discovery_hosts`) fed from six directions, and one reader that works it:
 *
 * - Lists: pages that list many directories (bundled in catalog/discovery-seeds.json). Every site
 *   they link to is a candidate.
 * - Badges: a product listed in a directory often wears that directory's "Featured on" badge, and the
 *   badges of every other directory it is in. So each directory's listed products are read once, and
 *   the badges on their pages name new directories, the kind that list for free against a badge.
 * - Revisits: every known directory is read again, daily while it lists products not seen before, so the queue
 *   never runs dry.
 * - Links: directories link to each other; a linked host whose name says "directory" gets a look.
 * - Our own crawlers: pit.world's pitbot reads the web at large and hands over what looks like a directory
 *   (POST /api/v1/submit, via pitbot); NicheDB's products and companies are walked page by page.
 * - Domains and search: bulk host lists (imported through the worker API) and web search results.
 *
 * The reader fetches a candidate's home page and its submit page (discover-probe.ts) and, when it
 * reads as a directory, adds it to the catalog with a guess at whether the form can be filed
 * automatically (`auto_hint`). The guess orders the automatic runner's queue; only the runner's own
 * try decides that a directory works.
 *
 * Imports here write descriptive fields and the guess. Nothing can enable unattended adapter
 * execution, and a reviewed record is never overwritten.
 */
import { analyzeHome, DIRECTORY_HOST, DIRECTORY_NAME, hostOf, ignoredHost, isBadgeLink, pageLinks, siteCategories, siteName, textUrls, bareHosts, type Link } from './discover-analyze.js';
import { failure, probeSite, type PageFetcher, type ProbeResult } from './discover-probe.js';
import { all, one, run, runAll, type Db, type WriteStmt } from './db.js';
import { newId, nowIso } from './util.js';

export type HostRole = 'candidate' | 'product' | 'catalog';
export type HostState = 'new' | 'directory' | 'not_directory' | 'harvested' | 'blocked' | 'dead' | 'robots' | 'alias';

/** How soon each kind of lead is read: a badge names a directory outright, a bare domain name is a long shot. */
export const PRIORITY = { catalog: 90, badge: 80, seed: 70, submitted: 65, search: 60, pitbot: 50, link: 40, product: 20, nichedb: 15, domains: 10 } as const;
export type Source = keyof typeof PRIORITY;

/** Listed products read per directory, for the badges on their pages. */
const PRODUCTS_PER_DIRECTORY = 12;
/** Listing pages opened when a known directory is read again, picked from its newest ones. */
const LISTINGS_PER_VISIT = 4;
/** Days until a directory is read again: soon when it had products we had not seen, later when it had none. */
const AGAIN = { fresh: 1, quiet: 4, failed: 14 } as const;
const DAY = 86_400_000;

export interface Lead {
  host: string;
  url?: string | null;
  role?: HostRole;
  source: Source;
  via?: string | null;
  score?: number;
}

/** What became of one address somebody handed in. */
export interface SubmitResult {
  url: string;
  status: 'queued' | 'waiting' | 'listed' | 'read' | 'rejected';
  reason?: string;
}

export interface NichedbItem {
  id: number;
  collection: string;
  data?: { website?: unknown; homepage?: unknown; row?: { url?: unknown } | null } | null;
}

/** The most addresses one submission takes. */
export const SUBMIT_MAX = 5000;

const READ_AS: Partial<Record<HostState, string>> = {
  not_directory: 'read before: no listing form found',
  blocked: 'read before: the site turns crawlers away',
  robots: 'its robots.txt keeps us out',
  dead: 'read before: the site did not answer',
  alias: 'read before: it moved to another address',
};

export interface SeedFile {
  /** `bare`: the page names sites as plain text (example.com), not as links. */
  lists: Array<{ url: string; bare?: boolean; note?: string }>;
  queries: string[];
}

export class Discovery {
  constructor(
    private db: Db,
    private now: () => number = Date.now,
  ) {}

  // ── The queue ──

  /** Adds hosts not seen before. A host already known keeps its row; a better lead only raises its place in line. */
  async add(leads: Lead[]): Promise<number> {
    const ts = nowIso(this.now);
    const seen = new Set<string>();
    const stmts: WriteStmt[] = [];
    for (const l of leads) {
      const host = hostOf(l.host);
      if (seen.has(host) || ignoredHost(host)) continue;
      seen.add(host);
      const score = l.score ?? PRIORITY[l.source];
      stmts.push({
        sql: `INSERT INTO discovery_hosts (host, role, url, source, via, score, state, found_at) VALUES (?, ?, ?, ?, ?, ?, 'new', ?)
          ON CONFLICT (host) DO UPDATE SET score = MAX(score, excluded.score),
            role = CASE WHEN role = 'product' AND excluded.role = 'candidate' AND state IN ('new', 'harvested') THEN 'candidate' ELSE role END,
            state = CASE WHEN role = 'product' AND excluded.role = 'candidate' AND state = 'harvested' THEN 'new' ELSE state END,
            source = CASE WHEN excluded.score > score THEN excluded.source ELSE source END`,
        args: [host, l.role ?? 'candidate', l.url ?? null, l.source, l.via ?? null, score, ts],
      });
    }
    let added = 0;
    for (let i = 0; i < stmts.length; i += 400) {
      const before = Number((await one<{ n: number }>(this.db, 'SELECT COUNT(*) AS n FROM discovery_hosts'))?.n ?? 0);
      await runAll(this.db, stmts.slice(i, i + 400));
      added += Number((await one<{ n: number }>(this.db, 'SELECT COUNT(*) AS n FROM discovery_hosts'))?.n ?? 0) - before;
    }
    return added;
  }

  /** Every catalog destination gets a row, so it is never found "again" and its listed products are read for badges. */
  async syncCatalog(): Promise<number> {
    const ts = nowIso(this.now);
    return run(
      this.db,
      `INSERT INTO discovery_hosts (host, role, url, source, score, state, destination_id, found_at)
        SELECT d.canonical_domain, 'catalog', COALESCE(d.website_url, 'https://' || d.canonical_domain || '/'), 'catalog', ${PRIORITY.catalog}, 'new', d.id, ?
        FROM destinations d WHERE d.archived = 0 AND d.kind IN ('directory', 'launch') AND d.listing_group = d.canonical_domain
          AND (d.source IS NULL OR d.source NOT LIKE 'discovery:%')
        ON CONFLICT (host) DO NOTHING`,
      ts,
    );
  }

  /** Hosts to read now, best lead first. They are marked so two readers never take the same one. */
  async claim(limit: number): Promise<Array<{ host: string; role: HostRole; url: string | null; source: string; via: string | null; destination_id: string | null }>> {
    const ts = nowIso(this.now);
    const rows = await all<{ host: string; role: HostRole; url: string | null; source: string; via: string | null; destination_id: string | null }>(
      this.db,
      `SELECT host, role, url, source, via, destination_id FROM discovery_hosts
        WHERE state = 'new' AND (next_at IS NULL OR next_at <= ?) ORDER BY score DESC, found_at LIMIT ?`,
      ts, limit,
    );
    if (rows.length) {
      // A reader that dies mid-way leaves these for the next pass, a quarter of an hour later.
      const later = new Date(this.now() + 15 * 60_000).toISOString();
      await runAll(this.db, rows.map((r) => ({ sql: 'UPDATE discovery_hosts SET next_at = ?, attempts = attempts + 1 WHERE host = ?', args: [later, r.host] })));
    }
    return rows;
  }

  private async settle(host: string, state: HostState, extra: { verdict?: unknown; destination_id?: string | null; via?: string | null; again_in_days?: number } = {}) {
    await run(
      this.db,
      'UPDATE discovery_hosts SET state = ?, verdict_json = ?, destination_id = COALESCE(?, destination_id), via = COALESCE(?, via), checked_at = ?, next_at = ? WHERE host = ?',
      state, extra.verdict ? JSON.stringify(extra.verdict).slice(0, 2000) : null, extra.destination_id ?? null, extra.via ?? null, nowIso(this.now),
      extra.again_in_days ? new Date(this.now() + extra.again_in_days * DAY).toISOString() : null, host,
    );
  }

  // ── Reading one host ──

  /** Reads one claimed host and files what was learned. Never throws: a failed read is a result. */
  async read(f: PageFetcher, row: { host: string; role: HostRole; url: string | null; destination_id: string | null }, signal?: AbortSignal): Promise<{ host: string; state: HostState; leads: number; promoted: boolean }> {
    // A candidate's address is the page somebody named, usually its submit form: the home page is read first all the same.
    const start = row.url && row.role !== 'candidate' ? row.url : `https://${row.host}/`;
    if (row.role === 'product') {
      // A listed product: its page is read once, for the badges of the directories it is in.
      try {
        const page = await f.text(start, { signal });
        const leads = await this.add(this.harvest(pageLinks(page.text, page.url), hostOf(new URL(page.url).hostname), false));
        await this.settle(row.host, 'harvested');
        return { host: row.host, state: 'harvested', leads, promoted: false };
      } catch (e) {
        const state = failure(e).outcome as HostState;
        await this.settle(row.host, state, { verdict: { error: failure(e).error } });
        return { host: row.host, state, leads: 0, promoted: false };
      }
    }

    const known = row.destination_id ? await one<{ submission_url: string | null }>(this.db, 'SELECT submission_url FROM destinations WHERE id = ?', row.destination_id) : row.role === 'candidate' ? { submission_url: row.url } : null;
    let p: ProbeResult;
    try {
      p = await probeSite(f, start, { knownSubmitUrl: known?.submission_url, signal });
    } catch (e) {
      p = { ...failure(e), host: row.host, final_url: null, home: null, submit: null, verdict: null };
    }
    const brief = { score: p.home?.score ?? null, reasons: p.home?.reasons ?? [], hint: p.verdict?.hint ?? null, why: p.verdict?.why ?? null, fee: p.verdict?.fee ?? null, badge: p.verdict?.badge ?? null, submit: p.verdict?.submission_url ?? null, error: p.error };

    // The site lives on another host: that host is the candidate, this one an alias of it.
    if (p.host !== row.host && row.role === 'candidate' && p.final_url) {
      await this.settle(row.host, 'alias', { via: p.host });
      const taken = await one(this.db, "SELECT 1 AS x FROM discovery_hosts WHERE host = ? AND state <> 'new'", p.host);
      if (taken || ignoredHost(p.host)) return { host: row.host, state: 'alias', leads: 0, promoted: false };
      await this.add([{ host: p.host, source: 'link', via: row.host, score: PRIORITY.link }]);
      await run(this.db, "UPDATE discovery_hosts SET next_at = ?, attempts = attempts + 1 WHERE host = ? AND state = 'new'", new Date(this.now() + 15 * 60_000).toISOString(), p.host);
      row = { ...row, host: p.host };
    }

    let leads = 0;
    const isDirectory = p.outcome === 'directory' || row.role === 'catalog';
    if (p.home) leads = await this.add(this.harvest(p.home.outbound, row.host, isDirectory));

    if (row.role === 'catalog') {
      // A destination we already list: only the guess is ours to write, and only where no run has spoken.
      if (p.verdict && p.home && (p.outcome === 'directory' || p.outcome === 'not_directory')) {
        await run(this.db, 'UPDATE destinations SET auto_hint = ?, auto_hint_why = ?, badge_program = COALESCE(?, badge_program) WHERE id = ?',
          p.outcome === 'directory' ? p.verdict.hint : 'unlikely', p.outcome === 'directory' ? p.verdict.why : 'no_form', p.verdict.badge, row.destination_id);
      }
      await this.settle(row.host, 'directory', { verdict: brief, again_in_days: AGAIN.fresh });
      return { host: row.host, state: 'directory', leads, promoted: false };
    }

    if (p.outcome !== 'directory' || !p.verdict || !p.home) {
      await this.settle(row.host, p.outcome === 'directory' ? 'not_directory' : (p.outcome as HostState), { verdict: brief });
      return { host: row.host, state: p.outcome as HostState, leads, promoted: false };
    }
    const id = await this.promote(row.host, p);
    await this.settle(row.host, 'directory', { verdict: brief, destination_id: id, again_in_days: AGAIN.fresh });
    return { host: row.host, state: 'directory', leads, promoted: Boolean(id) };
  }

  /**
   * What keeps the crawl going for good. Directories list new products every day, and a product's page wears the
   * badges of the other directories it is in. So every known directory is read again and again: its home page and
   * a few of its newest listing pages, for products not seen before.
   */
  async claimRevisits(limit: number): Promise<Array<{ host: string; url: string | null }>> {
    const rows = await all<{ host: string; url: string | null }>(
      this.db,
      `SELECT h.host, d.website_url AS url FROM discovery_hosts h LEFT JOIN destinations d ON d.id = h.destination_id
        WHERE h.state = 'directory' AND h.next_at <= ? ORDER BY h.next_at LIMIT ?`,
      nowIso(this.now), limit,
    );
    const later = new Date(this.now() + 60 * 60_000).toISOString();
    if (rows.length) await runAll(this.db, rows.map((r) => ({ sql: 'UPDATE discovery_hosts SET next_at = ? WHERE host = ?', args: [later, r.host] })));
    return rows;
  }

  /** Reads one known directory again. Never throws; its first verdict and its catalog record stay as they are. */
  async revisit(f: PageFetcher, row: { host: string; url: string | null }, signal?: AbortSignal): Promise<{ host: string; ok: boolean; pages: number; leads: number }> {
    let pages = 0;
    let leads = 0;
    let again: number = AGAIN.failed;
    try {
      const page = await f.text(row.url ?? `https://${row.host}/`, { signal });
      pages++;
      const home = analyzeHome(page.text, page.url);
      if (!home.wall) {
        const here = hostOf(new URL(page.url).hostname);
        const outbound = [...home.outbound];
        for (const url of home.listings.slice(0, 40).sort(() => Math.random() - 0.5).slice(0, LISTINGS_PER_VISIT)) {
          try {
            const p = await f.text(url, { signal });
            pages++;
            outbound.push(...pageLinks(p.text, p.url).filter((l) => l.host !== here && !l.host.endsWith(`.${here}`)));
          } catch {
            // One listing that does not open says nothing about the next.
          }
        }
        leads = await this.add(this.harvest(await this.unseen(outbound), here, true));
        again = leads ? AGAIN.fresh : AGAIN.quiet;
      }
    } catch {
      // Down or shut to crawlers today: tried again in two weeks.
    }
    await run(this.db, 'UPDATE discovery_hosts SET revisited_at = ?, next_at = ? WHERE host = ?', nowIso(this.now), new Date(this.now() + again * DAY).toISOString(), row.host);
    return { host: row.host, ok: again !== AGAIN.failed, pages, leads };
  }

  /** The links whose hosts are not in the queue yet, so a sample is never spent on sites read before. */
  private async unseen(links: Link[]): Promise<Link[]> {
    const hosts = [...new Set(links.map((l) => l.host))];
    const known = new Set<string>();
    for (let i = 0; i < hosts.length; i += 400) {
      const part = hosts.slice(i, i + 400);
      for (const r of await all<{ host: string }>(this.db, `SELECT host FROM discovery_hosts WHERE host IN (${part.map(() => '?').join(', ')})`, ...part)) known.add(r.host);
    }
    return links.filter((l) => !known.has(l.host));
  }

  /** New hosts worth a look, from one page's links to other sites. */
  harvest(outbound: Link[], from: string, fromDirectory: boolean): Lead[] {
    const leads: Lead[] = [];
    const products: Link[] = [];
    const seen = new Set<string>([from]);
    for (const l of outbound) {
      if (seen.has(l.host) || ignoredHost(l.host)) continue;
      seen.add(l.host);
      if (isBadgeLink(l)) leads.push({ host: l.host, source: 'badge', via: from });
      // Only a directory's links are followed by name: from any other page that would be a walk across the whole web.
      else if (!fromDirectory) continue;
      else if (DIRECTORY_HOST.test(l.host.replace(/\.[a-z.]+$/, ''))) leads.push({ host: l.host, source: 'link', via: from });
      else products.push(l);
    }
    // A sample of what the directory lists: each is read once for badges, never as a directory itself.
    for (const l of products.sort(() => Math.random() - 0.5).slice(0, PRODUCTS_PER_DIRECTORY)) {
      leads.push({ host: l.host, url: new URL('/', l.url).toString(), role: 'product', source: 'product', via: from });
    }
    return leads;
  }

  /** Adds a directory the reader found to the catalog. Returns its id, or null when the catalog already has it. */
  async promote(host: string, p: ProbeResult): Promise<string | null> {
    const v = p.verdict!;
    const home = p.home!;
    const slug = host.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const exists = await one<{ id: string }>(this.db, 'SELECT id FROM destinations WHERE slug = ? OR canonical_domain = ? OR listing_group = ? LIMIT 1', slug, host, host);
    if (exists) return exists.id;
    const ts = nowIso(this.now);
    const id = newId('dst');
    const launch = /\blaunch/i.test(`${home.title} ${host}`);
    const cols: Record<string, unknown> = {
      id, slug,
      name: siteName(home, host),
      canonical_domain: host,
      listing_group: host,
      kind: launch ? 'launch' : 'directory',
      channel: launch ? 'product-launch-site' : 'directory',
      categories_json: JSON.stringify(siteCategories(home, host)),
      description: home.description || home.title || null,
      website_url: `https://${host}/`,
      submission_url: v.submission_url,
      logo_url: `https://www.google.com/s2/favicons?domain=${host}&sz=64`,
      fee_status: v.fee,
      fee_conditions: v.fee_note,
      fee_checked_at: ts,
      badge_program: v.badge,
      auto_hint: v.hint,
      auto_hint_why: v.why,
      discovered_at: ts,
      source: `discovery:${(await one<{ source: string }>(this.db, 'SELECT source FROM discovery_hosts WHERE host = ?', host))?.source ?? 'link'}`,
      source_license: 'facts-only',
      created_at: ts,
      updated_at: ts,
    };
    const names = Object.keys(cols);
    await run(this.db, `INSERT INTO destinations (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`, ...Object.values(cols));
    return id;
  }

  // ── Sources ──

  /** One list page: every site it links to becomes a candidate. */
  async readList(f: PageFetcher, url: string, opts: { bare?: boolean; signal?: AbortSignal } = {}): Promise<number> {
    const page = await f.text(url, { accept: 'text/html,text/plain,text/markdown,text/csv,application/json;q=0.9,*/*;q=0.5', signal: opts.signal });
    const from = hostOf(new URL(page.url).hostname);
    const urls = new Set<string>([...pageLinks(page.text, page.url).map((l) => l.url), ...textUrls(page.text), ...(opts.bare ? bareHosts(page.text).map((h) => `https://${h}/`) : [])]);
    const leads: Lead[] = [];
    for (const u of urls) {
      try {
        const host = hostOf(new URL(u).hostname);
        if (host !== from) leads.push({ host, source: 'seed', via: from });
      } catch {
        // not an address
      }
    }
    return this.add(leads);
  }

  /** Hosts from a bulk list (domain rankings, a search export). Names that do not read like a directory are left out. */
  async importHosts(hosts: string[], source: Source, opts: { any?: boolean; via?: string } = {}): Promise<{ added: number; skipped: number }> {
    const leads: Lead[] = [];
    for (const raw of hosts) {
      const host = hostOf(String(raw).trim().replace(/^https?:\/\//, '').replace(/[/?#].*$/, ''));
      if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) continue;
      if (!opts.any && !DIRECTORY_NAME.test(host.replace(/\.[a-z.]+$/, ''))) continue;
      leads.push({ host, source, via: opts.via ?? null });
    }
    const added = await this.add(leads);
    return { added, skipped: hosts.length - added };
  }

  /**
   * Addresses somebody handed in: sites, or their submit pages. Each gets an answer. Nothing is listed on
   * anyone's word: the reader looks at every site first. A deep link is kept as the form to try, and earns a
   * site we once read without finding its form one more look.
   */
  async submit(urls: string[], opts: { source?: Source; via?: string } = {}): Promise<{ accepted: number; queued: number; listed: number; waiting: number; read: number; rejected: number; results: SubmitResult[] }> {
    const source = opts.source ?? 'submitted';
    const results: SubmitResult[] = [];
    const wanted = new Map<string, { raw: string; url: string | null }>();
    for (const line of urls) {
      const raw = String(line).trim();
      if (!raw) continue;
      let u: URL;
      try {
        u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[\w.-]+:\d/.test(raw) ? raw : `https://${raw}`);
      } catch {
        results.push({ url: raw, status: 'rejected', reason: 'not a web address' });
        continue;
      }
      const host = hostOf(u.hostname);
      if (!/^https?:$/.test(u.protocol) || !/^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(host)) results.push({ url: raw, status: 'rejected', reason: 'not a web address' });
      else if (ignoredHost(host)) results.push({ url: raw, status: 'rejected', reason: 'a platform or a site we never list' });
      else {
        const deep = u.pathname !== '/' || u.search ? u.toString().slice(0, 1000) : null;
        const had = wanted.get(host);
        if (!had) wanted.set(host, { raw, url: deep });
        else {
          had.url ??= deep;
          results.push({ url: raw, status: 'rejected', reason: 'the same site is on this list already' });
        }
      }
    }
    const hosts = [...wanted.keys()];
    const listed = new Set<string>();
    const known = new Map<string, { state: HostState; url: string | null; role: HostRole }>();
    for (let i = 0; i < hosts.length; i += 400) {
      const part = hosts.slice(i, i + 400);
      const marks = part.map(() => '?').join(', ');
      for (const r of await all<{ d: string }>(this.db, `SELECT canonical_domain AS d FROM destinations WHERE archived = 0 AND canonical_domain IN (${marks})`, ...part)) listed.add(r.d);
      for (const r of await all<{ host: string; state: HostState; url: string | null; role: HostRole }>(this.db, `SELECT host, state, url, role FROM discovery_hosts WHERE host IN (${marks})`, ...part)) known.set(r.host, r);
    }
    const leads: Lead[] = [];
    const stmts: WriteStmt[] = [];
    for (const [host, w] of wanted) {
      const k = known.get(host);
      if (listed.has(host)) results.push({ url: w.raw, status: 'listed' });
      else if (!k || (k.role === 'product' && ['new', 'harvested'].includes(k.state))) {
        leads.push({ host, url: w.url, source, via: opts.via ?? null });
        results.push({ url: w.raw, status: 'queued' });
      } else if (k.state === 'new') {
        leads.push({ host, url: w.url, source, via: opts.via ?? null });
        results.push({ url: w.raw, status: 'waiting' });
      } else if (w.url && !k.url && ['not_directory', 'dead'].includes(k.state)) {
        leads.push({ host, url: w.url, source, via: opts.via ?? null });
        stmts.push({ sql: "UPDATE discovery_hosts SET state = 'new', role = 'candidate', next_at = NULL WHERE host = ?", args: [host] });
        results.push({ url: w.raw, status: 'queued' });
      } else results.push({ url: w.raw, status: 'read', reason: READ_AS[k.state] ?? 'read before' });
    }
    await this.add(leads);
    for (const l of leads) {
      if (l.url) stmts.push({ sql: "UPDATE discovery_hosts SET url = ? WHERE host = ? AND role = 'candidate' AND state = 'new'", args: [l.url, l.host] });
    }
    for (let i = 0; i < stmts.length; i += 400) await runAll(this.db, stmts.slice(i, i + 400));
    const n = (s: SubmitResult['status']) => results.filter((r) => r.status === s).length;
    return { accepted: results.length - n('rejected'), queued: n('queued'), listed: n('listed'), waiting: n('waiting'), read: n('read'), rejected: n('rejected'), results };
  }

  /** One page of NicheDB rows: products lead to the badges on their pages; companies only when their name says directory. */
  async nichedbLeads(rows: NichedbItem[]): Promise<number> {
    const leads: Lead[] = [];
    for (const r of rows) {
      const url = r.data?.website ?? r.data?.homepage ?? r.data?.row?.url;
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
      try {
        const u = new URL(url);
        const host = hostOf(u.hostname);
        const named = DIRECTORY_NAME.test(host.replace(/\.[a-z.]+$/, ''));
        if (named) leads.push({ host, source: 'nichedb', score: PRIORITY.link, via: `nichedb ${r.collection}` });
        else if (r.collection !== 'directory') leads.push({ host, url: new URL('/', u).toString(), role: 'product', source: 'nichedb', via: `nichedb ${r.collection}` });
      } catch {
        // not an address
      }
    }
    return this.add(leads);
  }

  /** The catalog as public facts, for NicheDB and anyone else: a page by id, or what changed since a time. */
  async publicDirectories(opts: { after?: string; since?: string; limit?: number }) {
    const limit = Math.max(1, Math.min(500, Math.floor(opts.limit ?? 200) || 200));
    const rows = await all<Record<string, string | number | null>>(
      this.db,
      `SELECT d.id, d.slug, d.name, d.canonical_domain, d.website_url, d.submission_url, d.description, d.kind, d.categories_json, d.fee_status, d.fee_conditions,
          d.badge_program, d.auto_hint, d.auto_hint_why, d.discovered_at, d.updated_at, d.created_at, m.outlook, h.checked_at, h.revisited_at
        FROM destinations d LEFT JOIN directory_memory m ON m.destination_id = d.id LEFT JOIN discovery_hosts h ON h.host = d.canonical_domain
        WHERE d.archived = 0 AND d.disabled = 0 AND d.kind IN ('directory', 'launch') AND d.id > ? AND d.updated_at >= ? ORDER BY d.id LIMIT ?`,
      opts.after ?? '', opts.since ?? '', limit,
    );
    const free = (s: unknown) => (s === 'source_labeled_free' || s === 'verified_free' ? 'free' : s === 'paid' ? 'paid' : 'unknown');
    return {
      directories: rows.map((r) => ({
        id: r.id, slug: r.slug, name: r.name, domain: r.canonical_domain, url: r.website_url ?? `https://${r.canonical_domain}/`, submit_url: r.submission_url,
        kind: r.kind === 'launch' ? 'launch-site' : 'directory', description: r.description, categories: JSON.parse(String(r.categories_json ?? '[]')) as string[],
        price: free(r.fee_status), price_note: r.fee_conditions, badge: r.badge_program ?? 'none',
        // `confirmed`: a form filed here by a program was accepted. Otherwise the reader's guess from the page.
        automatic: r.outlook === 'works' ? 'confirmed' : (r.auto_hint ?? 'unknown'), form: r.outlook && r.outlook !== 'works' && r.outlook !== 'unclear' ? r.outlook : r.auto_hint_why,
        first_seen_at: r.discovered_at ?? r.created_at, checked_at: r.revisited_at ?? r.checked_at, updated_at: r.updated_at,
      })),
      next: rows.length === limit ? String(rows[rows.length - 1]!.id) : null,
    };
  }

  // ── Numbers ──

  async stats() {
    const rows = await all<{ state: string; role: string; n: number }>(this.db, 'SELECT state, role, COUNT(*) AS n FROM discovery_hosts GROUP BY 1, 2');
    const by = (pred: (r: { state: string; role: string }) => boolean) => rows.filter(pred).reduce((s, r) => s + Number(r.n), 0);
    const found = await all<{ auto_hint: string | null; n: number }>(this.db, "SELECT auto_hint, COUNT(*) AS n FROM destinations WHERE source LIKE 'discovery:%' AND archived = 0 GROUP BY 1");
    const day = new Date(this.now() - DAY).toISOString();
    const again = (await one<{ known: number; due: number; day: number }>(
      this.db, "SELECT COUNT(*) AS known, SUM(next_at <= ?) AS due, SUM(revisited_at > ?) AS day FROM discovery_hosts WHERE state = 'directory'", nowIso(this.now), day,
    ))!;
    return {
      directories: Number(again.known),
      revisits_due: Number(again.due ?? 0),
      revisited_last_day: Number(again.day ?? 0),
      hosts: by(() => true),
      waiting: by((r) => r.state === 'new'),
      waiting_candidates: by((r) => r.state === 'new' && r.role === 'candidate'),
      read: by((r) => r.state !== 'new'),
      not_directories: by((r) => r.state === 'not_directory'),
      unreachable: by((r) => ['dead', 'blocked', 'robots'].includes(r.state)),
      added_to_catalog: found.reduce((s, r) => s + Number(r.n), 0),
      added_likely: Number(found.find((r) => r.auto_hint === 'likely')?.n ?? 0),
      read_last_day: Number((await one<{ n: number }>(this.db, 'SELECT COUNT(*) AS n FROM discovery_hosts WHERE checked_at > ?', day))?.n ?? 0),
      added_last_day: Number((await one<{ n: number }>(this.db, "SELECT COUNT(*) AS n FROM destinations WHERE source LIKE 'discovery:%' AND discovered_at > ?", day))?.n ?? 0),
    };
  }
}
