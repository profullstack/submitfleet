#!/usr/bin/env node
// Lists every submission the desktop agents left for a person (needs_human), across all campaign
// state files, as myna hand-off cards: where to go, why the agent stopped, what to do, and the
// approved copy to paste. Skips ones already carded (handoffs-made.json). Prints JSON lines.
//
//   node handoffs.mjs > cards.jsonl        then create them (myna_save_handoff / `myna handoff add`)
//   node handoffs.mjs --mark <intent id> <card id>   record a card as made
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = homedir();
const DIR = join(HOME, 'submitfleet-runner');
const CFG = join(HOME, '.config', 'submitfleet-runner');
const MADE = join(DIR, 'handoffs-made.json');
const made = existsSync(MADE) ? JSON.parse(readFileSync(MADE, 'utf8')) : {};
if (process.argv[2] === '--mark') {
  made[process.argv[3]] = process.argv[4];
  writeFileSync(MADE, JSON.stringify(made, null, 2));
  process.exit(0);
}
const KEY = readFileSync(join(CFG, 'submitfleet.key'), 'utf8').trim();
const BASE = process.env.SUBMITFLEET_API ?? 'https://submitfleet.pwa.pit.world/api/v1';
const api = async (p) => {
  const r = await fetch(BASE + p, { headers: { authorization: `Bearer ${KEY}` } });
  if (!r.ok) throw new Error(`${p}: ${r.status}`);
  return r.json();
};

// What a person does, by why the agent stopped.
function steps(reason) {
  const r = String(reason || '').toLowerCase();
  if (/sso|google|github|oauth/.test(r)) return ['Sign in with Google or GitHub (the site offers nothing else)', 'Paste the listing below into the submit form and submit'];
  if (/captcha|human|turnstile|bot|cloudflare/.test(r)) return ['Pass the human check on the page', 'Paste the listing below and submit'];
  if (/identity|verification|id /.test(r)) return ['The site asks for ID or business verification: complete it, or mark this done to skip', 'Then paste the listing below and submit'];
  if (/missing_fact|required/.test(r)) return [`Supply what the form asks for that the agent did not have: ${reason}`, 'Paste the rest of the listing below and submit'];
  if (/email_domain|domain/.test(r)) return ['Sign up with an address on the product domain (e.g. hello@<domain>)', 'Paste the listing below and submit'];
  return [`The agent stopped: ${reason}`, 'Finish the submission with the listing below'];
}

const campaigns = await api('/campaigns');
const byId = Object.fromEntries((Array.isArray(campaigns) ? campaigns : campaigns.campaigns ?? []).map((c) => [c.id, c]));
for (const f of readdirSync(DIR).filter((x) => /^state-cmp_.*\.json$/.test(x))) {
  const cid = f.slice(6, -5);
  if (!byId[cid] || byId[cid].status !== 'running') continue;
  const state = JSON.parse(readFileSync(join(DIR, f), 'utf8'));
  const queue = await api(`/campaigns/${cid}/queue`);
  const live = new Map(queue.map((i) => [i.id, i]));
  for (const [id, a] of Object.entries(state.attempted)) {
    if (a.outcome !== 'needs_human' || made[id]) continue;
    const item = live.get(id);
    if (!item || item.state !== 'needs_human') continue; // someone already finished or closed it
    const kit = await api(`/submissions/${id}/kit`);
    const text = kit.fields.map((x) => `${x.label}: ${x.value}`).join('\n');
    const product = kit.product?.name ?? kit.fields.find((x) => /^(product )?name$/i.test(x.label))?.value ?? 'product';
    console.log(JSON.stringify({
      intent: id,
      campaign: cid,
      place: kit.destination.name,
      title: `Submit ${product} to ${kit.destination.name}`.slice(0, 120),
      open_url: kit.destination.submit_url,
      steps: [`Why the agent stopped: ${a.reason}`, ...steps(a.reason), 'When it is listed, mark the submission done in SubmitFleet too'],
      text,
    }));
  }
}
