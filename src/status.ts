/**
 * The public status page's numbers: how large the catalog is, what the discovery daemon is reading
 * and finding, and what the automatic runner has done lately.
 *
 * Everything here is a count, a directory's name or a time. Nothing names a customer, a product, a
 * workspace or an account: which directory a form was filed at is shown, never for whom.
 */
import { catalogStats } from './catalog.js';
import { all, one, type Db } from './db.js';
import type { Discovery } from './discovery.js';

const HOUR = 3_600_000;

export interface PublicStatus {
  at: string;
  /** One word for the whole thing, and a sentence a person can read. */
  state: 'running' | 'degraded' | 'idle';
  summary: string;
  catalog: { total: number; free: number; badge: number; automated: number; likely: number; discovered: number; discovered_last_day: number; discovered_last_hour: number };
  discovery: {
    state: 'reading' | 'stalled' | 'off';
    hosts: number;
    waiting: number;
    waiting_candidates: number;
    read: number;
    read_last_day: number;
    read_last_hour: number;
    not_directories: number;
    unreachable: number;
    /** Known directories, how many were read again in the last day, and how many are due now. */
    directories: number;
    revisited_last_day: number;
    revisits_due: number;
    sources: Array<{ source: string; waiting: number; read: number; directories: number }>;
    jobs: Array<{ name: string; running: boolean; last_ok: string | null; next: string | null; failing: boolean }>;
  };
  runner: {
    state: 'working' | 'idle';
    working_now: number;
    waiting: number;
    last_run: string | null;
    runs_last_hour: number;
    confirmed_last_hour: number;
    runs_last_day: number;
    confirmed_last_day: number;
    outcomes_last_day: Array<{ outcome: string; n: number }>;
  };
  /** The last 24 hours, oldest first, an entry for every hour. */
  hours: Array<{ hour: string; read: number; added: number; runs: number; confirmed: number }>;
  new_directories: Array<{ name: string; domain: string; free: boolean; badge: boolean; likely: boolean; at: string }>;
  confirmed: Array<{ directory: string; domain: string; at: string }>;
}

/** What a run's status means, in the reader's words. */
const OUTCOME: Record<string, string> = {
  submitted: 'Confirmed by the directory',
  unconfirmed: 'Sent, not yet confirmed',
  needs_human: 'Stopped before sending',
  failed: 'Site or browser trouble',
  skipped: 'Paid listings only',
  running: 'Being filed now',
};
const SOURCE: Record<string, string> = { product: 'Listed products', badge: 'Badges on listed products', seed: 'List pages', link: 'Links between directories', domains: 'Domain rankings', search: 'Web search', submitted: 'Handed in by people', pitbot: "pit.world's crawler", nichedb: 'NicheDB products and companies', catalog: 'Our catalog' };

