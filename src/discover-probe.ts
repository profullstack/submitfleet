/**
 * One site, two page reads: its home page and the page its "Submit" link leads to. The result says
 * whether it takes listings, what the form looks like, and which other sites it points at.
 */
import { analyzeHome, analyzeSubmit, DIRECTORY_HOST, hostOf, verdict, type HomeSignals, type SubmitSignals, type Verdict } from './discover-analyze.js';

export interface PageFetcher {
  text(url: string, opts?: { accept?: string; signal?: AbortSignal }): Promise<{ url: string; status: number; text: string }>;
}

export type ProbeOutcome = 'directory' | 'not_directory' | 'blocked' | 'dead' | 'robots';

export interface ProbeResult {
  outcome: ProbeOutcome;
  /** The host the site answered on, after redirects. */
  host: string;
  final_url: string | null;
  error: string | null;
  home: HomeSignals | null;
  submit: SubmitSignals | null;
  verdict: Verdict | null;
}

/** What a failed read means for the site: told to stay out, turned away, or not there. */
export function failure(e: unknown): { outcome: ProbeOutcome; error: string } {
  const err = e as { code?: string; message?: string; status?: number };
  const msg = String(err?.message ?? e).slice(0, 200);
  if (err?.code === 'robots') return { outcome: 'robots', error: msg };
  if (err?.code === 'status') {
    const status = Number(err.status ?? /^(\d{3})\b/.exec(msg)?.[1] ?? 0);
    if ([401, 403, 405, 406, 429, 451, 503].includes(status)) return { outcome: 'blocked', error: `HTTP ${status}` };
    return { outcome: 'dead', error: `HTTP ${status || '?'}` };
  }
  if (err?.code === 'blocked') return { outcome: 'dead', error: msg };
  return { outcome: 'dead', error: msg };
}

export async function probeSite(f: PageFetcher, startUrl: string, opts: { knownSubmitUrl?: string | null; signal?: AbortSignal } = {}): Promise<ProbeResult> {
  const startHost = hostOf(new URL(startUrl).hostname);
  let page: { url: string; text: string };
  try {
    page = await f.text(startUrl, { signal: opts.signal });
  } catch (e) {
    return { ...failure(e), host: startHost, final_url: null, home: null, submit: null, verdict: null };
  }
  const host = hostOf(new URL(page.url).hostname);
  const home = analyzeHome(page.text, page.url);
  if (home.wall) return { outcome: 'blocked', host, final_url: page.url, error: 'bot wall', home, submit: null, verdict: null };

  const tries: string[] = [];
  if (opts.knownSubmitUrl && hostOf(new URL(opts.knownSubmitUrl).hostname) !== '' && opts.knownSubmitUrl.replace(/\/+$/, '') !== page.url.replace(/\/+$/, '')) tries.push(opts.knownSubmitUrl);
  tries.push(...home.submit);
  // A page a script draws shows no links at all: one guess at the usual address, for sites whose name says directory.
  if (!tries.length && (home.empty || DIRECTORY_HOST.test(host.replace(/\.[a-z.]+$/, '')))) tries.push(new URL('/submit', page.url).toString());

  let v: Verdict | null = null;
  let s: SubmitSignals | null = null;
  let walled = false;
  for (const url of [...new Set(tries)].slice(0, 2)) {
    try {
      const sp = await f.text(url, { signal: opts.signal });
      s = analyzeSubmit(sp.text, sp.url, url);
      v = verdict(home, url, s);
      if (v.directory) break;
    } catch (e) {
      if (failure(e).outcome === 'blocked') walled = true;
    }
  }
  if (!v || !v.directory) {
    // Some directories take the listing on the home page itself.
    const onHome = analyzeSubmit(page.text, page.url);
    if (onHome.form && onHome.url_field && !onHome.password_field && onHome.fields >= 2) {
      const hv = verdict(home, page.url, onHome);
      if (hv.directory) [v, s] = [hv, onHome];
    }
  }
  if (!v) {
    v = verdict(home, null, null);
    // The submit page turned us away though the home page did not: a directory by its home page, shut to scripts.
    if (walled && home.score >= 5) v = { ...v, directory: true, submission_url: tries[0]!, hint: 'unlikely', why: 'wall' };
  }
  return { outcome: v.directory ? 'directory' : 'not_directory', host, final_url: page.url, error: null, home, submit: s, verdict: v };
}
