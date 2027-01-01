#!/usr/bin/env node
// Files Pro customers' submissions, one customer per rented c0mpute browser.
//   node worker.mjs            forever: SF_WORKERS lanes (default 2; c0mpute allows 3 browsers at once)
// SF_CAPTCHA_KEY: a c0mpute key for captcha-buster. With it a CAPTCHA on a form is solved; without it the run stops there.
//   node worker.mjs --once     one submission, then stop
// Environment: SUBMITFLEET_RUNNER_KEY, C0MPUTE_API_KEY (rents the browsers), SUBMITFLEET_URL;
// SF_AI_KEY and SF_AI_URL when the model is asked on another key (our fleet key, which is not charged).
import { createHmac } from 'node:crypto';
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ai } from './ai.mjs';
import { BrowserGone, c0mpute } from './browser.mjs';
import { submit } from './engine.mjs';
import { mailbox } from './mailbox.mjs';

const URL_ = (process.env.SUBMITFLEET_URL ?? 'https://submitfleet.pwa.pit.world').replace(/\/+$/, '');
const { SUBMITFLEET_RUNNER_KEY: KEY, C0MPUTE_API_KEY: C0 } = process.env;
if (!KEY || !C0) throw new Error('SUBMITFLEET_RUNNER_KEY and C0MPUTE_API_KEY are needed');
const once = process.argv.includes('--once');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (lane, ...a) => console.log(new Date().toISOString().slice(0, 19), `[${lane}]`, ...a);
const clouds = c0mpute({ key: C0 });
const box = mailbox();
// The browsers this worker holds, on disk: one that was killed leaves none running behind it.
const HELD = process.env.SF_RENTALS_FILE ?? join(homedir(), 'submitfleet-runner', 'auto-rentals.json');
const held = new Set();
const note = () => { try { writeFileSync(HELD, JSON.stringify([...held])); } catch { /* only costs a leftover browser */ } };
try { for (const id of JSON.parse(readFileSync(HELD, 'utf8'))) await clouds.stop(id).catch(() => {}); } catch { /* first start */ }
const lost = new Map();

async function api(path, body) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${URL_}/worker/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), signal: AbortSignal.timeout(30_000) });
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      // The first try arrived, only its answer did not.
      if (r.status === 404 && i && /finish|release/.test(path)) return j;
      if (!r.ok) throw Object.assign(new Error(`${path}: ${j.message ?? j.error}`), { final: true });
      return j;
    } catch (e) {
      if (e.final || i >= 5) throw e;
      await sleep(3000 * 2 ** i);
    }
  }
}

// Raised when the engine learns something new: what an older one could not finish is then tried once more.
const ENGINE = 7;
// One password per address and directory, worked out again each time: nothing to store, and the next product
// of the same customer can sign in to the account the first one made.
const passwordFor = (mailbox, host) => `${createHmac('sha256', process.env.SF_ACCOUNT_SECRET || KEY).update(`${mailbox}|${host}`).digest('base64url').slice(0, 16)}a7!Z`;

