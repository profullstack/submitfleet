/**
 * The discovery daemon: the house updater (@profullstack/scraper-daemon) running as a role of the
 * server process. It reads the web politely (robots.txt, one request per host at a time, public
 * addresses only) and writes what it finds through the same database handle as the server, so
 * there is never a second writer on the SQLite file.
 *
 * Jobs:
 *   catalog   every 6 h   every catalog destination gets a queue row (its listed products carry badges)
 *   lists     every 12 h  the bundled list pages: each site they link to becomes a candidate
 *   read      every 20 s  a batch of queued hosts: home page, submit page, verdict, new leads
 *   revisit   every 1 m   known directories again: their newest listings lead to products, and those to new directories
 *   nichedb   every 5 m   the newest products and companies on nichedb.dev, then a few older pages
 *   top-up    every 15 m  our own workspaces: new directories go in line for the automatic runner
 *
 * On with SUBMITFLEET_DISCOVERY=on. With REDIS_URL the schedule runs on BullMQ (the site's own
 * Redis); without it the package's in-process engine is used.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDaemon, type Daemon } from '@profullstack/scraper-daemon';
import type { NichedbItem, SeedFile } from './discovery.js';
import type { SubmitFleet } from './service.js';

export const DISCOVERY_UA = 'SubmitFleet/0.6 (+https://submitfleet.pwa.pit.world/docs#discovery; reads a home page and a submit page)';

export interface DiscoveryDaemonOptions {
  redis?: string;
  /** Hosts read per pass and how many at once. */
  batch?: number;
  concurrency?: number;
  /** List pages read per pass. */
  lists?: number;
  /** Known directories read again per minute. */
  revisits?: number;
  /** Where NicheDB is; empty turns the job off. */
  nichedb?: string;
  topUp?: boolean;
  log?: (...args: unknown[]) => void;
}

export function discoveryFromEnv(env: NodeJS.ProcessEnv = process.env): DiscoveryDaemonOptions | null {
  if (env.SUBMITFLEET_DISCOVERY !== 'on') return null;
  const n = (v: string | undefined, d: number, max: number) => Math.max(1, Math.min(max, Math.floor(Number(v ?? d)) || d));
  return {
    redis: env.REDIS_URL || undefined,
    batch: n(env.SUBMITFLEET_DISCOVERY_BATCH, 24, 200),
    concurrency: n(env.SUBMITFLEET_DISCOVERY_CONCURRENCY, 6, 32),
    lists: n(env.SUBMITFLEET_DISCOVERY_LISTS, 5, 50),
    revisits: n(env.SUBMITFLEET_DISCOVERY_REVISITS, 8, 60),
    nichedb: env.SUBMITFLEET_NICHEDB_URL,
    topUp: env.SUBMITFLEET_DISCOVERY_TOPUP !== 'off',
  };
}

export function loadSeeds(): SeedFile {
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'catalog', 'discovery-seeds.json');
  const j = JSON.parse(readFileSync(file, 'utf8')) as Partial<SeedFile>;
  return { lists: j.lists ?? [], queries: j.queries ?? [] };
}

