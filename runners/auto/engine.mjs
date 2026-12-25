// Files one product on one directory: read the page, fill what is asked from the approved facts, send
// it, and believe only what the directory then says. Every way it can end is a status and a reason.
import { complaints, confirmation, factFor, freeWay, isPaidButton, kind, mainFields, OPTIONS, ownPage, READ, submitButton, wayIn } from './page.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (f) => `${f.type}|${(f.label || f.hint || f.name).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80)}`;
const PLACEHOLDER = /^(select|choose|pick|please|--|—|none|all\b|\.\.\.)/i;

/**
 * @param {{ browser: any, url: string, facts: Record<string,string>, about: string, ask: Function, mail: (o: {since: number, host: string}) => Promise<{links: string[], codes: string[]} | null>,
 *   account: {email: string, username: string, password: string, known: boolean}, recipe?: any, logo?: () => Promise<{name: string, type: string, base64: string} | null>, settleMs?: number, log?: Function }} o
 */
export async function submit(o) {
  const { browser: b, facts, account } = o;
  const log = o.log ?? (() => {});
  const settle = o.settleMs ?? 2500;
  const [first, ...rest] = (facts['fact.founder'] ?? '').trim().split(/\s+/);
  const values = { ...facts, 'founder.first': first, 'founder.last': rest.join(' '), 'account.email': account.email, 'account.username': account.username, 'account.password': account.password };
  // The product's public contact is the customer's; accounts and verification mail use the mailbox.
  const learned = { ...(o.recipe?.map ?? {}) };
  const seen = new Set();
  const host = new URL(o.url).hostname.replace(/^www\./, '');
  const end = (status, reason, extra = {}) => ({ status, reason, recipe: Object.keys(learned).length ? { v: 1, map: learned } : null, usedAccount, ...extra });
  let signedIn = false, imported = 0;
  let usedAccount = account.known, triedSignup = false, triedLogin = false, sent = 0, mailChecks = 0;

  const read = async () => {
    let p = await b.eval(READ);
    // A page still drawing itself has nothing to act on yet.
    for (let i = 0; i < 4 && !p.fields.length && p.buttons.length < 3 && p.text.length < 400; i++) { await sleep(settle); p = await b.eval(READ); }
    return p;
  };

  /** Fills every field that has an answer. Returns what was filled and which required ones have none. */
  const fill = async (page) => {
    const p = { ...page, fields: mainFields(page) };
    const plan = new Map(), open = [];
    // A made-up dropdown has to be opened to know what it offers.
    for (const f of p.fields.filter((x) => x.type === 'combo' && (PLACEHOLDER.test(x.value) || !x.value || x.required)).slice(0, 4)) {
      try {
        await b.click(f.n);
        await sleep(settle / 2);
        const list = await b.eval(OPTIONS);
        if (!list.length) { await b.press('Escape').catch(() => {}); continue; }
        const known = learned[keyOf(f)]?.option;
        const asked = { ...f, options: list.map((x) => x.text) };
        const option = asked.options.includes(known) ? known : (await o.ask(o.about, [asked], ['name'])).get(f.n)?.option;
        if (option) { await b.click(list.find((x) => x.text === option).n); learned[keyOf(f)] = { option }; } else await b.press('Escape').catch(() => {});
        await sleep(settle / 3);
      } catch (e) { log(`dropdown ${f.label}: ${e.message}`); }
    }
    for (const f of p.fields) {
      if (f.type === 'combo') continue;
      if (f.type === 'radio' || f.type === 'checkbox') continue;
      const known = learned[keyOf(f)];
      const fact = known?.fact ?? (f.options ? null : factFor(f));
      if (known?.option && f.options?.includes(known.option)) plan.set(f.n, { option: known.option });
      else if (fact && values[fact]) plan.set(f.n, { fact });
      else if (f.options ? !f.value || PLACEHOLDER.test(f.value) || f.required : f.required && !f.value) open.push(f);
      else if (!fact && !f.value && ['textarea', 'editor'].includes(f.type)) open.push(f);
    }
    if (open.length) {
      const facts_ = Object.keys(values).filter((k) => values[k] && !k.startsWith('account.') && k !== 'logo');
      for (const [n, a] of await o.ask(o.about, open, facts_)) plan.set(n, a);
    }
    const filled = [], missing = [];
    for (const f of p.fields) {
      const a = plan.get(f.n);
      if (!a) {
        if (f.required && !f.value && !['radio', 'checkbox', 'combo'].includes(f.type)) missing.push(f.label || f.hint || f.name);
        continue;
      }
      try {
        if (f.type === 'file') {
          const img = a.fact === 'logo' ? await o.logo?.() : null;
          if (img) await b.eval(UPLOAD(f.n, img));
          else if (f.required) missing.push(f.label || 'a file');
          continue;
        }
        if (a.option) await b.select(f.n, a.option);
        else {
          let v = values[a.fact];
          if (f.max && v.length > f.max) v = f.max < 40 && !/name/.test(a.fact) ? '' : cut(v, f.max);
          if (!v) { if (f.required) missing.push(f.label || f.name); continue; }
          await b.fill(f.n, v);
        }
        filled.push(f.n);
        if (!String(a.fact ?? '').startsWith('account.')) learned[keyOf(f)] = a;
      } catch (e) {
        if (e.name === 'BrowserGone' || e.constructor.name === 'BrowserGone') throw e;
        log(`could not fill ${f.label || f.name}: ${e.message}`);
        if (f.required) missing.push(f.label || f.name);
      }
    }
    // Boxes: the free plan, and agreements the form will not go without. Never a newsletter.
    for (const f of p.fields.filter((x) => x.type === 'radio' && !x.value)) if (/free|\$0\b|basic/i.test(`${f.label} ${f.option}`) && !/\$[1-9]/.test(f.label)) await b.check(f.n).catch(() => {});
    for (const f of p.fields.filter((x) => x.type === 'checkbox' && !x.value)) if (/agree|accept|terms|policy|guideline|confirm|i am (the|an|authorized)|own(er)? of/i.test(f.label) && !/newsletter|marketing|updates|offers|promot/i.test(f.label)) await b.check(f.n).catch(() => {});
    // Many forms only enable their button once they are filled in, so it is looked for now.
    let now = await b.eval(READ);
    const keys = new Set(filled.map((n) => keyOf(p.fields.find((f) => f.n === n))));
    const find = () => submitButton(now, now.fields.filter((f) => keys.has(keyOf(f))).map((f) => f.n));
    let go = find();
    for (let i = 0; i < 3 && filled.length && !go; i++) { await sleep(settle); now = await b.eval(READ); go = find(); }
    return { filled, missing, go, now };
  };

  // dry: say what would be sent, and send nothing (probe.mjs).
  const stop = (what, p, filled, go) => ({ status: 'dry', reason: `${what}: would press "${go?.text ?? 'nothing'}"`, map: filled.map((n) => { const f = p.fields.find((x) => x.n === n); return `${(f.label || f.hint || f.name).slice(0, 40)} <- ${learned[keyOf(f)]?.fact ?? learned[keyOf(f)]?.option ?? factFor(f)}`; }) });
  // Until something is pressed a lost browser costs nothing, and the submission can be tried again.
  const click = async (btn, p) => { o.onAct?.(); seen.add(`${p.url}|${btn.text}`); await b.click(btn.n); await sleep(settle * 1.6); };

  /** Opens the link, or types the code, that the directory mailed. */
  const verify = async (since) => {
    for (let i = 0; i < 8; i++) {
      const m = await o.mail({ since, host });
      if (m) {
        const p = await read();
        if (kind(p) === 'code' && m.codes.length) {
          const boxes = p.fields.filter((f) => f.max === 1);
          if (boxes.length >= 4) for (const [k, box] of boxes.entries()) await b.fill(box.n, m.codes[0][k] ?? '');
          else await b.fill((p.fields.find((f) => /code|otp|digit/i.test(`${f.label}${f.hint}${f.name}`)) ?? p.fields[0]).n, m.codes[0]);
          const go = submitButton(p, [p.fields[0].n]);
          if (go) await click(go, p);
          return true;
        }
        if (m.links.length) { await b.goto(m.links[0]); await sleep(settle * 1.5); return true; }
      }
      await sleep(settle * 4);
    }
    return false;
  };

  /** Sent, and the directory has a page for the product: finish the free way if it offers plans, then check the page is public. */
  const made = async (before, q) => {
    const page = ownPage(before, q, facts.name);
    if (!page) return null;
    const free = freeWay(q, seen);
    if (free) await click(free, q);
    const after = await read();
    const said = confirmation(before, after);
    await b.goto(page);
    await sleep(settle);
    const shown = await read();
    if (!ownPage(before, shown, facts.name) && !said) return null;
    return end('submitted', null, { confirmation: said ?? `Page made for the product: ${shown.title}`.slice(0, 280), listing_url: page, outlook: 'works' });
  };

  let lastForm = null;
  await b.goto(o.url);
  await sleep(settle);
  for (let step = 0; step < 14; step++) {
    const p = await read();
    const k = kind(p);
    log(`${step} ${k} ${p.url} fields=${p.fields.length} buttons=${p.buttons.length}`);
    if (k === 'payment') return end('skipped', 'only paid listings', { outlook: 'paid' });
    if (k === 'challenge') {
      if (step < 2) { await sleep(settle * 3); if (kind(await read()) !== 'challenge') continue; }
      return end('needs_human', 'the site asks to prove a person is there', { outlook: 'captcha' });
    }
    if (k === 'blocked') return end('failed', 'the site refused our browser', { outlook: 'blocked' });
    if (k === 'sso') return end('needs_human', 'only signs in with Google, GitHub or similar', { outlook: 'sso' });

    if (k === 'signup' || k === 'login' || k === 'email_login' || k === 'code') {
      if (signedIn && k !== 'code') return end('needs_human', 'the site signed us out again', { outlook: 'unclear' });
      if (p.captcha) return end('needs_human', 'CAPTCHA on sign-up', { outlook: 'captcha' });
      if (k === 'login' && !account.known && !triedSignup) {
        const join = p.buttons.find((x) => /sign ?up|create|register|join/i.test(x.text) && !seen.has(`${p.url}|${x.text}`));
        if (join) { await click(join, p); continue; }
      }
      if ((k === 'signup' && triedSignup) || (k === 'login' && triedLogin) || mailChecks > 2) return end('needs_human', 'could not finish signing in', { outlook: 'unclear' });
      const since = Date.now() - 5000;
      if (k !== 'code') {
        const { filled, missing, go } = await fill(p);
        if (missing.length || !filled.length || !go) return end('needs_human', missing.length ? `sign-up asks for: ${missing.slice(0, 3).join(', ')}` : 'could not fill the sign-up form', { outlook: 'unclear' });
        if (o.dry) return stop(k, p, filled, go);
        if (k === 'signup') triedSignup = true; else triedLogin = true;
        await click(go, p);
        usedAccount = true;
        const q = await read();
        if (q.captcha) return end('needs_human', 'CAPTCHA on sign-up', { outlook: 'captcha' });
        // An account that is there already and is not ours is left alone: its password is never reset.
        if (complaints(p, q).some((c) => /already (exists|registered|taken|in use)/i.test(c))) return end('needs_human', 'an account with this address already exists there', { outlook: 'unclear' });
        const asked = /check your (e-?mail|inbox)|verif(y|ication)|confirm your e-?mail|magic link|we('ve| have)? sent|enter the code|one-time/i.test(q.text.replace(p.text, '')) || kind(q) === 'code' || k === 'email_login';
        if (asked) { mailChecks++; if (!(await verify(since))) return end('needs_human', 'the verification email did not arrive', { outlook: 'unclear' }); }
      } else { mailChecks++; if (!(await verify(since - 60_000))) return end('needs_human', 'the verification email did not arrive', { outlook: 'unclear' }); }
      // Signed in: go to the form itself rather than wherever sign-in landed. Links tried before may lead there now.
      signedIn = true;
      seen.clear();
      if (kind(await read()) !== 'product_form') { await b.goto(o.url); await sleep(settle); }
      continue;
    }

    if (k === 'product_form') {
      if (p.captcha) return end('needs_human', 'CAPTCHA on the form', { outlook: 'captcha' });
      const { filled, missing, go, now: before } = await fill(p);
      if (missing.length) return end('needs_human', `the form asks for: ${missing.slice(0, 4).join(', ')}`);
      if (!go) return end(p.buttons.some((x) => isPaidButton(x.text)) ? 'skipped' : 'needs_human', p.buttons.some((x) => isPaidButton(x.text)) ? 'only paid listings' : 'no way to send the form', { outlook: p.buttons.some((x) => isPaidButton(x.text)) ? 'paid' : 'unclear' });
      if (o.dry) return stop('form', p, filled, go);
      // Only an address to read the product from: a first step, not the submission.
      const facts_ = new Set(p.fields.filter((f) => filled.includes(f.n)).map((f) => learned[keyOf(f)]?.fact ?? factFor(f)));
      if (facts_.size === 1 && facts_.has('url') && !p.fields.some((f) => ['textarea', 'editor'].includes(f.type)) && ++imported <= 2) {
        await click(go, p);
        for (let i = 0; i < 8; i++) { const q = await b.eval(READ); if (q.url !== p.url || q.fields.length > p.fields.length || confirmation(before, q)) break; await sleep(settle * 2); }
        const q = await read();
        const said = confirmation(before, q);
        if (said) return end('submitted', null, { confirmation: said, listing_url: q.url !== p.url ? q.url : null, outlook: 'works' });
        if (complaints(before, q).length) return end('needs_human', `the form refused it: ${complaints(before, q).join('; ')}`.slice(0, 280));
        continue;
      }
      if (++sent > 4) return end('unconfirmed', 'the form kept asking for more');
      const since = Date.now() - 5000;
      await click(go, p);
      let q = await read();
      for (let i = 0; i < 3 && !confirmation(before, q) && q.url === p.url && !complaints(before, q).length; i++) { await sleep(settle); q = await read(); }
      lastForm = before;
      const own = await made(before, q);
      if (own) return own;
      const said = confirmation(before, q);
      if (said && !/check your (e-?mail|inbox)/i.test(q.text.replace(before.text, ''))) return end('submitted', null, { confirmation: said, listing_url: q.url !== p.url ? q.url : null, outlook: 'works' });
      if (said) { await verify(since); return end('submitted', null, { confirmation: said, listing_url: null, outlook: 'works' }); }
      if (q.captcha) return end('needs_human', 'CAPTCHA on the form', { outlook: 'captcha' });
      const why = complaints(before, q);
      if (why.length) return end('needs_human', `the form refused it: ${why.join('; ')}`.slice(0, 280));
      const next = kind(q);
      if (next === 'payment') return end('skipped', 'only paid listings', { outlook: 'paid' });
      // Another step, a sign-in, or nothing at all. Nothing at all may still have sent it: never again.
      if (q.url === p.url && JSON.stringify(q.fields.map(keyOf)) === JSON.stringify(p.fields.map(keyOf))) return end('unconfirmed', 'the form was sent, but the site said nothing');
      continue;
    }

    if (sent) {
      const own = lastForm && (await made(lastForm, p));
      if (own) return own;
      const said = lastForm && confirmation(lastForm, p);
      if (said) return end('submitted', null, { confirmation: said, listing_url: null, outlook: 'works' });
      const free = freeWay(p, seen);
      if (free) { await click(free, p); continue; }
      return end('unconfirmed', 'the form was sent, but the site did not confirm it');
    }
    const way = wayIn(p, seen, signedIn);
    if (!way) return end('needs_human', p.captcha ? 'CAPTCHA' : 'no submission form found', { outlook: p.captcha ? 'captcha' : 'no_form' });
    await click(way, p);
  }
  return end(sent ? 'unconfirmed' : 'needs_human', 'too many steps', { outlook: 'unclear' });
}

function cut(v, max) {
  if (v.length <= max) return v;
  const s = v.slice(0, max - 1);
  return `${s.slice(0, s.lastIndexOf(' ') > max * 0.6 ? s.lastIndexOf(' ') : undefined).replace(/[,;:.\s]+$/, '')}…`;
}
const UPLOAD = (n, img) => `(() => {
  const e = document.querySelector('[data-sf="${Number(n)}"]'), bin = atob(${JSON.stringify(img.base64)});
  const f = new File([Uint8Array.from(bin, (c) => c.charCodeAt(0))], ${JSON.stringify(img.name)}, { type: ${JSON.stringify(img.type)} });
  const d = new DataTransfer(); d.items.add(f); e.files = d.files;
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
  return JSON.stringify(e.files.length);
})()`;
