#!/usr/bin/env node
// Runs a campaign shard on a desktop rented from c0mpute: rent, set Chrome up, run, give it back.
// The VM is new each time and holds no key of ours; it is driven through its screen only.
//
//   node rented.mjs --campaign cmp_... [any run.mjs option]
//
// A desktop already rented and set up is used once when its id is in ~/submitfleet-runner/rental-ready
// or $SF_RENTAL (it is still given back at the end).
//
// SF_RENT_MINUTES=720   the longest it may run; SF_RENT_MAX=0.20 the most to pay per hour
// SF_RENT_SSH=wiley     our own machines that may host the rental: reached over ssh when it is on one,
//                       over the c0mpute network otherwise
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, SETUP, TIDY } from './desktop-setup.mjs';
import { Vnc } from './vnc-desktop.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = process.env.C0MPUTE_BIN ?? join(homedir(), '.local/share/c0mpute-seed/bin/c0mpute');
const PORT = Number(process.env.SF_RENT_PORT ?? 5911);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), '[rented]', ...a);
const rent = (...args) => {
  const out = execFileSync(BIN, ['rent', ...args, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const j = JSON.parse(out.slice(out.indexOf('{')));
  return j.rental ?? j;
};

const READY = join(homedir(), 'submitfleet-runner', 'rental-ready');
function handedOver() {
  try { const v = readFileSync(READY, 'utf8').trim(); unlinkSync(READY); return v || null; } catch { return null; }
}
let id = process.env.SF_RENTAL || handedOver(), tunnel = null, given = false;
function giveBack() {
  if (given || !id) return;
  given = true;
  tunnel?.kill();
  try { rent('stop', id); log(`gave back ${id}`); } catch { log(`could not stop ${id}: stop it with c0mpute rent stop ${id}`); }
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { giveBack(); process.exit(1); });

async function ready() {
  for (let i = 0; i < 60; i++) {
    const r = rent('show', id);
    if (r.status === 'running') return r;
    if (['failed', 'stopped', 'expired'].includes(r.status)) throw new Error(`rental ${id} ${r.status}: ${r.error ?? ''}`);
    await sleep(10_000);
  }
  throw new Error(`rental ${id} did not start`);
}

async function openTunnel() {
  for (const h of (process.env.SF_RENT_SSH ?? 'wiley').split(',').filter(Boolean)) {
    try {
      const at = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', h, `docker port c0mpute-${id} 5901`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0];
      if (!/^127\.0\.0\.1:\d+$/.test(at)) continue;
      // -C: the screen arrives as raw pixels, which compress about 40 to 1.
      tunnel = spawn('ssh', ['-C', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-N', '-L', `127.0.0.1:${PORT}:${at}`, h], { stdio: 'ignore' });
      return h;
    } catch { /* not on this one */ }
  }
  tunnel = spawn(BIN, ['rent', 'connect', id, '--listen', `127.0.0.1:${PORT}`], { stdio: 'ignore' });
  return 'the c0mpute network';
}

async function screen(password) {
  for (let i = 0; ; i++) {
    await sleep(5000);
    try { return await Vnc.open({ port: PORT, password }); } catch (e) { if (i >= 11) throw e; }
  }
}

/** Setup is typed into a terminal that closes itself after starting Chrome on a blank page, so "done" is a white screen. */
async function setUp(v) {
  await v.screenshot();
  const white = () => [[200, 600], [640, 400], [1100, 700]].every(([x, y]) => [0, 1, 2].every((c) => v.fb[(y * v.width + x) * 3 + c] > 250));
  await v.key('ctrl+alt+t');
  await sleep(6000);
  await v.type(`${TIDY}\n`);
  await sleep(2000);
  await v.type(`clear; ${SETUP} && ${CHROME} about:blank >/dev/null 2>&1; exit\n`);
  for (let i = 0; i < 120; i++) {
    await sleep(5000);
    await v.screenshot();
    if (white()) return;
  }
  throw new Error('Chrome did not open on the rented desktop');
}

let code = 3;
try {
  const reuse = Boolean(id);
  if (!id) id = rent('desktop', '--desktop', 'xfce', '--minutes', process.env.SF_RENT_MINUTES ?? '720', '--max-price', process.env.SF_RENT_MAX ?? '0.20', '--no-wait').id;
  log(`${reuse ? 'using' : 'rented'} ${id}`);
  const r = await ready();
  log(`up through ${await openTunnel()}, until ${r.expires_at}`);
  const v = await screen(r.password);
  if (!reuse) { await setUp(v); log('Chrome is ready'); }
  v.close();
  code = await new Promise((resolve) => {
    const p = spawn(process.execPath, [join(HERE, 'run.mjs'), '--vnc', String(PORT), ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, VNC_PASSWORD: r.password } });
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => p.kill());
    p.on('exit', (c) => resolve(c ?? 3));
  });
} catch (e) { log(e.message); }
giveBack();
process.exit(code);
