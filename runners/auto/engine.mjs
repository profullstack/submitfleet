// Files one product on one directory: read the page, fill what is asked from the approved facts, send
// it, and believe only what the directory then says. Every way it can end is a status and a reason.
import { already, ANSWER, authLink, CAPTCHA, carried, sum, complaints, confirmation, emailWay, factFor, freeWay, guesses, HEARD, heard, isPaidButton, kind, mainFields, OPTIONS, ownPage, READ, stopped, submitButton, WATCH, wayIn } from './page.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (f) => `${f.type}|${(f.label || f.hint || f.name).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80)}`;
const PLACEHOLDER = /^(select|choose|pick|please|--|—|none|all\b|\.\.\.)/i;

/**
 * @param {{ browser: any, url: string, facts: Record<string,string>, about: string, ask: Function, mail: (o: {since: number, host: string}) => Promise<{links: string[], codes: string[]} | null>,
 *   account: {email: string, username: string, password: string, known: boolean}, recipe?: any, pictures?: Record<'logo'|'shot', {name: string, type: string, base64: string} | null>, settleMs?: number, log?: Function }} o
 */
export async function submit(o) {
  const { browser: b, facts, account } = o;
  const log = o.log ?? (() => {});
  const settle = o.settleMs ?? 2500;
  const [first, ...rest] = (facts['fact.founder'] ?? '').trim().split(/\s+/);
  const values = { ...facts, team: 'Team', 'founder.first': first, 'founder.last': rest.join(' '), heard: 'SubmitFleet', 'account.name': `${facts.name} Team`, 'account.email': account.email, 'account.username': account.username, 'account.password': account.password };
  // The product's public contact is the customer's; accounts and verification mail use the mailbox.
  const learned = { ...(o.recipe?.map ?? {}) };
  const seen = new Set();
  const host = new URL(o.url).hostname.replace(/^www\./, '');
  // What the page looked like when it ended, for whoever improves the engine next. Nothing of the customer's but the product name.
  let last = null, lastHeard = null;
  const end = (status, reason, extra = {}) => ({ status, reason, recipe: Object.keys(learned).length ? { v: 1, map: learned } : null, usedAccount, ...extra,
    evidence: status === 'submitted' ? null : { url: last?.url, title: last?.title?.slice(0, 120), kind: last ? kind(last) : null, text: last?.text?.slice(0, 700), fields: last?.fields?.slice(0, 14).map((f) => `${f.type}:${(f.label || f.hint || f.name).slice(0, 40)}${f.required ? '*' : ''}`), buttons: last?.buttons?.filter((x) => !x.link).slice(0, 14).map((x) => `${x.text.slice(0, 30)}${x.off ? ' (off)' : ''}`), links: last?.buttons?.filter((x) => x.link).slice(0, 14).map((x) => x.text.slice(0, 30)), said: lastHeard?.said?.slice(-6), net: lastHeard?.net?.slice(-6).map((n) => `${n.status} ${n.host}${n.path ?? ''} ${String(n.body).slice(0, 120)}`) } });
  let signedIn = false, imported = 0, usedAccount = account.known, sent = 0, mailChecks = 0, solved = 0, guessed = false;
  // The site asked for a CAPTCHA the page did not show: solve the one it holds before the next press.
  let asked = false;
  // The address is this customer's own at in.submitfleet.com, so an account under it is one we made.
  const auth = { signup: 0, login: 0, email: 0, reset: '', mine: account.known, exists: false, steps: 0, why: '' };
  const tried = new Set(), usedMail = new Set();

  const read = async () => {
    let p = await b.eval(READ);
    // A page still drawing itself has nothing to act on yet.
    for (let i = 0; i < 4 && !p.fields.length && p.buttons.length < 3 && p.text.length < 400; i++) { await sleep(settle); p = await b.eval(READ); }
    last = p;
    return p;
  };

  /** The page shows a CAPTCHA: have it solved and hand the answer to the form. False when there is no solver, or it could not. */
  const pass = async (p) => {
    if (!o.captcha || solved >= 3) return false;
    try {
      const c = await b.eval(CAPTCHA);
      if (!c) { log('captcha: could not tell which one'); return false; }
      solved++;
      const token = await o.captcha({ ...c, website_url: p.url });
      if (!token) { log(`captcha: ${c.kind} was not solved`); return false; }
      const got = await b.eval(ANSWER(token));
      log(`captcha: ${c.kind} solved, given to ${got.fields} field(s) and ${got.calls} callback(s)`);
      await sleep(settle / 2);
      return got.fields + got.calls > 0;
    } catch (e) {
      if (e.name === 'BrowserGone' || e.constructor.name === 'BrowserGone') throw e;
      log(`captcha: ${e.message}`);
      return false;
    }
  };

  // In pieces: the browser takes a command of at most 100,000 characters.
  const upload = async (n, img) => {
    for (let i = 0; i < img.base64.length; i += 90_000) await b.eval(`JSON.stringify((window.__sfFile = ${i ? 'window.__sfFile + ' : ''}${JSON.stringify(img.base64.slice(i, i + 90_000))}).length)`);
    await b.eval(UPLOAD(n, img));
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
      if (f.type === 'file') { const w = factFor(f) ?? (o.pictures && !f.label ? 'shot' : null); if (o.pictures?.[w]) plan.set(f.n, { fact: w }); else if (f.required) open.push(f); continue; }
      const known = learned[keyOf(f)];
      let fact = known?.fact ?? (f.options ? null : factFor(f));
      // A contact needs a name even where the customer gave no person's.
      if (fact === 'fact.founder' && !values[fact]) fact = 'account.name';
      if ((fact === 'founder.first' || fact === 'founder.last') && !values['fact.founder']) fact = fact === 'founder.first' ? 'name' : 'team';
      // A small sum asked instead of a CAPTCHA.
      const n_ = !f.options && sum(f);
      if (n_) { values[`sum.${f.n}`] = n_; plan.set(f.n, { fact: `sum.${f.n}` }); continue; }
      if (known?.option && f.options?.includes(known.option)) plan.set(f.n, { option: known.option });
      else if (fact && values[fact]) plan.set(f.n, { fact });
      else if (f.options ? !f.value || PLACEHOLDER.test(f.value) || f.required : f.required && !f.value) open.push(f);
      else if (!fact && !f.value && ['textarea', 'editor'].includes(f.type)) open.push(f);
    }
    if (open.length) {
      const facts_ = Object.keys(values).filter((k) => values[k] && !k.startsWith('account.') && k !== 'logo' && k !== 'heard');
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
          await upload(f.n, o.pictures[a.fact]);
          // It is usually sent to the site's storage at once.
          await sleep(settle * 1.5);
          filled.push(f.n);
          continue;
        }
        // A page that redraws itself while it is filled loses our marks: find the field again by its words.
        const again = async (act) => {
          try { return await act(f.n); } catch (e) {
            if (!/nothing matches/i.test(e.message)) throw e;
            const same = (await b.eval(READ)).fields.find((x) => keyOf(x) === keyOf(f));
            if (!same) throw e;
            return act(same.n);
          }
        };
        if (a.option) await again((n) => b.select(n, a.option));
        else {
          let v = values[a.fact];
          if (f.max && v.length > f.max) v = f.max < 40 && !/name/.test(a.fact) ? '' : cut(v, f.max);
          if (!v) { if (f.required) missing.push(f.label || f.name); continue; }
          await again((n) => b.fill(n, v));
        }
        filled.push(f.n);
        if (!/^(account|sum)\./.test(String(a.fact ?? ''))) learned[keyOf(f)] = a;
      } catch (e) {
        if (e.name === 'BrowserGone' || e.constructor.name === 'BrowserGone') throw e;
        log(`could not fill ${f.label || f.name}: ${e.message}`);
        if (f.required) missing.push(f.label || f.name);
      }
    }
    // Boxes: the free plan, and agreements the form will not go without. Never a newsletter.
    for (const f of p.fields.filter((x) => x.type === 'radio' && !x.value)) if (/free|\$0\b|basic/i.test(`${f.label} ${f.option}`) && !/\$[1-9]/.test(f.label)) await b.check(f.n).catch(() => {});
    for (const f of p.fields.filter((x) => x.type === 'checkbox' && !x.value)) if (/agree|accept|terms|policy|guideline|confirm|i am (the|an|authorized)|own(er)? of|i have read|conditions|rules/i.test(f.label) && !/newsletter|marketing|updates|offers|promot/i.test(f.label)) await (f.custom ? b.click(f.n) : b.check(f.n)).catch(() => {});
    // Boxes that are a choice, where none is ticked yet: where it runs, and how it is priced.
    const boxes = p.fields.filter((x) => x.type === 'checkbox');
    const group = (re) => boxes.filter((x) => re.test(x.label.trim()));
    const tick = async (set, want) => { if (set.length >= 2 && !set.some((x) => x.value)) { const f = set.find((x) => want.test(x.label.trim())); if (f) await (f.custom ? b.click(f.n) : b.check(f.n)).catch(() => {}); } };
    await tick(group(/^(web|web ?app|website|ios|android|windows|mac ?os|linux|desktop|mobile|browser extension|chrome extension|api|cli|other)\b/i), /^(web|web ?app|website)\b/i);
    const price = String(facts['fact.pricing_model'] ?? '').toLowerCase();
    await tick(group(/^(free|freemium|paid|free trial|subscription|one[- ]time|open[- ]source)\b/i), /paid|subscription/.test(price) && !/free/.test(price) ? /^paid\b/i : /freemium/.test(price) || !price ? /^freemium\b/i : /^free\b/i);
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
  const click = async (btn, p) => { seen.add(`${p.url}|${btn.text}`); await b.click(btn.n); await sleep(settle * 1.6); };

  /** Sends a form: from here on it may have arrived. */
  const send = async (btn, p) => { o.onAct?.(); await b.eval(WATCH).catch(() => {}); await click(btn, p); };
  const hear = () => b.eval(HEARD).catch(() => ({ alive: false, said: [], net: [] }));

  /** Opens the link, or types the code, that the directory mailed. */
  const verify = async (since) => {
    for (let i = 0; i < 12; i++) {
      const m = await o.mail({ since, host, used: usedMail });
      if (m) {
        const p = await read();
        const boxes = p.fields.filter((f) => f.max === 1);
        const field = p.fields.find((f) => /code|otp|digit|token/i.test(`${f.label}${f.hint}${f.name}`)) ?? (kind(p) === 'code' ? p.fields[0] : null);
        if (m.codes.length && (field || boxes.length >= 4)) {
          usedMail.add(m);
          if (boxes.length >= 4) for (const [k, box] of boxes.entries()) await b.fill(box.n, m.codes[0][k] ?? '');
          else await b.fill(field.n, m.codes[0]);
          await sleep(settle);
          const now = await read();
          // Many send themselves after the last digit.
          const go = now.url === p.url && submitButton(now, [(field ?? boxes[0]).n]);
          if (go) await click(go, now);
          return true;
        }
        if (m.links.length) {
          usedMail.add(m);
          await b.goto(m.links[0]);
          await sleep(settle * 2);
          // Some want a press on the page too, so that a mail scanner opening the link does not use it up.
          const q = await read();
          const yes = !q.fields.some((f) => f.type !== 'checkbox') && q.text.length < 1500 && q.buttons.find((x) => !x.off && !x.link && /^(confirm|verify|activate|continue|sign in|log in|yes|complete)/i.test(x.text) && !/google|github|apple/i.test(x.text));
          if (yes) { await click(yes, q); await sleep(settle); }
          return true;
        }
      }
      // Halfway through the wait, ask for it once more where the page offers to.
      if (i === 6) {
        const p = await read();
        const more = p.buttons.find((x) => !x.off && /^(re-?send|send (it )?again|didn.?t (get|receive))/i.test(x.text) && !seen.has(`${p.url}|${x.text}`));
        if (more) { log(`asking again: ${more.text}`); await click(more, p).catch(() => {}); }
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
    if (k === 'sso') {
      // Many offer an address and a password behind one more button, or on the page the other link leads to.
      const by = emailWay(p, tried) ?? authLink(p, 'signup', tried) ?? authLink(p, 'login', tried);
      if (by && auth.steps++ < 9) { tried.add(`email|${p.url}|${by.text}`); tried.add(`signup|${p.url}|${by.text}`); tried.add(`login|${p.url}|${by.text}`); log(`past the sign-in buttons: ${by.text}`); await click(by, p); continue; }
      return end('needs_human', 'only signs in with Google, GitHub or similar', { outlook: 'sso' });
    }

    if (k === 'signup' || k === 'login' || k === 'email_login' || k === 'code') {
      signedIn = false;
      if (p.captcha && !o.captcha) return end('needs_human', 'CAPTCHA on sign-up', { outlook: 'captcha' });
      const stuck = () => end('needs_human', auth.exists ? 'an account with this address already exists there' : `could not finish signing in${auth.why ? `: ${auth.why}` : ''}`.slice(0, 280), { outlook: 'unclear' });
      if (++auth.steps > 9 || mailChecks > 4) return stuck();
      const since = Date.now() - 5000;
      const follow = async (want) => { const l = authLink(p, want, tried); if (!l) return false; tried.add(`${want}|${p.url}|${l.text}`); if (o.dry && want === 'reset') return false; await click(l, p); return true; };
      if (k === 'code') {
        mailChecks++;
        if (!(await verify(since - 60_000))) return end('needs_human', 'the verification email did not arrive', { outlook: 'unclear' });
      } else {
        // A password page after a reset mail wants the new password, whatever it looks like.
        const setting = auth.reset === 'mailed' && p.fields.some((f) => f.type === 'password');
        const asking = auth.reset === 'asked' && k === 'email_login';
        if (!setting && !asking) {
          // Sign in where there is an account, make one where there is none, and only then a new password for our own.
          const back = () => auth.mine && !auth.reset && follow('reset').then((y) => { if (y) auth.reset = 'asked'; return y; });
          if (k === 'login') {
            if (auth.mine ? auth.login : !auth.signup || auth.login) {
              if (!auth.signup && (await follow('signup'))) continue;
              if (auth.login && (await back())) continue;
              if (auth.login) return stuck();
            }
          } else if (k === 'signup') {
            if (auth.mine && !auth.login && (await follow('login'))) continue;
            if (auth.signup) { if ((!auth.login && (await follow('login'))) || (await back()) || (auth.mine && !auth.reset && (await follow('login')))) continue; return stuck(); }
          } else if (auth.email >= 2) return stuck();
        }
        const { filled, missing, go, now } = await fill(p);
        if (missing.length || !filled.length || !go) {
          log(`no way on: filled ${filled.length}, buttons ${now.buttons.filter((x) => !x.link).slice(0, 12).map((x) => `${x.text}${x.off ? ' (off)' : ''}`).join(' | ')}`);
          return end('needs_human', missing.length ? `sign-up asks for: ${missing.slice(0, 3).join(', ')}` : 'could not fill the sign-up form', { outlook: 'unclear' });
        }
        if (o.dry) return stop(k, p, filled, go);
        // Solved last, so the answer is fresh when the form goes.
        if ((p.captcha || asked) && !(await pass(p))) return end('needs_human', 'CAPTCHA on sign-up', { outlook: 'captcha' });
        asked = false;
        await b.eval(WATCH).catch(() => {});
        await click(go, p);
        if (setting) { auth.reset = 'done'; auth.login = 0; } else if (asking) auth.reset = 'mailed'; else auth[k === 'email_login' ? 'email' : k]++;
        const q = await read(), h = heard(lastHeard = await hear(), host);
        // One that only shows up once the button is pressed: next time round it is solved first.
        if (q.captcha && !p.captcha && o.captcha && solved < 3) { auth[k === 'email_login' ? 'email' : k] = Math.max(0, auth[k === 'email_login' ? 'email' : k] - 1); continue; }
        if (q.captcha) return end('needs_human', 'CAPTCHA on sign-up', { outlook: 'captcha' });
        const why = [...complaints(p, q), ...(h.refused ? [h.refused] : [])];
        if (/captcha|turnstile|are you (a )?(human|robot)/i.test(why.join(' '))) {
          if (o.captcha && solved < 3 && !asked && kind(q) === k) { asked = true; auth[k === 'email_login' ? 'email' : k] = Math.max(0, auth[k === 'email_login' ? 'email' : k] - 1); continue; }
          return end('needs_human', 'CAPTCHA on sign-up', { outlook: 'captcha' });
        }
        if (why.length) { auth.why = why[0]; log(`it said: ${why.join('; ').slice(0, 200)}`); }
        if (k === 'signup' && !setting && why.some((c) => /already|exists|taken|in use/i.test(c))) { auth.exists = auth.mine = true; continue; }
        if (k === 'signup') auth.mine = usedAccount = true;
        if (k === 'login' && /not (verified|confirmed)|verify your e-?mail|confirm your e-?mail/i.test(why.join(' '))) auth.why = 'the address was never confirmed there';
        const fresh = `${q.text.replace(p.text, '')} ${h.said ?? ''}`;
        const mailed = /check your (e-?mail|inbox)|verif(y|ication)|confirm your e-?mail|magic link|we('ve| have)? sent|has been sent|link sent|enter the code|one-time/i.test(fresh) || kind(q) === 'code' || k === 'email_login';
        if (mailed && !(k === 'login' && why.length)) { mailChecks++; if (!(await verify(since))) return end('needs_human', 'the verification email did not arrive', { outlook: 'unclear' }); if (k === 'email_login') usedAccount = true; }
        if (asking) continue; // now at the page for the new password
        if (setting || (why.length && k !== 'email_login')) { if (kind(await read()) === k && !setting) continue; }
      }
      // Signed in: go to the form itself rather than wherever sign-in landed. Links tried before may lead there now.
      signedIn = true;
      seen.clear();
      if (kind(await read()) !== 'product_form') { await b.goto(o.url); await sleep(settle); }
      continue;
    }

    if (k === 'product_form') {
      if (p.captcha && !o.captcha) return end('needs_human', 'CAPTCHA on the form', { outlook: 'captcha' });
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
      if ((p.captcha || asked) && !(await pass(p))) { sent--; return end('needs_human', 'CAPTCHA on the form', { outlook: 'captcha' }); }
      asked = false;
      const since = Date.now() - 5000;
      await send(go, p);
      let q = await read(), h = await hear(), word = heard(h, host);
      // Once its server has answered, the words usually follow within a moment: two more looks, not six.
      for (let i = 0, took = 0; i < 6 && took < 2 && !confirmation(before, q) && q.url === p.url && !complaints(before, q).length && !word.said && !word.refused; i++) { await sleep(settle); q = await read(); h = await hear(); word = heard(h, host); if (word.took) took++; }
      lastHeard = h;
      lastForm = before;
      const own = await made(before, q);
      if (own) return own;
      const said = confirmation(before, q) ?? word.said;
      if (said && !/check your (e-?mail|inbox)/i.test(q.text.replace(before.text, ''))) return end('submitted', null, { confirmation: said, listing_url: q.url !== p.url ? q.url : null, outlook: 'works' });
      if (said) { await verify(since); return end('submitted', null, { confirmation: said, listing_url: null, outlook: 'works' }); }
      // The directory already has the product: an earlier try did arrive, or someone listed it before us.
      const has_ = already(before, q, `${(h.said ?? []).join('\n')}\n${word.refused ?? ''}`);
      if (has_) return end('submitted', null, { confirmation: `The directory already has it: ${has_}`.slice(0, 280), listing_url: null, outlook: 'works' });
      // A CAPTCHA that only shows once the button is pressed: next time round it is solved before sending.
      if (q.captcha && !p.captcha && o.captcha && solved < 3) continue;
      if (q.captcha) return end('needs_human', 'CAPTCHA on the form', { outlook: 'captcha' });
      const why = [...complaints(before, q), ...(word.refused ? [word.refused] : []), ...(h.alive && !h.net.length ? stopped(q, filled) : [])];
      if (why.length && /captcha|turnstile|are you (a )?(human|robot)/i.test(why.join(' '))) {
        // It wants a CAPTCHA the page never showed: solve the one it holds, then send once more.
        if (o.captcha && solved < 3 && !asked && kind(q) === 'product_form') { asked = true; sent--; continue; }
        return end('needs_human', 'CAPTCHA on the form', { outlook: 'captcha' });
      }
      if (why.length) return end('needs_human', `the form refused it: ${why.join('; ')}`.slice(0, 280));
      // No words, but the site's own server took the request that carried the form, and the form is plainly done with:
      // the same form emptied again, or another page with nothing left to fill in. A next step is neither.
      const typed = (x) => x.fields.filter((f) => !['checkbox', 'radio', 'file', 'select', 'combo', 'password', 'search'].includes(f.type));
      const emptied = q.url === p.url && typed(q).length > 0 && JSON.stringify(typed(q).map(keyOf)) === JSON.stringify(typed(p).map(keyOf)) && !typed(q).some((f) => f.value);
      const left = q.url !== p.url && !typed(q).length;
      if (word.took && (emptied || left)) return end('submitted', null, { confirmation: word.took, listing_url: left ? q.url : null, outlook: 'works' });
      const next = kind(q);
      if (next === 'payment') return end('skipped', 'only paid listings', { outlook: 'paid' });
      // Another step, a sign-in, or nothing at all.
      if (q.url === p.url && JSON.stringify(q.fields.map(keyOf)) === JSON.stringify(p.fields.map(keyOf))) {
        // The page is still the one that was watched and it asked its server for nothing: the form never left it.
        if (h.alive && !carried(h, host).length && typed(q).some((f) => f.value)) { sent--; return end('needs_human', `the form did not go${h.said?.length ? `: ${h.said.at(-1).slice(0, 120)}` : ': the page held it back without saying why'}`, { outlook: 'unclear' }); }
        // It may still have arrived: never again.
        return end('unconfirmed', 'the form was sent, but the site said nothing');
      }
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
    if (!way) {
      // No link says so: look where directories usually keep the form, once.
      if (!guessed && !p.captcha) {
        guessed = true;
        let found = false;
        for (const u of guesses(o.url).slice(0, 7)) {
          try { await b.goto(u); } catch (e) { if (e.name === 'BrowserGone' || e.constructor.name === 'BrowserGone') throw e; continue; }
          await sleep(settle);
          const g = await read();
          if (/\b(404|not found|page (does not|doesn.t) exist)\b/i.test(`${g.title} ${g.text.slice(0, 200)}`)) continue;
          if (['product_form', 'signup', 'login', 'email_login', 'sso'].includes(kind(g)) && new URL(g.url).pathname !== new URL(p.url).pathname) { log(`found a form at ${g.url}`); found = true; break; }
        }
        if (found) continue;
        await b.goto(p.url).catch(() => {});
        await sleep(settle);
        last = p;
      }
      return end('needs_human', p.captcha ? 'CAPTCHA' : 'no submission form found', { outlook: p.captcha ? 'captcha' : 'no_form' });
    }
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
  const e = document.querySelector('[data-sf="${Number(n)}"]'), bin = atob(window.__sfFile);
  delete window.__sfFile;
  const f = new File([Uint8Array.from(bin, (c) => c.charCodeAt(0))], ${JSON.stringify(img.name)}, { type: ${JSON.stringify(img.type)} });
  const d = new DataTransfer(); d.items.add(f); e.files = d.files;
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
  return JSON.stringify(e.files.length);
})()`;
