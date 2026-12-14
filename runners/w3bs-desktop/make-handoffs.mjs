#!/usr/bin/env node
// Publishes a myna hand-off card for every submission left for a person and not carded yet
// (handoffs.mjs lists them), with the `myna` CLI. Does nothing unless the CLI is signed in to
// myna cloud: an unpublished card lives only on this machine, where no one would see it.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);
let status = '';
try { status = execFileSync('myna', ['cloud', 'status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { status = String(e.stdout ?? '') + String(e.stderr ?? ''); }
if (/expired|not signed in|sign in again|cloud login/i.test(status)) {
  log('handoffs: myna cloud is not signed in on this machine (run `myna cloud login --device` once); skipping');
  process.exit(0);
}
const lines = execFileSync(process.execPath, [join(HERE, 'handoffs.mjs')], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim().split('\n').filter(Boolean);
let made = 0;
for (const line of lines) {
  const c = JSON.parse(line);
  const args = ['handoff', 'add', c.place, '--title', c.title, '--open', c.open_url, ...c.steps.flatMap((s) => ['--step', s])];
  try {
    const out = execFileSync('myna', args, { input: c.text, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    const id = out.match(/Hand-off ([0-9a-f]+)/)?.[1];
    if (!id || /Not signed in/i.test(out)) { log(`handoffs: ${c.place}: not published (${out.trim().split('\n').pop()})`); break; }
    execFileSync(process.execPath, [join(HERE, 'handoffs.mjs'), '--mark', c.intent, id]);
    made++;
  } catch (e) {
    log(`handoffs: ${c.place}: ${String(e.stderr || e.message).trim().split('\n').pop()}`);
  }
}
log(`handoffs: ${made} card(s) published, ${lines.length - made} left`);
