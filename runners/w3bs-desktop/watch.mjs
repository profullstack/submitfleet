#!/usr/bin/env node
// Keeps every running SubmitFleet campaign moving with no one starting it: every few minutes it
// lists the workspace's campaigns and, newest first, runs the desktop runner on any campaign that
// still has unattempted assisted submissions, one shard per desktop host, one campaign at a time.
//
//   node watch.mjs [--hosts wiley,oscar] [--budget 60] [--interval 600]
//
// Per-campaign extra facts: ~/.config/submitfleet-runner/facts-<campaign id>.json, used if present.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { hosts: { type: 'string', default: 'wiley,oscar' }, budget: { type: 'string', default: '60' }, interval: { type: 'string', default: '600' } } });
const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const CFG = join(HOME, '.config', 'submitfleet-runner');
const DIR = join(HOME, 'submitfleet-runner');
const KEY = readFileSync(join(CFG, 'submitfleet.key'), 'utf8').trim();
const BASE = process.env.SUBMITFLEET_API ?? 'https://submitfleet.pwa.pit.world/api/v1';
// --hosts wiley,oscar,bonita=$HOME/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome
// (host, or host=browser binary when the host has no google-chrome)
// c0mpute: a desktop rented for the run (rented.mjs) instead of one of our machines.
const HOSTS = o.hosts.split(',').map((h) => h.trim()).filter(Boolean).map((h) => { const [name, browser] = h.split('='); return { name, browser }; });
const log = (...a) => console.log(new Date().toISOString().slice(0, 19), ...a);

async function api(path) {
  const r = await fetch(BASE + path, { headers: { authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

// Any runner already driving the desktops (one started by hand, say)? A desktop takes one agent
// at a time: a second runner would close the first one's Chrome profile mid-form.
function desktopsBusy() {
  try { return execFileSync('pgrep', ['-f', '[r]un.mjs --campaign'], { encoding: 'utf8' }).trim().length > 0; } catch { return false; }
}

async function pending(c) {
  const state = join(DIR, `state-${c.id}.json`);
  const saved = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) : {};
  const seen = saved.attempted ?? {};
  // At its cap a campaign is done until the cap is raised: go on to the next one, and rent nothing for it.
  if ((saved.spent ?? 0) >= Number(o.budget)) return 0;
  const q = await api(`/campaigns/${c.id}/queue`);
  return q.filter((i) => i.state === 'needs_human' && i.mode === 'assisted' && i.fit !== 'weak' && !seen[i.id]).length;
}

function runShard(id, host, n) {
  const args = [...(host.name === 'c0mpute' ? [join(HERE, 'rented.mjs')] : [join(HERE, 'run.mjs'), '--host', host.name, ...(host.browser ? ['--browser', host.browser] : []), '--mcp-port', String(17801 + n)]), '--campaign', id, '--shard', `${n + 1}/${HOSTS.length}`, '--limit', '500', '--budget', o.budget];
  const facts = join(CFG, `facts-${id}.json`);
  if (existsSync(facts)) args.push('--facts', facts);
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    p.on('exit', (code) => resolve(code));
  });
}

for (;;) {
  try {
    const all = await api('/campaigns');
    const list = (Array.isArray(all) ? all : all.campaigns ?? []).filter((c) => c.status === 'running').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    let worked = false;
    if (desktopsBusy()) { log('desktops busy with another runner; waiting'); throw new Error('busy'); }
    for (const c of list) {
      const n = await pending(c);
      if (!n) continue;
      log(`${c.id}: ${n} submissions to work on ${HOSTS.map((h) => h.name).join(' + ')}`);
      const codes = await Promise.all(HOSTS.map((h, i) => runShard(c.id, h, i)));
      log(`${c.id}: shards exited ${codes.join(',')}`);
      // What the agents left for a person becomes a myna hand-off card (needs `myna cloud login`).
      await new Promise((resolve) => spawn(process.execPath, [join(HERE, 'make-handoffs.mjs')], { stdio: ['ignore', 'inherit', 'inherit'] }).on('exit', resolve));
      // Re-list right away after a clean pass so a newly started campaign goes next; after a failed
      // shard (desktop down, say) wait the interval instead of retrying in a tight loop.
      worked = codes.every((x) => x === 0);
      break;
    }
    if (worked) continue;
  } catch (e) {
    if (e.message !== 'busy') log('watch error:', e.message);
  }
  await new Promise((r) => setTimeout(r, Number(o.interval) * 1000));
}
