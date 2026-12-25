#!/usr/bin/env node
// One TronBrowser lane: works a list of campaigns in order, forever, with nobody starting anything.
//   node lanes.mjs <lane number>     campaigns, in order, one id a line: ~/.config/submitfleet-runner/lanes.txt
// Lanes share each queue through run.mjs's claims, so any number can run at once.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CFG = join(homedir(), '.config', 'submitfleet-runner');
const lane = process.argv[2] ?? '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (;;) {
  const ids = readFileSync(join(CFG, 'lanes.txt'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => /^cmp_[\w-]+$/.test(l));
  let again = false;
  for (const id of ids) {
    const facts = join(CFG, `facts-${id}.json`);
    const args = [join(HERE, 'run.mjs'), '--tron', `lane${lane}`, '--campaign', id, '--limit', '1000', '--budget', process.env.SF_LANE_BUDGET ?? '100', ...(existsSync(facts) ? ['--facts', facts] : [])];
    const code = await new Promise((r) => spawn(process.execPath, args, { stdio: 'inherit' }).on('exit', r));
    await sleep(20_000);
    // It broke off: the campaign is not done, so start again from the top of the list, not with the next one.
    if (code !== 0) { again = true; break; }
  }
  await sleep(again ? 60_000 : 10 * 60_000);
}
