#!/usr/bin/env node
// Prints the runner mailbox's recent mail so the agent can finish an email verification:
// subject, sender, and the links and codes in each body. Read-only (keeps mail unread).
//
//   sf-inbox.mjs [--minutes 20] [--from <domain or word>]
//
// Account: SF_INBOX_ACCOUNT (default riotcoder), read with the `mail` CLI.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { minutes: { type: 'string', default: '20' }, from: { type: 'string' } } });
const account = process.env.SF_INBOX_ACCOUNT || 'riotcoder';
const mail = (args) => JSON.parse(execFileSync('mail', [...args, '-a', account, '--json'], { encoding: 'utf8', maxBuffer: 32 << 20 }));
const since = Date.now() - Number(o.minutes) * 60_000;
const want = (o.from || '').toLowerCase();

const list = mail(['ls', '--limit', '25']).filter((m) => Date.parse(m.date) >= since);
const picked = list.filter((m) => !want || `${m.from} ${m.subject}`.toLowerCase().includes(want)).slice(0, 6);
if (!picked.length) {
  console.log(`No mail in the last ${o.minutes} minutes${want ? ` matching "${want}"` : ''}. Wait 20-30 seconds and run again.`);
  process.exit(0);
}
const strip = (s) => String(s || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
for (const m of picked) {
  const full = mail(['read', String(m.uid), '--keep-unread']);
  const raw = `${full.text || ''} ${full.html || ''}`;
  const links = [...new Set((raw.match(/https?:\/\/[^\s"'<>)]+/g) || []).map((u) => u.replace(/&amp;/g, '&')))]
    .filter((u) => !/\.(png|jpe?g|gif|svg|css)(\?|$)/i.test(u) && !/unsubscribe|w3\.org|schemas/i.test(u))
    .slice(0, 8);
  const text = strip(full.text || full.html).slice(0, 600);
  const codes = [...new Set(text.match(/\b[A-Z0-9]{4,8}\b/g) || [])].filter((c) => /\d/.test(c)).slice(0, 5);
  console.log(`--- ${m.date} | from: ${m.from} | subject: ${m.subject}`);
  if (codes.length) console.log(`codes: ${codes.join(' ')}`);
  for (const l of links) console.log(`link: ${l}`);
  console.log(`text: ${text}`);
}
