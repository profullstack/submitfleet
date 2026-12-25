#!/usr/bin/env node
// A desktop reached only by its screen: a small VNC (RFB 3.8) client, and an MCP server on top of it
// so an agent can look at the screen, click and type. No agent, key or token is installed on the
// desktop, which is what a rented c0mpute VM wants: it is thrown away afterwards.
//
//   VNC_PASSWORD=... node vnc-desktop.mjs --port 5911 mcp            MCP server on stdio
//   VNC_PASSWORD=... node vnc-desktop.mjs --port 5911 shot out.png
//   VNC_PASSWORD=... node vnc-desktop.mjs --port 5911 type 'text' | key ctrl+l | click 100 200 | open URL
import { createCipheriv, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEYS = {
  enter: 0xff0d, return: 0xff0d, tab: 0xff09, escape: 0xff1b, esc: 0xff1b, backspace: 0xff08, delete: 0xffff, space: 0x20,
  up: 0xff52, down: 0xff54, left: 0xff51, right: 0xff53, home: 0xff50, end: 0xff57, pageup: 0xff55, pagedown: 0xff56,
  shift: 0xffe1, ctrl: 0xffe3, control: 0xffe3, alt: 0xffe9, super: 0xffeb,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 0xffbe + i])),
};
const SHIFTED = '~!@#$%^&*()_+{}|:"<>?ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PLAIN = { '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u00a0': ' ', '\u2022': '-', '\t': '\t' };
/** What a US keyboard can type. Accents are dropped to their letter; anything else left over is removed. */
export const typeable = (text) =>
  [...String(text)].map((c) => PLAIN[c] ?? c).join('').normalize('NFKD').replace(/[^\x20-\x7e\n\t]/g, '');

