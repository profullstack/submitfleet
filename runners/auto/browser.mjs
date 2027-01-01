// The browser a run works in. For customers it is one rented on c0mpute, driven over its HTTP API;
// `local` is a TronBrowser on this machine, for tests.
import { execFile } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class BrowserGone extends Error {}

export function c0mpute({ key, base = 'https://c0mpute.com', fetch: f = fetch }) {
  const call = async (method, path, body) => {
    const r = await f(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok && !j.steps) throw new (r.status === 400 ? Error : BrowserGone)(`c0mpute ${r.status}: ${j.error?.message ?? j.error ?? j.message ?? ''}`.slice(0, 200));
    return j;
  };
  return {
    /** Rents one and waits until it is up. */
    async rent(minutes) {
      let r = await call('POST', '/rentals', { kind: 'browser', minutes, extensions: { on: [], off: ['marksyncr', 'coinpay-wallet'] } });
      r = r.rental ?? r;
      for (let i = 0; i < 40 && r.status !== 'running'; i++) {
        if (['failed', 'stopped', 'expired'].includes(r.status)) throw new BrowserGone(`rental ${r.status}: ${r.error ?? ''}`);
        await sleep(4000);
        r = await call('GET', `/rentals/${r.id}`);
        r = r.rental ?? r;
      }
      if (r.status !== 'running') { await call('POST', `/rentals/${r.id}/stop`).catch(() => {}); throw new BrowserGone('no browser came up'); }
      return { id: r.id, view: r.browser?.view_link ?? null, control: r.browser?.link ?? null, expires: Date.parse(r.expires_at ?? '') || Date.now() + minutes * 60_000 };
    },
    stop: (id) => call('POST', `/rentals/${id}/stop`),
    driver: (id) => makeDriver(async (cmd) => {
      const j = await call('POST', `/rentals/${id}/browser`, { commands: [cmd] });
      const s = j.steps?.[0] ?? {};
      if (!s.ok) throw Object.assign(new (s.code === 'disconnected' ? BrowserGone : Error)(s.error ?? 'browser error'), { code: s.code });
      return j.image ? { image: j.image } : (s.data?.result ?? s.text);
    }),
  };
}

export const local = (session) => makeDriver((cmd) => new Promise((resolve, reject) => execFile('tron', ['agent', '--session', session, '--json', ...cmd], { timeout: 60_000, maxBuffer: 16 << 20 }, (e, out) => {
  let j;
  try { j = JSON.parse(out); } catch { return reject(e ?? new Error(out.slice(0, 200))); }
  const s = j.steps?.[0] ?? j;
  if (s.ok === false || s.success === false || (e && !out)) return reject(Object.assign(new Error(s.error ?? 'browser error'), { code: s.code }));
  resolve(s.data?.result ?? s.result ?? s.text);
})));

function makeDriver(send) {
  // Only what can be repeated without harm is retried when the connection drops: never a click.
  const run = async (cmd, retry = true) => {
    for (let i = 0; ; i++) {
      try { return await send(cmd); } catch (e) {
        // c0mpute's own site restarts for a deploy now and then: worth half a minute.
        const away = /c0mpute 50[234]/.test(e.message);
        if (!retry || i >= (away ? 4 : 2) || (!away && e.code !== 'disconnected' && !/connection|closed|ended before|gone/i.test(e.message))) throw e;
        await sleep(away ? 8000 : 2500);
      }
    }
  };
  return {
    goto: (url) => run(['goto', url]),
    eval: async (js) => { const v = await run(['eval', js]); return typeof v === 'string' ? JSON.parse(v) : v; },
    // Text that starts with a dash would be read as an option of the command.
    fill: (n, value) => run(String(value).startsWith('-') ? ['fill', sel(n), '--', value] : ['fill', sel(n), value]),
    select: (n, value) => run(['select', sel(n), value]),
    check: (n) => run(['check', sel(n)]),
    click: (n) => run(['click', sel(n)], false).catch((e) => {
      // Something still lies over it: press it from the page itself, the way a keyboard would.
      if (!/covered by|not (visible|clickable)|outside/i.test(e.message)) throw e;
      return run(['eval', `(() => { document.querySelector('${sel(n)}').click(); return JSON.stringify(1); })()`], false);
    }),
    /** The visible page as a picture: { type, base64 }. */
    shot: async () => { const r = await run(['screenshot']); return r?.image ? { type: r.image.mimeType, base64: r.image.data } : null; },
    press: (k) => run(['press', k], false),
  };
}
const sel = (n) => `[data-sf="${Number(n)}"]`;
