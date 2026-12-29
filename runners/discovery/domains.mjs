#!/usr/bin/env node
/**
 * Feeds host names into SubmitFleet's discovery queue: domain rankings, a search export, any list.
 *
 *   <lines on stdin> | node runners/discovery/domains.mjs [--source domains|seed|search] [--any] [--reversed] [--via NAME] [--dry]
 *
 * One name per line. A CSV line (rank,domain,...) or a URL works too: the first thing on the line that
 * looks like a host is taken. `--reversed` reads Common Crawl's reversed hosts (com.example.www).
 *
 * Without --any only names that read like a directory are sent, and the server applies its own,
 * stricter test again. With --any every name is queued: use it for a list somebody already vetted.
 *
 * Environment: SUBMITFLEET_URL (default https://submitfleet.pwa.pit.world), SUBMITFLEET_RUNNER_KEY.
 *
 * Recipes (each streams; nothing is stored):
 *   curl -sL https://downloads.majestic.com/majestic_million.csv | cut -d, -f3 | node runners/discovery/domains.mjs
 *   curl -sL https://tranco-list.eu/top-1m.csv.zip | funzip | node runners/discovery/domains.mjs
 *   curl -sL https://data.commoncrawl.org/projects/hyperlinkgraph/<release>/domain/<release>-domain-ranks.txt.gz \
 *     | zcat | awk '{print $5}' | node runners/discovery/domains.mjs --reversed
 */
import { createInterface } from 'node:readline';

const args = new Set(process.argv.slice(2));
const opt = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const base = (process.env.SUBMITFLEET_URL ?? 'https://submitfleet.pwa.pit.world').replace(/\/+$/, '');
const key = process.env.SUBMITFLEET_RUNNER_KEY;
const dry = args.has('--dry');
const any = args.has('--any');
const reversed = args.has('--reversed');
const source = opt('--source', 'domains');
const via = opt('--via', undefined);
if (!key && !dry) {
  console.error('SUBMITFLEET_RUNNER_KEY is not set (use --dry to only count)');
  process.exit(2);
}

/** A loose first cut, so a hundred million names are not all sent: the server decides. */
const MAYBE = /(direct|listing|tool|launch|hunt|startup|saas|showcase|awesome|alternat|catalog|collect|finder|hub|index|submit|backlink|bookmark|gpt|indie|maker|mcp|agent|dir|listed|featured|product|stack|nocode|opensource|beta)/;
const HOST = /(?:^|[\s,;"'/])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?=$|[\s,;"'/:?#])/i;

let seen = 0;
let sent = 0;
let added = 0;
let batch = [];

async function flush() {
  if (!batch.length) return;
  const hosts = batch;
  batch = [];
  sent += hosts.length;
  if (dry) return;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`${base}/worker/v1/discovery/hosts`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ hosts, source, any, via }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      added += (await r.json()).added;
      break;
    } catch (e) {
      if (attempt >= 5) throw e;
      console.error(`retry ${attempt}: ${e.message}`);
      await new Promise((res) => setTimeout(res, attempt * 5000));
    }
  }
  console.error(`${seen} read, ${sent} sent, ${added} new`);
  // The server reads each batch into its one database; give the site room between them.
  await new Promise((res) => setTimeout(res, 500));
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  seen++;
  let host = HOST.exec(line.trim().toLowerCase())?.[1];
  if (!host) continue;
  if (reversed) host = host.split('.').reverse().join('.');
  host = host.replace(/^www\./, '');
  if (!any && !MAYBE.test(host.slice(0, host.lastIndexOf('.')))) continue;
  batch.push(host);
  if (batch.length >= 10_000) await flush();
}
await flush();
console.log(JSON.stringify({ read: seen, sent, added }));