export function png(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

export class Vnc {
  #sock; #buf = Buffer.alloc(0); #want = null; #dead = null; #pos = [0, 0]; #waiters = []; #updated = 0; #receiving = false; #asked = false;

  static async open({ host = '127.0.0.1', port, password }) {
    const v = new Vnc();
    await v.#start(host, port, password);
    return v;
  }
  get closed() { return this.#dead; }

  #read(n) {
    if (this.#dead) return Promise.reject(this.#dead);
    return new Promise((resolve, reject) => { this.#want = { n, resolve, reject }; this.#pump(); });
  }
  #pump() {
    const w = this.#want;
    if (!w) return;
    if (this.#buf.length >= w.n) {
      this.#want = null;
      const out = this.#buf.subarray(0, w.n);
      this.#buf = this.#buf.subarray(w.n);
      w.resolve(out);
    } else if (this.#dead) { this.#want = null; w.reject(this.#dead); }
  }

  async #start(host, port, password) {
    this.#sock = connect({ host, port });
    this.#sock.setNoDelay(true);
    let chunks = [], have = 0;
    this.#sock.on('data', (d) => {
      chunks.push(d); have += d.length;
      // Join only when a read can be served: a frame is 4 MB in small pieces.
      if (!this.#want || this.#buf.length + have >= this.#want.n) { this.#buf = Buffer.concat([this.#buf, ...chunks]); chunks = []; have = 0; this.#pump(); }
    });
    const die = (why) => { this.#dead ??= new Error(`desktop_unavailable: ${why}`); this.#pump(); for (const w of this.#waiters.splice(0)) w.reject(this.#dead); };
    this.#sock.on('error', (e) => die(e.message));
    this.#sock.on('close', () => die('the screen connection closed'));
    const timer = setTimeout(() => this.#sock.destroy(new Error('no answer from the screen server')), 20_000);
    await this.#read(12);
    this.#sock.write('RFB 003.008\n');
    const types = [...(await this.#read((await this.#read(1))[0]))];
    if (types.includes(2)) {
      this.#sock.write(Buffer.from([2]));
      const challenge = Buffer.from(await this.#read(16));
      // VNC auth: DES with the first 8 characters, each byte's bits reversed.
      const key = Buffer.alloc(8);
      Buffer.from(String(password ?? ''), 'latin1').copy(key, 0, 0, 8);
      for (let i = 0; i < 8; i++) key[i] = parseInt(key[i].toString(2).padStart(8, '0').split('').reverse().join(''), 2);
      const c = createCipheriv('des-ede3-ecb', Buffer.concat([key, key, key]), null).setAutoPadding(false);
      this.#sock.write(Buffer.concat([c.update(challenge), c.final()]));
    } else if (types.includes(1)) this.#sock.write(Buffer.from([1]));
    else throw new Error('desktop_unavailable: no supported sign-in on the screen server');
    if ((await this.#read(4)).readUInt32BE(0) !== 0) throw new Error('desktop_unavailable: the screen password was refused');
    this.#sock.write(Buffer.from([1]));
    const init = await this.#read(24);
    this.width = init.readUInt16BE(0);
    this.height = init.readUInt16BE(2);
    await this.#read(init.readUInt32BE(20));
    // 16-bit colour (half the bytes of 32, and text reads the same), raw rectangles only (+ size changes).
    this.#sock.write(Buffer.from([0, 0, 0, 0, 16, 16, 0, 1, 0, 31, 0, 63, 0, 31, 11, 5, 0, 0, 0, 0]));
    const enc = Buffer.alloc(12);
    enc.set([2, 0, 0, 2]);
    enc.writeInt32BE(0, 4);
    enc.writeInt32BE(-223, 8);
    this.#sock.write(enc);
    this.fb = Buffer.alloc(this.width * this.height * 3);
    clearTimeout(timer);
    this.#ask(false);
    this.#loop().catch((e) => die(e.message.replace('desktop_unavailable: ', '')));
  }

  async #loop() {
    for (;;) {
      const type = (await this.#read(1))[0];
      if (type === 0) {
        this.#receiving = true;
        const n = (await this.#read(3)).readUInt16BE(1);
        for (let i = 0; i < n; i++) {
          const r = await this.#read(12);
          const [x, y, w, h, e] = [r.readUInt16BE(0), r.readUInt16BE(2), r.readUInt16BE(4), r.readUInt16BE(6), r.readInt32BE(8)];
          if (e === -223) { this.width = w; this.height = h; this.fb = Buffer.alloc(w * h * 3); continue; }
          if (e !== 0) throw new Error(`unexpected screen encoding ${e}`);
          const px = await this.#read(w * h * 2);
          for (let row = 0; row < h; row++) {
            let o = ((y + row) * this.width + x) * 3, s = row * w * 2;
            for (let col = 0; col < w; col++, s += 2, o += 3) {
              const v = px[s] | (px[s + 1] << 8);
              this.fb[o] = ((v >> 11) * 527 + 23) >> 6;
              this.fb[o + 1] = (((v >> 5) & 63) * 259 + 33) >> 6;
              this.fb[o + 2] = ((v & 31) * 527 + 23) >> 6;
            }
          }
        }
        this.#receiving = false;
        this.#updated = Date.now();
        this.#asked = false;
        for (const w of this.#waiters.splice(0)) w.resolve();
      } else if (type === 1) await this.#read((await this.#read(5)).readUInt16BE(3) * 6);
      else if (type === 3) await this.#read((await this.#read(7)).readUInt32BE(3));
      else if (type !== 2) throw new Error(`unexpected screen message ${type}`);
    }
  }

  #ask(incremental) {
    this.#asked = true;
    const req = Buffer.alloc(10);
    req[0] = 3;
    req[1] = incremental ? 1 : 0;
    req.writeUInt16BE(this.width, 6);
    req.writeUInt16BE(this.height, 8);
    this.#sock.write(req);
  }

  /**
   * The screen as it is now. The whole picture is fetched once, when connecting; after that only what
   * changed, because a home connection takes most of a minute to upload a full raw frame.
   */
  async screenshot() {
    if (this.#dead) throw this.#dead;
    if (!this.#updated) {
      let t;
      const first = new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
      await Promise.race([first, new Promise((_, no) => (t = setTimeout(() => no(new Error('desktop_unavailable: no picture from the screen server')), 120_000)))]).finally(() => clearTimeout(t));
    }
    // Changes are asked for only now, never streamed: a page with an animation would otherwise fill the
    // host's upload all day. The first answer may be one owed since the last look, so ask until quiet.
    for (let frame = 0; frame < 4 && !this.#dead; frame++) {
      const before = this.#updated;
      if (!this.#asked) this.#ask(true);
      const quiet = Date.now() + 900;
      while (!this.#dead && this.#updated === before && (this.#receiving || Date.now() < quiet)) await sleep(30);
      if (this.#updated === before) break;
    }
    if (this.#dead) throw this.#dead;
    return png(this.fb, this.width, this.height);
  }

  /** Key events in one packet, so a stalled connection cannot leave a key held down (and repeating). */
  #keys(...events) {
    if (this.#dead) throw this.#dead;
    this.#sock.write(Buffer.concat(events.map(([sym, down]) => {
      const b = Buffer.alloc(8);
      b[0] = 4;
      b[1] = down ? 1 : 0;
      b.writeUInt32BE(sym, 4);
      return b;
    })));
  }
  #pointer(x, y, mask) {
    if (this.#dead) throw this.#dead;
    this.#pos = [Math.max(0, Math.min(this.width - 1, Math.round(x))), Math.max(0, Math.min(this.height - 1, Math.round(y)))];
    const b = Buffer.alloc(6);
    b[0] = 5;
    b[1] = mask;
    b.writeUInt16BE(this.#pos[0], 2);
    b.writeUInt16BE(this.#pos[1], 4);
    this.#sock.write(b);
  }

  async type(text) {
    const s = typeable(text);
    // Paced: the desktop's keyboard queue holds 16 events, and keys that overflow it are lost.
    for (const c of s) {
      const sym = c === '\n' ? KEYS.enter : c === '\t' ? KEYS.tab : c.charCodeAt(0);
      const shift = SHIFTED.includes(c);
      const tap = [[sym, true], [sym, false]];
      this.#keys(...(shift ? [[KEYS.shift, true], ...tap, [KEYS.shift, false]] : tap));
      await sleep(40);
    }
    return s;
  }
  async key(combo) {
    const syms = String(combo).toLowerCase().split('+').map((k) => k.trim()).map((k) => KEYS[k] ?? (k.length === 1 ? k.charCodeAt(0) : null));
    if (syms.some((k) => k === null)) throw new Error(`unknown key in "${combo}"`);
    this.#keys(...syms.map((k) => [k, true]), ...syms.toReversed().map((k) => [k, false]));
    await sleep(60);
  }
  async click(x, y, { button = 'left', count = 1 } = {}) {
    const mask = { left: 1, middle: 2, right: 4 }[button] ?? 1;
    this.#pointer(x, y, 0);
    await sleep(60);
    for (let i = 0; i < count; i++) { this.#pointer(x, y, mask); await sleep(50); this.#pointer(x, y, 0); await sleep(70); }
  }
  async drag(x1, y1, x2, y2) {
    this.#pointer(x1, y1, 0); await sleep(50); this.#pointer(x1, y1, 1); await sleep(80);
    for (let i = 1; i <= 10; i++) { this.#pointer(x1 + ((x2 - x1) * i) / 10, y1 + ((y2 - y1) * i) / 10, 1); await sleep(20); }
    this.#pointer(x2, y2, 0);
  }
  async scroll(x, y, amount) {
    const mask = amount < 0 ? 8 : 16;
    this.#pointer(x, y, 0);
    for (let i = 0; i < Math.min(40, Math.abs(Math.round(amount))); i++) { this.#pointer(x, y, mask); await sleep(12); this.#pointer(x, y, 0); await sleep(18); }
  }
  /** Go to an address in the browser window that has the focus. */
  async openUrl(url) {
    await this.key('escape');
    await this.key('ctrl+l');
    await sleep(250);
    await this.type(url);
    // The address bar may complete to a longer known address: drop what it added.
    await this.key('delete');
    await this.key('enter');
  }
  close() { this.#sock?.destroy(); }
}

// ── MCP ──────────────────────────────────────────────────────────────────────
const n = (description) => ({ type: 'number', description });
const s = (description) => ({ type: 'string', description });
const TOOLS = [
  ['screenshot', 'Look at the desktop. Coordinates in every other tool are pixels of this picture.', {}, []],
  ['click', 'Click at x,y. Returns the screen afterwards.', { x: n('px'), y: n('px'), button: { type: 'string', enum: ['left', 'right', 'middle'] }, count: n('2 = double click, 3 = select the line') }, ['x', 'y']],
  ['type', 'Type text where the focus is (click the field first). Newlines press Enter. Set replace to clear the field first.', { text: s('text'), replace: { type: 'boolean' } }, ['text']],
  ['fill', 'Click a field at x,y, replace what is in it with text. Returns the screen afterwards.', { x: n('px'), y: n('px'), text: s('text') }, ['x', 'y', 'text']],
  ['key', 'Press a key or combination: enter, tab, escape, ctrl+a, shift+tab, pagedown, ...', { key: s('key') }, ['key']],
  ['scroll', 'Scroll at x,y. Positive goes down; 5 is about half a screen. Returns the screen afterwards.', { x: n('px'), y: n('px'), amount: n('wheel steps') }, ['x', 'y', 'amount']],
  ['drag', 'Drag from x1,y1 to x2,y2.', { x1: n('px'), y1: n('px'), x2: n('px'), y2: n('px') }, ['x1', 'y1', 'x2', 'y2']],
  ['open_url', 'Go to an address in the open browser window. Returns the screen once it had time to load.', { url: s('http(s) address') }, ['url']],
  ['wait', 'Wait up to 15 seconds, then return the screen.', { seconds: n('seconds') }, ['seconds']],
].map(([name, description, properties, required]) => ({ name, description, inputSchema: { type: 'object', properties, required } }));

/** Answers one JSON-RPC message; null for a notification. Calls run one at a time: one hand on the mouse. */
export function mcpHandler(getVnc) {
  const run = async (name, a) => {
    const v = await getVnc();
    const look = async (ms) => { await sleep(ms); return { content: [{ type: 'image', data: (await v.screenshot()).toString('base64'), mimeType: 'image/png' }] }; };
    const ok = (text) => ({ content: [{ type: 'text', text }] });
    switch (name) {
      case 'screenshot': return look(0);
      case 'click': await v.click(a.x, a.y, a); return look(900);
      case 'type': if (a.replace) { await v.key('ctrl+a'); await sleep(50); await v.key('delete'); } return ok(`typed ${(await v.type(a.text)).length} characters`);
      case 'fill': await v.click(a.x, a.y); await sleep(150); await v.key('ctrl+a'); await sleep(50); await v.key('delete'); await v.type(a.text); return look(400);
      case 'key': await v.key(a.key); return look(600);
      case 'scroll': await v.scroll(a.x, a.y, a.amount); return look(500);
      case 'drag': await v.drag(a.x1, a.y1, a.x2, a.y2); return look(500);
      case 'open_url':
        if (!/^https?:\/\//i.test(a.url)) throw new Error('only http and https addresses');
        await v.openUrl(a.url);
        return look(5000);
      case 'wait': return look(Math.min(15, Math.max(0, Number(a.seconds) || 1)) * 1000);
      default: throw new Error(`unknown tool ${name}`);
    }
  };
  let queue = Promise.resolve();
  return async (m) => {
    if (m?.id === undefined) return null;
    const reply = (body) => ({ jsonrpc: '2.0', id: m.id, ...body });
    if (m.method === 'initialize') return reply({ result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'desktop', version: '1.0.0' } } });
    if (m.method === 'ping') return reply({ result: {} });
    if (m.method === 'tools/list') return reply({ result: { tools: TOOLS } });
    if (m.method !== 'tools/call') return reply({ error: { code: -32601, message: 'method not found' } });
    const done = queue.then(() => run(m.params.name, m.params.arguments ?? {})).then((result) => reply({ result }), (e) => reply({ result: { isError: true, content: [{ type: 'text', text: e.message }] } }));
    queue = done;
    return done;
  };
}

/** The same over HTTP on this machine's loopback, behind a random token, so one screen connection outlives each agent. */
export async function mcpHttp(getVnc) {
  const handle = mcpHandler(getVnc);
  const token = randomBytes(24).toString('base64url');
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
    if (req.method !== 'POST') return res.writeHead(405).end();
    const parts = [];
    for await (const c of req) parts.push(c);
    let m;
    try { m = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return res.writeHead(400).end(); }
    const out = await handle(m);
    if (!out) return res.writeHead(202).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref();
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, token };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const p = args.indexOf('--port');
  const port = p >= 0 ? Number(args.splice(p, 2)[1]) : 5901;
  const [cmd, ...rest] = args;
  let v = null;
  const get = async () => (v && !v.closed ? v : (v = await Vnc.open({ port, password: process.env.VNC_PASSWORD })));
  if (cmd === 'mcp') {
    const handle = mcpHandler(get);
    createInterface({ input: process.stdin })
      .on('line', async (line) => {
        let m;
        try { m = JSON.parse(line); } catch { return; }
        const out = await handle(m);
        if (out) process.stdout.write(JSON.stringify(out) + '\n');
      })
      .on('close', () => process.exit(0));
  } else {
    await get();
    if (cmd === 'shot') writeFileSync(rest[0], await v.screenshot());
    else if (cmd === 'type') await v.type(rest.join(' '));
    else if (cmd === 'key') await v.key(rest[0]);
    else if (cmd === 'click') await v.click(Number(rest[0]), Number(rest[1]));
    else if (cmd === 'open') await v.openUrl(rest[0]);
    else throw new Error('usage: vnc-desktop.mjs --port N mcp|shot FILE|type TEXT|key COMBO|click X Y|open URL');
    await sleep(200);
    v.close();
  }
}