export function startDiscovery(fleet: SubmitFleet, opts: DiscoveryDaemonOptions, seeds: SeedFile = loadSeeds()): Daemon {
  const log = opts.log ?? ((...a: unknown[]) => console.error('[discovery]', ...a));
  const d = fleet.discovery;
  const daemon = createDaemon({
    name: 'submitfleet',
    redis: opts.redis,
    concurrency: 3,
    fetch: { userAgent: DISCOVERY_UA, delayMs: 1000, timeoutMs: 10_000, maxBytes: 2_000_000 },
    log,
    // A Redis that is gone must not take the web server down with it: the schedule stops, the site stays up.
    onRedisDown: () => log('redis is not answering; discovery is paused until it does'),
  });

  daemon.job({
    name: 'catalog',
    every: '6h',
    run: async () => ({ queued: await d.syncCatalog() }),
  });

  daemon.job({
    name: 'lists',
    every: '12h',
    timeout: '10m',
    run: async (ctx) => {
      const at = Number((await ctx.state.get('cursor')) ?? 0) || 0;
      let added = 0;
      let read = 0;
      const n = Math.min(opts.lists ?? 5, seeds.lists.length);
      for (let k = 0; k < n; k++) {
        const list = seeds.lists[(at + k) % seeds.lists.length]!;
        try {
          added += await d.readList(ctx.fetch, list.url, { bare: list.bare, signal: ctx.signal });
          read++;
        } catch (e) {
          ctx.log(`list ${list.url}: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
        }
      }
      await ctx.state.set('cursor', seeds.lists.length ? (at + n) % seeds.lists.length : 0);
      // Until every list has been read once, come back soon; after that twice a day is plenty.
      const first = Number((await ctx.state.get('read')) ?? 0) + read;
      await ctx.state.set('read', first);
      return { read, added, ...(first < seeds.lists.length ? { nextIn: '2m' } : {}) };
    },
  });

  daemon.job({
    name: 'read',
    every: '20s',
    timeout: '5m',
    run: async (ctx) => {
      const rows = await d.claim(opts.batch ?? 24);
      const tally: Record<string, number> = {};
      let leads = 0;
      let promoted = 0;
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 6, rows.length) }, async () => {
        while (i < rows.length && !ctx.signal.aborted) {
          const row = rows[i++]!;
          try {
            const r = await d.read(ctx.fetch, row, ctx.signal);
            tally[r.state] = (tally[r.state] ?? 0) + 1;
            leads += r.leads;
            if (r.promoted) promoted++;
          } catch (e) {
            tally.error = (tally.error ?? 0) + 1;
            ctx.log(`read ${row.host}: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
          }
        }
      }));
      if (promoted) ctx.log(`+${promoted} directories (${rows.length} read, ${leads} new leads)`);
      return { read: rows.length, promoted, leads, ...tally };
    },
  });

  daemon.job({
    name: 'revisit',
    every: '1m',
    timeout: '5m',
    run: async (ctx) => {
      const rows = await d.claimRevisits(opts.revisits ?? 8);
      const done = await Promise.all(rows.map((row) => d.revisit(ctx.fetch, row, ctx.signal)));
      return { directories: done.length, pages: done.reduce((s, r) => s + r.pages, 0), leads: done.reduce((s, r) => s + r.leads, 0) };
    },
  });

  const nichedb = opts.nichedb ?? 'https://nichedb.dev';
  if (nichedb) {
    daemon.job({
      name: 'nichedb',
      every: '5m',
      timeout: '4m',
      run: async (ctx) => {
        let items = 0;
        let added = 0;
        const page = async (collection: string, before?: number) => {
          const r = await fetch(`${nichedb}/api/v1/items?collection=${collection}&limit=200${before ? `&before=${before}` : ''}`, { headers: { 'user-agent': DISCOVERY_UA }, signal: ctx.signal });
          if (!r.ok) throw new Error(`nichedb ${collection}: HTTP ${r.status}`);
          const rows = ((await r.json()) as { items?: NichedbItem[] }).items ?? [];
          items += rows.length;
          added += await d.nichedbLeads(rows);
          return rows;
        };
        for (const collection of ['launches', 'saas', 'mcp', 'directory']) {
          const head = await page(collection);
          // Then on from where the last pass stopped, until the oldest row; the newest page is read every time.
          let at = Number(await ctx.state.get(`before:${collection}`)) || head[head.length - 1]?.id;
          for (let k = 0; at && at > 1 && k < 4; k++) {
            const rows = await page(collection, at);
            at = rows.length ? rows[rows.length - 1]!.id : 1;
            await ctx.state.set(`before:${collection}`, at);
          }
        }
        return { items, added };
      },
    });
  }

  if (opts.topUp !== false) {
    daemon.job({
      name: 'top-up',
      every: '15m',
      timeout: '10m',
      run: async (ctx) => {
        const r = await fleet.houseTopUp();
        if (r.scouted || r.fanned) ctx.log(`top-up: ${r.scouted} scouting, ${r.fanned} fanned out, ${r.campaigns} campaigns`);
        return r;
      },
    });
  }

  daemon.start();
  log(`on (${opts.redis ? 'BullMQ' : 'in-process'}; ${seeds.lists.length} list pages; batch ${opts.batch ?? 24} x ${opts.concurrency ?? 6})`);
  return daemon;
}
