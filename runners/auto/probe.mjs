// What the engine would do on real directories, without sending anything: node probe.mjs URL...
// Runs in a local TronBrowser. C0MPUTE_API_KEY adds the model for fields the labels do not settle.
import { ai } from './ai.mjs';
import { local } from './browser.mjs';
import { submit } from './engine.mjs';
const browser = local('autoprobe');
const facts = { name: 'hqdesign', url: 'https://hqdesign.pwa.pit.world/', tagline: 'Design web pages in code from a style prompt', short_description: 'hqdesign designs web pages in code from a style prompt.', description: 'hqdesign designs web pages in code. Pick one of 18 style prompts or rewrite it, give it a brief, and a model writes the page on real CSS.', categories: 'design tools, developer tools, ai', 'fact.founder': 'Anthony Ettinger', 'fact.company': 'Profullstack, Inc.', logo: 'x' };
for (const url of process.argv.slice(2)) {
  const t = Date.now();
  const r = await Promise.race([submit({ browser, url, facts, dry: true, about: 'hqdesign: design web pages in code. Categories: design tools, developer tools, ai', ask: process.env.C0MPUTE_API_KEY ? ai({ key: process.env.C0MPUTE_API_KEY, timeoutMs: 45_000 }) : async () => new Map(), mail: async () => null, settleMs: 1200, pictures: { logo: { name: 'l.png', type: 'image/png', base64: 'iVBORw0KGgo=' }, shot: { name: 's.png', type: 'image/png', base64: 'iVBORw0KGgo=' } }, log: process.env.V ? console.log : undefined, account: { email: 'go-0@in.submitfleet.com', username: 'go0', password: 'x', known: false } }).catch((e) => ({ status: 'threw', reason: e.message.slice(0, 140) })), new Promise((s) => setTimeout(() => s({ status: 'timeout' }), 110_000))]);
  console.log(`${r.status.padEnd(11)} ${url} ${Math.round((Date.now() - t) / 1000)}s ${r.reason ?? ''}${r.map ? `\n            ${r.map.join(' | ')}` : ''}`);
  if (process.env.V && r.evidence) console.log(`            ${JSON.stringify(r.evidence).slice(0, 900)}`);
}
process.exit(0);
