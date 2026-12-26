// The mail directories send to customers' submission addresses (*@in.submitfleet.com), read with the
// `mail` CLI. A run sees only what was sent to its own customer's address.
import { execFile } from 'node:child_process';
const DOMAIN = '@in.submitfleet.com';
const cli = (args) => new Promise((res, rej) => execFile('mail', [...args, '-a', process.env.SF_MAIL_ACCOUNT ?? 'riotcoder', '--json'], { maxBuffer: 32 << 20, timeout: 60_000 }, (e, out) => { try { res(JSON.parse(out)); } catch { rej(e ?? new Error('mail: no JSON')); } }));
const addresses = (m) => JSON.stringify([m.to, m.cc, m.headers?.to, m.headers?.['delivered-to'], m.headers?.['x-original-to']] ?? '').toLowerCase().match(/[a-z0-9._+-]+@in\.submitfleet\.com/g) ?? [];
const strip = (s) => String(s ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').trim();

export function parse(m) {
  const raw = `${m.html ?? ''} ${m.text ?? ''}`;
  // A mailer's tracking address says nothing; the words on the button do.
  const named = new Map([...String(m.html ?? '').matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((x) => [x[1].replace(/&amp;/g, '&'), strip(x[2])]));
  const links = [...new Set((raw.match(/https?:\/\/[^\s"'<>)\]]+/g) ?? []).map((u) => u.replace(/&amp;/g, '&')))].filter((u) => !/\.(png|jpe?g|gif|svg|css|woff2?)(\?|$)|unsubscribe|w3\.org|schemas\.|fonts\.|preferences|privacy|terms|(twitter|x|facebook|linkedin|instagram)\.com/i.test(u));
  const good = (u) => (/verif|confirm|activat|magic|token|auth|callback|login|signin|sign-in|reset|password/i.test(u) || /verif|confirm|activat|sign ?in|log ?in|magic|reset|continue to|get started/i.test(named.get(u) ?? '') ? 0 : 1);
  const text = strip(m.text || m.html);
  const codes = [...new Set([...`${m.subject ?? ''}\n${text}`.matchAll(/(?:code|otp|pin)\D{0,40}\b(\d{4,8})\b|\b(\d{4,8})\b is your|^\s*(\d{4,8})\s*$/gim)].map((x) => x[1] ?? x[2] ?? x[3]))];
  return { links: links.sort((a, b) => good(a) - good(b)).filter((u) => good(u) === 0 || links.length <= 2), codes, text, subject: m.subject ?? '', from: typeof m.from === 'string' ? m.from : JSON.stringify(m.from ?? '') };
}

/** New mail to our customers' addresses since the last look: [{to, ...parsed, at}]. */
export function mailbox() {
  const seen = new Set();
  const kept = [];
  let first = true, looking = null;
  const look = async () => {
    const list = await cli(['ls', '--limit', '40']);
    const fresh = [];
    for (const m of list) {
      if (seen.has(m.uid)) continue;
      seen.add(m.uid);
      // What was there before this worker started was handled by the one before it.
      if (first && Date.parse(m.date) < Date.now() - 10 * 60_000) continue;
      if (!addresses(m).length) continue;
      const full = await cli(['read', String(m.uid), '--keep-unread']);
      const to = addresses({ ...m, ...full });
      if (to.length) fresh.push({ to: to[0], at: Date.parse(m.date), ...parse({ ...m, ...full }) });
    }
    first = false;
    kept.push(...fresh);
    if (kept.length > 300) kept.splice(0, kept.length - 300);
    return fresh;
  };
  const poll = () => (looking ??= look().finally(() => (looking = null)));
  return {
    poll,
    /** The newest message to this address since a moment, if it has a link or a code to act on. */
    for: (address) => async ({ since, used }) => {
      await poll().catch(() => {});
      return kept.filter((m) => !used?.has(m) && m.to === address && m.at >= since - 60_000 && (m.links.length || m.codes.length)).at(-1) ?? null;
    },
  };
}
export { DOMAIN };