export async function publicStatus(db: Db, discovery: Discovery, daemon: { status(): Promise<Record<string, unknown>> } | null, now: number = Date.now()): Promise<PublicStatus> {
  const iso = (t: number) => new Date(t).toISOString();
  const day = iso(now - 24 * HOUR);
  const c = await catalogStats(db, now);
  const q = await discovery.stats();

  const hours = new Map<string, { hour: string; read: number; added: number; runs: number; confirmed: number }>();
  for (let k = 23; k >= 0; k--) {
    const hour = iso(now - k * HOUR).slice(0, 13);
    hours.set(hour, { hour: `${hour}:00:00Z`, read: 0, added: 0, runs: 0, confirmed: 0 });
  }
  const fill = (rows: Array<{ h: string; n: number; s?: number | null }>, key: 'read' | 'added' | 'runs') => {
    for (const r of rows) {
      const slot = hours.get(r.h);
      if (!slot) continue;
      slot[key] = Number(r.n);
      if (key === 'runs') slot.confirmed = Number(r.s ?? 0);
    }
  };
  fill(await all(db, 'SELECT substr(checked_at, 1, 13) AS h, COUNT(*) AS n FROM discovery_hosts WHERE checked_at > ? GROUP BY 1', day), 'read');
  fill(await all(db, 'SELECT substr(discovered_at, 1, 13) AS h, COUNT(*) AS n FROM destinations WHERE discovered_at > ? GROUP BY 1', day), 'added');
  fill(await all(db, "SELECT substr(started_at, 1, 13) AS h, COUNT(*) AS n, SUM(status = 'submitted') AS s FROM auto_runs WHERE started_at > ? AND status <> 'released' GROUP BY 1", day), 'runs');
  const series = [...hours.values()];
  // "The last 24 hours" everywhere on the page is these 24 slots, so the tiles, the charts and the tables agree.
  const since = series[0]!.hour.replace('Z', '.000Z');
  const lastHour = iso(now - HOUR);
  const count = async (sql: string, ...args: unknown[]) => Number((await one<{ n: number }>(db, sql, ...args))?.n ?? 0);

  // Discovery.
  const tasks = ((await daemon?.status().catch(() => null))?.tasks ?? []) as Array<{ name: string; running?: number; lastOk?: number | null; nextAt?: number | null; fails?: number }>;
  const jobs = tasks.map((t) => ({ name: t.name, running: Number(t.running ?? 0) > 0, last_ok: t.lastOk ? iso(t.lastOk) : null, next: t.nextAt ? iso(t.nextAt) : null, failing: Number(t.fails ?? 0) >= 3 }));
  const readLastHour = await count('SELECT COUNT(*) AS n FROM discovery_hosts WHERE checked_at > ?', lastHour);
  const readRecently = await count('SELECT COUNT(*) AS n FROM discovery_hosts WHERE checked_at > ?', iso(now - 10 * 60_000)) + (await count('SELECT COUNT(*) AS n FROM discovery_hosts WHERE revisited_at > ?', iso(now - 10 * 60_000)));
  const dState: PublicStatus['discovery']['state'] = !daemon ? 'off' : readRecently > 0 || q.waiting === 0 ? 'reading' : 'stalled';
  const sources = (await all<{ source: string; waiting: number; done: number; directories: number }>(
    db,
    "SELECT source, SUM(state = 'new') AS waiting, SUM(state <> 'new') AS done, SUM(state = 'directory') AS directories FROM discovery_hosts WHERE role = 'candidate' OR source = 'nichedb' GROUP BY 1",
  ))
    .map((r) => ({ source: SOURCE[r.source] ?? r.source, waiting: Number(r.waiting), read: Number(r.done), directories: Number(r.directories) }))
    .sort((a, b) => b.directories - a.directories || b.waiting - a.waiting);

  // The runner.
  const working = await count("SELECT COUNT(*) AS n FROM auto_runs WHERE status = 'running'");
  const lastRun = (await one<{ t: string | null }>(db, "SELECT MAX(started_at) AS t FROM auto_runs WHERE status <> 'released'"))?.t ?? null;
  const waiting = await count(
    `SELECT COUNT(*) AS n FROM intents i JOIN auto_settings s ON s.workspace_id = i.workspace_id AND s.enabled = 1 JOIN campaigns c ON c.id = i.campaign_id AND c.status = 'running'
      WHERE i.state = 'needs_human' AND i.mode = 'assisted' AND NOT EXISTS (SELECT 1 FROM auto_runs r WHERE r.intent_id = i.id)`,
  );
  const outcomes = (await all<{ status: string; n: number }>(db, "SELECT status, COUNT(*) AS n FROM auto_runs WHERE started_at >= ? AND status <> 'released' GROUP BY 1 ORDER BY 2 DESC", since)).map((r) => ({ outcome: OUTCOME[r.status] ?? r.status, n: Number(r.n) }));
  const rState: PublicStatus['runner']['state'] = working > 0 || (lastRun !== null && now - Date.parse(lastRun) < 20 * 60_000) ? 'working' : 'idle';
  const sum = (k: 'runs' | 'confirmed') => series.reduce((s, h) => s + h[k], 0);

  const newest = await all<{ name: string; canonical_domain: string; fee_status: string; badge_program: string | null; auto_hint: string | null; discovered_at: string }>(
    db,
    'SELECT name, canonical_domain, fee_status, badge_program, auto_hint, discovered_at FROM destinations WHERE discovered_at IS NOT NULL AND archived = 0 ORDER BY discovered_at DESC LIMIT 12',
  );
  // Each directory once, with its latest confirmation: one directory taking ten products is one line.
  const confirmed = await all<{ name: string; canonical_domain: string; finished_at: string }>(
    db,
    "SELECT d.name, d.canonical_domain, MAX(r.finished_at) AS finished_at FROM auto_runs r JOIN destinations d ON d.id = r.destination_id WHERE r.status = 'submitted' AND r.finished_at > ? GROUP BY d.id ORDER BY 3 DESC LIMIT 10",
    iso(now - 7 * 24 * HOUR),
  );

  const state: PublicStatus['state'] = dState === 'stalled' || jobs.some((j) => j.failing) ? 'degraded' : dState === 'reading' || rState === 'working' ? 'running' : 'idle';
  const parts = [
    dState === 'reading' ? `Reading the web for new directories (${readLastHour.toLocaleString('en-US')} sites in the last hour)` : dState === 'stalled' ? 'Discovery has not read a site in ten minutes' : 'Discovery is off',
    rState === 'working' ? `filing submissions (${working} in a browser now)` : 'the automatic runner is idle',
  ];
  return {
    at: iso(now),
    state,
    summary: `${parts.join('; ')}.`,
    catalog: { total: c.total, free: c.free, badge: c.badge, automated: c.automated, likely: c.likely, discovered: c.discovered, discovered_last_day: series.reduce((a, h) => a + h.added, 0), discovered_last_hour: await count('SELECT COUNT(*) AS n FROM destinations WHERE discovered_at > ?', lastHour) },
    discovery: { state: dState, hosts: q.hosts, waiting: q.waiting, waiting_candidates: q.waiting_candidates, read: q.read, read_last_day: series.reduce((a, h) => a + h.read, 0), read_last_hour: readLastHour, not_directories: q.not_directories, unreachable: q.unreachable, directories: q.directories, revisited_last_day: q.revisited_last_day, revisits_due: q.revisits_due, sources, jobs },
    runner: { state: rState, working_now: working, waiting, last_run: lastRun, runs_last_hour: await count("SELECT COUNT(*) AS n FROM auto_runs WHERE started_at > ? AND status <> 'released'", lastHour), confirmed_last_hour: await count("SELECT COUNT(*) AS n FROM auto_runs WHERE started_at > ? AND status = 'submitted'", lastHour), runs_last_day: sum('runs'), confirmed_last_day: sum('confirmed'), outcomes_last_day: outcomes },
    hours: series,
    new_directories: newest.map((d) => ({ name: d.name, domain: d.canonical_domain, free: d.fee_status === 'source_labeled_free' || d.fee_status === 'verified_free', badge: d.badge_program === 'required', likely: d.auto_hint === 'likely', at: d.discovered_at })),
    confirmed: confirmed.map((r) => ({ directory: r.name, domain: r.canonical_domain, at: r.finished_at })),
  };
}
