#!/usr/bin/env node
// Puts a directory's own badge on the product's home page, for the agent filling that directory's form:
//   sf-badge.mjs --link <where the badge links> --image <the badge image> [--data name=value]...
// The submission is fixed by the runner ($SF_SUBMISSION), and SubmitFleet accepts only a link and an
// image on that directory's own domain, so a page cannot talk the agent into linking to anything else.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
const { values: o } = parseArgs({ options: { link: { type: 'string' }, image: { type: 'string' }, data: { type: 'string', multiple: true, default: [] } } });
const id = process.env.SF_SUBMISSION;
if (!id || !o.link || !o.image) { console.log('Give --link and --image, exactly as in the badge code.'); process.exit(1); }
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const data = o.data.map((d) => { const i = d.indexOf('='); return i < 0 ? ` ${d}` : ` ${d.slice(0, i)}="${esc(d.slice(i + 1))}"`; }).filter((d) => /^ data-/.test(d)).join('');
const key = readFileSync(join(homedir(), '.config', 'submitfleet-runner', 'submitfleet.key'), 'utf8').trim();
const r = await fetch(`${process.env.SUBMITFLEET_API ?? 'https://submitfleet.pwa.pit.world/api/v1'}/submissions/${id}/badge`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ html: `<a href="${esc(o.link)}"${data}><img src="${esc(o.image)}"></a>` }) });
const j = await r.json().catch(() => ({}));
console.log(r.ok ? 'Saved. The badge will be on the home page within about 30 minutes; it is not there yet. Do not wait for it.' : `Not saved: ${j.message ?? r.status}`);