/** A CAPTCHA solved by c0mpute's captcha-buster: the token to hand to the form, or null. */
const captcha = process.env.SF_CAPTCHA_KEY ? async ({ kind, site_key, website_url }) => {
  const r = await fetch('https://c0mpute.com/api/v1/tools/execute', { method: 'POST', headers: { authorization: `Bearer ${process.env.SF_CAPTCHA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'captcha-buster.solve', args: { kind, site_key, website_url } }), signal: AbortSignal.timeout(150_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(`captcha-buster ${r.status}: ${j.error?.message ?? j.error ?? j.code ?? ''}`.slice(0, 160));
  const find = (o, d = 0) => { if (!o || typeof o !== 'object' || d > 3) return null; for (const [k, v] of Object.entries(o)) { if (typeof v === 'string' && v.length > 20 && /token|solution|response|text/i.test(k)) return v; } for (const v of Object.values(o)) { const t = find(v, d + 1); if (t) return t; } return null; };
  return find(j.result ?? j);
} : null;

// What a run that did not end in a confirmed submission was looking at: the next engine is written from these.
const EVIDENCE = process.env.SF_EVIDENCE_FILE ?? join(homedir(), 'submitfleet-runner', 'auto-evidence.jsonl');
const keep = (job, r) => {
  if (!r.evidence) return;
  try {
    try { if (statSync(EVIDENCE).size > 40 << 20) writeFileSync(EVIDENCE, ''); } catch { /* not there yet */ }
    appendFileSync(EVIDENCE, `${JSON.stringify({ at: new Date().toISOString(), directory: job.destination.name, submit_url: job.destination.submit_url, status: r.status, reason: r.reason, ...r.evidence })}\n`);
  } catch { /* only costs the note */ }
};

/** The product's logo and a picture of its page, taken in the rented browser. Kept for its other directories. */
const taken = new Map();
async function pictures(b, facts) {
  if (taken.has(facts.url)) return taken.get(facts.url);
  const out = { logo: await logoOf(facts).catch(() => null), shot: null };
  try {
    await b.goto(facts.url);
    await sleep(6000);
    const s = await b.shot();
    if (s && s.base64.length < 440_000) out.shot = { name: `screenshot.${s.type.split('/')[1].replace('jpeg', 'jpg')}`, type: s.type, base64: s.base64 };
    if (!out.logo) out.logo = await b.eval(ICON);
  } catch (e) { if (e instanceof BrowserGone) throw e; log('pictures', `${facts.url}: ${e.message}`); }
  if (out.logo || out.shot) taken.set(facts.url, out);
  return out;
}
const ICON = `(async () => {
  const own = [...document.querySelectorAll('link[rel~="apple-touch-icon"],link[rel~="icon"][sizes="512x512"],link[rel~="icon"][sizes="192x192"]')].map((l) => l.href);
  for (const u of [...own, '/apple-touch-icon.png', '/icon-512.png', '/icon-192.png', '/logo.png']) {
    try {
      const r = await fetch(u), t = (r.headers.get('content-type') || '').split(';')[0], d = new Uint8Array(await r.arrayBuffer());
      if (r.ok && /^image\\/(png|jpeg|webp)$/.test(t) && d.length > 800 && d.length < 330000) return JSON.stringify({ name: 'logo.' + t.split('/')[1], type: t, base64: btoa(d.reduce((s, c) => s + String.fromCharCode(c), '')) });
    } catch {}
  }
  return 'null';
})()`;

async function logoOf(facts) {
  if (!facts.logo) return null;
  const r = await fetch(facts.logo, { signal: AbortSignal.timeout(20_000) });
  const type = r.headers.get('content-type')?.split(';')[0] ?? '';
  const bytes = Buffer.from(await r.arrayBuffer());
  // The browser takes a command of at most half a megabyte.
  return r.ok && /^image\//.test(type) && bytes.length < 330_000 ? { name: `logo.${type.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`, type, base64: bytes.toString('base64') } : null;
}

async function work(job, rental, lane, onAct) {
  const facts = Object.fromEntries(job.fields.map((f) => [f.key, f.value]));
  const local = job.mailbox.split('@')[0].replace(/\W/g, '');
  const known = Boolean(job.account);
  const browser = clouds.driver(rental.id);
  return submit({
    pictures: await pictures(browser, facts),
    browser,
    url: job.destination.submit_url,
    facts,
    about: `${facts.name}: ${facts.tagline ?? facts.short_description ?? ''} `.slice(0, 300) + ` Categories: ${facts.categories ?? ''}${facts['fact.pricing_model'] ? ` Pricing: ${facts['fact.pricing_model']}` : ''}`,
    ask: ai({ key: process.env.SF_AI_KEY || C0, base: process.env.SF_AI_URL || undefined, log: (m) => log(lane, `  model ${m}`) }),
    mail: box.for(job.mailbox),
    captcha,
    account: { email: job.mailbox, username: job.account?.username ?? local.slice(0, 15), password: passwordFor(job.mailbox, new URL(job.destination.submit_url).hostname.replace(/^www\./, '')), known },
    recipe: job.recipe,
    log: (m) => log(lane, `  ${m}`),
    onAct,
  });
}

// One way out for every lane together: the first to be done must not end the program under the others.
const closing = [];
// Once it is on its way out, no lane takes anything new: a run claimed then would be left open behind it.
let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, async () => { stopping = true; await Promise.allSettled(closing.map((f) => f())); process.exit(0); });

const HANDOFF_MS = 25 * 60_000;
/** The owner asked to finish this one: the browser is theirs, form filled in, until they say how it went. */
async function handOver(name, job, rental, r) {
  if (!rental.control) return;
  const until = Math.min(Date.now() + HANDOFF_MS, rental.expires - 2 * 60_000);
  try {
    let s = await api(`/runs/${job.run_id}/handoff`, { link: rental.control, reason: r.reason ?? null, expires_at: new Date(until).toISOString() });
    log(name, '   handed to the owner');
    while (s.open && !stopping && Date.now() < until) { await sleep(5000); s = await api(`/runs/${job.run_id}/handoff/state`); }
    log(name, '   the owner is done with it');
  } catch (e) { log(name, `   handing over failed: ${e.message}`); }
}

async function lane(name) {
  // The first time a lane asks, whatever it had open before the program stopped is closed: it must not wait for a timeout.
  let boot = true;
  let rental = null, owner = null, open = null, touched = false;
  const drop = async () => { if (rental) await clouds.stop(rental.id).then(() => { held.delete(rental.id); note(); }).catch((e) => log(name, `could not stop ${rental.id}: ${e.message}`)); rental = owner = null; };
  closing.push(async () => {
    // The form may be on its way, so it is not tried again; but the customer's next one need not wait for a timeout.
    // Nothing was sent yet: free to be tried again.
    if (open && !touched) await api(`/runs/${open}/release`).catch(() => {});
    else if (open) await api(`/runs/${open}/finish`, { status: 'unconfirmed', reason: 'interrupted' }).catch(() => {});
    await drop();
  });
  for (;;) {
    let job = null;
    if (stopping) return;
    try {
      job = (await api('/claim', { worker: name, engine: ENGINE, handoff: true, boot })).job;
      boot = false;
      if (job && stopping) { await api(`/runs/${job.run_id}/release`).catch(() => {}); return; }
      if (!job) { await drop(); if (once) return; await sleep(60_000); continue; }
      // A browser belongs to one customer: its sign-ins never reach the next one.
      if (rental && (owner !== job.workspace_id || rental.expires - Date.now() < (job.handoff ? 40 : 12) * 60_000)) await drop();
      if (!rental) {
        try { rental = await clouds.rent(60); held.add(rental.id); note(); owner = job.workspace_id; log(name, `rented ${rental.id}`); } catch (e) {
          log(name, e.message);
          await api(`/runs/${job.run_id}/release`);
          if (once) return;
          await sleep(120_000);
          continue;
        }
      }
      if (rental.view) await api(`/runs/${job.run_id}/watch`, { view_url: rental.view }).catch((e) => log(name, e.message));
      open = job.run_id;
      touched = false;
      log(name, `-> ${job.destination.name} (${job.destination.submit_url})`);
      let r, acted = false;
      try {
        r = await Promise.race([work(job, rental, name, () => (acted = touched = true)), sleep(15 * 60_000).then(() => ({ status: acted ? 'unconfirmed' : 'needs_human', reason: 'took too long' }))]);
      } catch (e) {
        r = { status: 'failed', reason: /net::|navigat|did not answer/i.test(e.message) ? 'the site did not load' : `browser trouble: ${e.message}`.slice(0, 200) };
        // Something was sent before it broke: it may have arrived, so it is not tried again.
        if (acted) r.status = 'unconfirmed';
        if (e instanceof BrowserGone) {
          await drop();
          const times = (lost.get(job.intent_id) ?? 0) + 1;
          lost.set(job.intent_id, times);
          if (!acted && times < 3) {
            log(name, `   lost the browser before anything was sent; will try again: ${e.message}`);
            await api(`/runs/${job.run_id}/release`);
            open = null;
            if (once) return;
            await sleep(30_000);
            continue;
          }
        }
      }
      log(name, `   ${r.status}: ${r.confirmation ?? r.reason ?? ''}`);
      if (job.handoff && rental && r.status !== 'submitted') { await handOver(name, job, rental, r); await drop(); }
      keep(job, r);
      await api(`/runs/${job.run_id}/finish`, { status: r.status, reason: r.reason, listing_url: r.listing_url, confirmation: r.confirmation, outlook: r.outlook, recipe: r.status === 'submitted' ? r.recipe : null, account: r.usedAccount ? { email: job.mailbox, username: job.mailbox.split('@')[0].replace(/\W/g, '').slice(0, 15) } : null });
      open = null;
    } catch (e) {
      open = null;
      log(name, `error: ${e.message}`);
      await drop();
      if (!once) await sleep(60_000);
    }
    if (once) { await drop(); return; }
  }
}

/** Customers get the mail their directory accounts receive. */
async function forward() {
  for (;;) {
    try {
      for (const m of await box.poll()) await api('/mail', { to: m.to, from: m.from, subject: m.subject || '(no subject)', text: m.text.slice(0, 19_000) });
    } catch (e) { log('mail', e.message); }
    if (once) return;
    await sleep(45_000);
  }
}

const lanes = once ? 1 : Math.max(1, Math.min(6, Number(process.env.SF_WORKERS ?? 2)));
if (!once) void forward();
await Promise.all(Array.from({ length: lanes }, (_, i) => lane(`auto${i + 1}`)));
if (once) process.exit(0);
