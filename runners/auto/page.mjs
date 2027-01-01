// What a page is and what can be filled in on it, read by ordinary code.

/** Runs in the page: tags each usable control with data-sf and describes it. Returns a JSON string. */
export const READ = `(() => {
  // Consent banners sit on top of the form. Take them out of the way without agreeing to anything.
  for (const e of document.querySelectorAll('#onetrust-consent-sdk,#CybotCookiebotDialog,#CybotCookiebotDialogBodyUnderlay,#usercentrics-root,#didomi-host,.cky-consent-container,.cky-overlay,.fc-consent-root,#cookie-law-info-bar,.cc-window,.osano-cm-window,#termly-code-snippet-support,[id*="cookie" i][role=dialog],[class*="cookie" i][role=dialog],[aria-label*="cookie" i][role=dialog],[class*="cookie-banner" i],[class*="cookie-consent" i],[id*="cookie-banner" i],[id*="cookie-consent" i],[class*="cookieconsent" i]'))
    if (!e.querySelector('input[type=url],input[type=password],textarea')) e.style.setProperty('display', 'none', 'important');
  for (const e of [document.documentElement, document.body]) if (e && getComputedStyle(e).overflowY === 'hidden') e.style.setProperty('overflow', 'auto', 'important');
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const txt = (e) => (e ? (e.innerText || e.textContent || '') : '').replace(/\\s+/g, ' ').trim();
  const label = (e) => {
    const by = (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map((i) => i && txt(document.getElementById(i))).filter(Boolean).join(' ');
    // A label around a dropdown would read out every choice in it.
    const bare = (l) => { if (!l.querySelector('select,textarea,[role=listbox]')) return txt(l); const c = l.cloneNode(true); c.querySelectorAll('select,textarea,[role=listbox]').forEach((x) => x.remove()); return txt(c); };
    const own = [...(e.labels || [])].map(bare).filter(Boolean).join(' ');
    if (own || by || e.getAttribute('aria-label')) return own || by || e.getAttribute('aria-label');
    let p = e; // the words right before it in the same small block
    for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
      let b = p.previousSibling; // loose text counts too: "About it<br><textarea>"
      const said = (x) => (x.nodeType === 3 ? x.data.replace(/\\s+/g, ' ').trim() : x.nodeType === 1 && !/^(SCRIPT|STYLE)$/.test(x.tagName) ? txt(x) : '');
      while (b && !said(b)) b = b.previousSibling;
      if (b && /^H1$/.test(b.tagName)) return '';
      if (b && said(b).length < 160 && !(b.querySelector && b.querySelector('input,textarea,select'))) return said(b);
    }
    return '';
  };
  document.querySelectorAll('[data-sf]').forEach((e) => e.removeAttribute('data-sf'));
  let n = 0;
  const fields = [], buttons = [];
  for (const e of document.querySelectorAll('input,textarea,select,[contenteditable="true"]')) {
    const type = (e.tagName === 'INPUT' ? e.type : e.tagName === 'SELECT' ? 'select' : e.tagName === 'TEXTAREA' ? 'textarea' : 'editor').toLowerCase();
    if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type)) continue;
    const l = label(e);
    // Styled file pickers, checkboxes and radios are often invisible behind their label.
    const shown = vis(e) || (['file', 'checkbox', 'radio'].includes(type) && [...(e.labels || []), e.parentElement].some((x) => x && vis(x)));
    if (!shown || e.disabled || e.readOnly) continue;
    e.setAttribute('data-sf', ++n);
    fields.push({ n, type, label: l.slice(0, 200), name: e.name || e.id || '', hint: (e.placeholder || '').slice(0, 120), required: e.required || e.getAttribute('aria-required') === 'true' || /\\*\\s*$|\\*\\s|\\(required\\)/i.test(l), max: e.maxLength > 0 ? e.maxLength : null,
      value: ['checkbox', 'radio'].includes(type) ? (e.checked ? 'on' : '') : (e.value ?? txt(e)).slice(0, 60), option: ['checkbox', 'radio'].includes(type) ? e.value : undefined, accept: e.accept || undefined,
      options: type === 'select' ? [...e.options].map((o) => txt(o)).filter(Boolean).slice(0, 80) : undefined, form: e.form ? [...document.forms].indexOf(e.form) : -1, bad: e.getAttribute('aria-invalid') === 'true',
      stops: e.willValidate && !e.validity.valid && !(e.form && e.form.noValidate) ? e.validationMessage || 'is not filled in right' : '' });
  }
  // Dropdowns made of divs and buttons: what they show is their value until one is picked.
  for (const e of document.querySelectorAll('[role=combobox]:not(input),button[aria-haspopup=listbox],[aria-haspopup=listbox]:not(input),button[role=combobox]')) {
    if (!vis(e) || e.disabled || e.hasAttribute('data-sf')) continue;
    e.setAttribute('data-sf', ++n);
    const l = label(e) || txt(e), f = e.closest('form');
    fields.push({ n, type: 'combo', label: l.slice(0, 200), name: e.id || '', hint: txt(e).slice(0, 80), required: /\\*/.test(l), max: null, value: txt(e).slice(0, 60), form: f ? [...document.forms].indexOf(f) : -1, bad: false });
  }
  // Boxes drawn by the site instead of the browser: a terms box is often one of these.
  for (const e of document.querySelectorAll('[role=checkbox]:not(input),button[role=switch]')) {
    if (!vis(e) || e.hasAttribute('data-sf') || e.getAttribute('aria-disabled') === 'true') continue;
    e.setAttribute('data-sf', ++n);
    const by = e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]');
    const l = label(e) || txt(by) || txt(e.closest('label')) || txt(e.parentElement).slice(0, 200), f = e.closest('form');
    fields.push({ n, type: 'checkbox', custom: true, label: l.slice(0, 200), name: e.id || '', hint: '', required: e.getAttribute('aria-required') === 'true' || /\\*/.test(l), max: null, value: e.getAttribute('aria-checked') === 'true' ? 'on' : '', form: f ? [...document.forms].indexOf(f) : -1, bad: false, stops: '' });
  }
  for (const e of document.querySelectorAll('button,input[type=submit],input[type=button],[role=button],a[href]')) {
    const t = (txt(e) || e.value || e.getAttribute('aria-label') || '').slice(0, 80);
    if (!t || !vis(e) || e.hasAttribute('data-sf')) continue;
    const link = e.tagName === 'A' ? e.href : null;
    if (link && !/submit|add|list|post|sign|log[ -]?in|register|join|get started|continue|free|account|launch|forgot|reset|verify|confirm|activate|suggest|contribute|promote|share your|get (featured|listed)|e-?mail|password|magic|resend|new (product|tool|project|startup|listing)/i.test(t)) continue;
    e.setAttribute('data-sf', ++n);
    buttons.push({ n, text: t, link, submit: e.type === 'submit', off: Boolean(e.disabled || e.getAttribute('aria-disabled') === 'true'), form: e.form ? [...document.forms].indexOf(e.form) : -1 });
    if (buttons.length > 90) break;
  }
  const frames = [...document.querySelectorAll('iframe')].filter(vis).map((f) => f.src);
  const captcha = frames.some((s) => /recaptcha\\/(api2|enterprise)\\/anchor(?!.*size=invisible)|hcaptcha\\.com|challenges\\.cloudflare\\.com|arkoselabs|funcaptcha/i.test(s)) || [...document.querySelectorAll('.g-recaptcha:not([data-size=invisible]),.h-captcha,.cf-turnstile')].some(vis);
  return JSON.stringify({ url: location.href, title: document.title, text: txt(document.body).slice(0, 12000), fields, buttons, captcha });
})()`;

/** Runs in the page: which CAPTCHA it shows and its public site key. Returns a JSON string, 'null' when it cannot tell. */
export const CAPTCHA = `(() => {
  const key = (sel) => { const e = document.querySelector(sel); return e && e.getAttribute('data-sitekey'); };
  const src = (re) => { for (const f of document.querySelectorAll('iframe')) { const m = (f.src || '').match(re); if (m) return m[1]; } return null; };
  const ts = key('.cf-turnstile[data-sitekey]') || src(/challenges\\.cloudflare\\.com\\/.*?\\/(0x[0-9A-Za-z_-]{10,})/);
  if (ts) return JSON.stringify({ kind: 'turnstile', site_key: ts });
  const hc = key('.h-captcha[data-sitekey]') || src(/hcaptcha\\.com\\/.*[?&#]sitekey=([0-9a-f-]{20,})/i);
  if (hc) return JSON.stringify({ kind: 'hcaptcha', site_key: hc });
  const rc = key('.g-recaptcha[data-sitekey]') || src(/recaptcha\\/(?:api2|enterprise)\\/anchor\\?.*?[?&]k=([0-9A-Za-z_-]{20,})/);
  if (rc) return JSON.stringify({ kind: 'recaptcha_v2', site_key: rc });
  // One that is not drawn until it is needed: its key is on the page, the script it loaded says which it is.
  const any = key('[data-sitekey]'), loaded = [...document.scripts].map((x) => x.src).join(' ');
  if (any) return JSON.stringify({ kind: /turnstile|challenges\\.cloudflare/.test(loaded) ? 'turnstile' : /hcaptcha/.test(loaded) ? 'hcaptcha' : 'recaptcha_v2', site_key: any, invisible: true });
  return 'null';
})()`;
/** Runs in the page: hands the solved token to the form, the way the widget itself would. */
export const ANSWER = (token) => `(() => {
  const t = ${JSON.stringify(String(token))};
  let fields = 0, calls = 0;
  for (const name of ['g-recaptcha-response', 'h-captcha-response', 'cf-turnstile-response'])
    for (const e of document.querySelectorAll('[name="' + name + '"],#' + name)) { e.value = t; if (e.tagName === 'TEXTAREA') e.innerHTML = t; fields++; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }
  const call = (f) => { try { if (typeof f === 'function') { f(t); return 1; } if (typeof f === 'string' && typeof window[f] === 'function') { window[f](t); return 1; } } catch {} return 0; };
  for (const e of document.querySelectorAll('.g-recaptcha,.h-captcha,.cf-turnstile')) calls += call(e.getAttribute('data-callback'));
  try {
    const walk = (o, d) => { if (!o || d > 5) return; for (const k of Object.keys(o)) { const v = o[k]; if (v && typeof v === 'object' && !(v instanceof Node)) { if (typeof v.callback === 'function' && 'sitekey' in v) calls += call(v.callback); else walk(v, d + 1); } } };
    const c = window.___grecaptcha_cfg && window.___grecaptcha_cfg.clients;
    if (c) for (const k of Object.keys(c)) walk(c[k], 0);
  } catch {}
  return JSON.stringify({ fields, calls });
})()`;

const has = (re, s) => re.test(s || '');
// A form for something else than a product: a directory's own directory, its agencies, its newsletter.
const OTHER = /(add|list|submit|claim|promote) (your|a|my) (own )?(directory|agency|newsletter|blog|job|event|podcast|community|channel)\b|for[- ]directories/i;
const words = (f) => `${f.label} ${f.hint} ${f.name.replace(/[_\-[\].]+|(?<=[a-z])(?=[A-Z])/g, ' ')}`.toLowerCase();

/** The approved fact a field asks for, by its own words. Null when the words do not settle it. */
export function factFor(f) {
  const w = words(f);
  if (f.type === 'password') return 'account.password';
  if (f.type === 'file') {
    if (has(/video|pdf|deck|document/, w) || (f.accept && !has(/image|png|jpe?g|webp|svg/i, f.accept))) return null;
    if (has(/screenshot|gallery|cover|banner|preview|hero|product image|og image|featured image/, w)) return 'shot';
    return has(/logo|icon|avatar|image|thumbnail|picture/, w) ? 'logo' : null;
  }
  if (has(/(did you|you) (hear|find)|heard about/, w) && f.type !== 'select') return 'heard';
  if (has(/coupon|promo code|discount|search|referr|captcha|phone|budget|newsletter/, w)) return null;
  if (has(/twitter|\bx (handle|account|profile|url|link)|@handle/, w)) return 'fact.x';
  if (has(/github/, w)) return 'fact.github';
  if (has(/linkedin/, w)) return 'fact.linkedin';
  if (has(/social|video|youtube|demo|screenshot|affiliate|facebook|instagram|discord|docs|privacy|terms/, w)) return null;
  if (f.type === 'email' || has(/e-?mail/, w)) return 'account.email';
  if (has(/user ?name|handle/, w)) return 'account.username';
  if (has(/logo|icon/, w)) return 'logo';
  if (has(/tag ?line|one[- ]liner|slogan|headline|short (pitch|summary)|subtitle|in one sentence/, w)) return 'tagline';
  if (has(/short desc|brief|summary/, w)) return 'short_description';
  if (f.type === 'textarea' || f.type === 'editor' ? has(/desc|about|detail|tell us|what (does|is)|overview|pitch|feature|highlight|benefit|problem|solution|use case|why /, w) : has(/description/, w)) return f.max && f.max <= 200 ? 'short_description' : 'description';
  if (f.type === 'url' || has(/website|web site|\burl\b|homepage|landing page|domain|\blink\b/, w)) return 'url';
  if (has(/first ?name|given name/, w)) return 'founder.first';
  if (has(/last ?name|surname|family name/, w)) return 'founder.last';
  if (has(/(your|full|founder|maker|contact|submitter|author)('s)? ?name|^name of founder/, w)) return 'fact.founder';
  if (has(/company|organi[sz]ation/, w)) return 'fact.company';
  if (has(/\btags?\b|keyword/, w)) return 'categories';
  if (has(/pricing|price model/, w)) return 'fact.pricing_model';
  if (has(/location|country|city/, w)) return 'fact.location';
  if (has(/launch date|founded/, w)) return 'fact.launch_date';
  if (has(/\bname\b|\btitle\b|product|startup|\btool\b/, w) && f.type === 'text') return 'name';
  return null;
}

const MONEY = /\$|€|£|\bpay\b|payment|checkout|purchase|buy|upgrade|boost|premium|sponsor|featured? (listing|spot)|skip the (line|queue)|expedite/i;
export const isPaidButton = (t) => MONEY.test(t) && !/free|\$0\b/i.test(t);
const OAUTH = /(continue|sign ?(in|up)|log ?in|register) (with|via|using) (?!e-?mail|password|a? ?(magic )?link|code)|^(google|github|twitter|x|linkedin|apple|microsoft)$/i;

const NEWS = /subscribe|newsletter|notify me|join the (list|waitlist)|keep me (posted|updated)/i;
export function kind(p) {
  const pass = p.fields.filter((f) => f.type === 'password');
  const facts = new Set(p.fields.map(factFor));
  const product = ['url', 'name', 'tagline', 'description', 'short_description'].filter((k) => facts.has(k)).length;
  if (has(/checkout\.stripe|paypal\.com|lemonsqueezy|paddle\.com|gumroad\.com\/checkout/, p.url)) return 'payment';
  if (has(/just a moment|verify(ing)? you are human|checking your browser|attention required/i, `${p.title} ${p.text.slice(0, 300)}`) && p.fields.length < 3) return 'challenge';
  if (has(/access denied|403 forbidden|you have been blocked|error 1020/i, `${p.title} ${p.text.slice(0, 300)}`) && !p.fields.length) return 'blocked';
  if (has(OTHER, `${p.title} ${p.url}`) && !pass.length) return 'other';
  if (product >= 2 && !pass.length) return 'product_form';
  if (pass.length) return pass.length > 1 || has(/sign ?up|create (an |your )?account|register|join/i, `${p.title} ${p.url} ${p.buttons.filter((b) => b.submit).map((b) => b.text).join(' ')}`) ? 'signup' : 'login';
  // An address box whose only button subscribes to a newsletter is not a way in.
  const letter = (f) => f.form >= 0 && p.buttons.some((b) => b.form === f.form && !b.link) && p.buttons.filter((b) => b.form === f.form && !b.link).every((b) => NEWS.test(b.text));
  if (p.fields.some((f) => factFor(f) === 'account.email' && !letter(f)) && product === 0 && p.fields.length <= 3 && has(/sign|log[ -]?in|magic|continue|account|code|forgot|reset|password/i, `${p.title} ${p.url} ${p.buttons.filter((b) => !NEWS.test(b.text)).map((b) => b.text).join(' ')}`)) return 'email_login';
  if (p.fields.length && p.fields.length <= 8 && p.fields.some((f) => has(/code|otp|digit/, words(f)) || f.max === 1)) return 'code';
  if (product === 1 && facts.has('url')) return 'product_form';
  if (p.buttons.some((b) => OAUTH.test(b.text)) && !p.fields.some((f) => f.type !== 'checkbox')) return 'sso';
  return 'other';
}

/** The button that sends the form the filled fields are in. */
export function submitButton(p, filled) {
  const own = p.buttons.filter((b) => !b.off);
  const forms = filled.map((n) => p.fields.find((f) => f.n === n)?.form).filter((x) => x !== undefined);
  const form = forms.sort((a, b) => forms.filter((x) => x === b).length - forms.filter((x) => x === a).length)[0];
  const score = (b) => {
    if (b.link || OAUTH.test(b.text) || isPaidButton(b.text) || has(/cancel|back\b|(?<!(send|request) )reset(?! (my |your )?password| link| instructions| e-?mail)|search|subscribe|log[ -]?out|upload|add (another|more)|preview|close|menu|select|choose|pick|replace|play|watch|image|bold|italic|heading|quote|toggle/i, b.text)) return -1;
    // Beside a form of its own, only its own buttons send it.
    if (form >= 0 && b.form !== form && own.some((x) => x.form === form && !x.link)) return -1;
    return (b.submit ? 3 : 0) + (b.form === form && form !== -1 ? 3 : 0) + (has(/submit|send|publish|list (my|your|it)|add (my|your|tool|product|startup|site)|launch/i, b.text) ? 4 : 0) + (has(/next|continue|save|create|sign[ -]?up|register|log[ -]?in|sign[ -]?in|verify|confirm|get started|(send|request|e-?mail)( me)?( an?| the| my)?( password)? (reset|magic|sign[ -]?in|log[ -]?in|verification)?\s?(link|code|e-?mail|instructions)|^(send|request) reset/i, b.text) ? 2 : 0) + (has(/free/i, b.text) ? 2 : 0);
  };
  return own.map((b) => [score(b), b]).filter(([s]) => s > 1).sort((a, b) => b[0] - a[0])[0]?.[1] ?? null;
}

/** The fields of the form that matters: a page also has search boxes and newsletter forms. */
export function mainFields(p) {
  const by = new Map();
  for (const f of p.fields) by.set(f.form, [...(by.get(f.form) ?? []), f]);
  const worth = ([form, fs]) => {
    const around = `${fs.map((f) => f.label).join(' ')} ${p.buttons.filter((b) => b.form === form && form >= 0).map((b) => b.text).join(' ')}`;
    return new Set(fs.map(factFor).filter(Boolean)).size * 2 + (fs.some((f) => f.type === 'password') ? 3 : 0) + (has(/submit|sign|log ?in|continue|code|link|verify/i, around) ? 1 : 0) - (has(/newsletter|subscribe|inbox|search/i, around) && fs.length < 3 ? 4 : 0);
  };
  return [...by.entries()].sort((a, b) => worth(b) - worth(a))[0]?.[1] ?? [];
}
export const OPTIONS = `(() => { let n = 9000; return JSON.stringify([...document.querySelectorAll('[role=option],[role=listbox] li,[role=menuitemradio],[cmdk-item],[data-radix-collection-item]')].filter((e) => e.getBoundingClientRect().height > 1).slice(0, 80).map((e) => { e.setAttribute('data-sf', ++n); return { n, text: (e.innerText || e.textContent).replace(/\\s+/g, ' ').trim().slice(0, 80) }; })); })()`;

/** A link or button that leads toward the submission form. */
export function wayIn(p, seen, signedIn = false) {
  const fresh = p.buttons.filter((b) => !isPaidButton(b.text) && !seen.has(`${p.url}|${b.text}`) && !OAUTH.test(b.text) && !OTHER.test(`${b.text} ${b.link ?? ''}`)
    // The button of a form with fields sends that form; it does not lead to another.
    && !(b.submit && b.form >= 0 && p.fields.some((f) => f.form === b.form)));
  const to = fresh.find((b) => has(/\bsubmit\b|\badd (your|a|my)\b|\blist (your|a|my)\b|\b(new|post a) (listing|product|tool|launch|project|startup)\b|\blaunch (your|now|a)\b|\bget (listed|featured)\b|\bsuggest (a|your)\b|\bshare your (product|tool|project|startup)\b|\bpromote (your|a)\b/i, b.text));
  if (to || signedIn) return to ?? null;
  return fresh.find((b) => has(/sign ?up|create (an )?account|register|get started|join/i, b.text)) ?? fresh.find((b) => has(/free/i, b.text)) ?? fresh.find((b) => has(/^(sign|log) ?in$/i, b.text)) ?? null;
}

const DONE = /(thank(s| you)[^.!?\n]{0,120}|[^.!?\n]{0,80}(successfully (submitted|added|sent|received|listed|created)|(has|have) been (submitted|received|added|sent|listed)|submission (received|sent|complete|successful|confirmed)|we('| wi)ll (review|get back|be in touch|email)|(pending|under|in|awaiting) (review|approval|moderation)|in the (review )?queue|is (now )?live)[^.!?\n]{0,120})/gi;
const SURE = /(has|have) been (successfully )?(submitted|received|added|sent|listed)|successfully (submitted|added|sent|received|listed|created)|submission (was )?(received|sent|complete|successful|confirmed)|thank(s| you)( so much| very much)? for (submitting|adding|listing|your (submission|listing|product|tool))|\byour [^.!?]{1,40} (is|are) (now )?(in|under|pending|awaiting)\b/i;
/** Is this about the form just sent, or about how the site works in general ("no refunds once your listing is live")? */
export function meant(q) {
  if (/\bno,? thanks|^\s*thanks,? (submit|continue|skip)/i.test(q)) return false;
  const m = q.match(SURE);
  if (m) return !/\b(once|if|when|until|after|before)\b/i.test(q.slice(0, m.index));
  return !/\b(once|if|when|until|after|before|every|each|unless|refunds?|free (launches|listings|submissions)|(sign|log) in|no badge)\b|\$\d/i.test(q);
}
/** The directory's words that it has the submission: only ones that were not on the page before it was sent. */
export function confirmation(before, after) {
  const old = before.text.toLowerCase();
  for (const m of after.text.matchAll(DONE)) {
    const q = m[0].trim();
    if (!old.includes(q.toLowerCase()) && meant(q) && !/thank(s| you) for (visiting|your interest|subscribing)|cookie|newsletter/i.test(q)) return q.slice(0, 280);
  }
  return null;
}
/** The page the directory made for the product: its name in the address and at the top, where neither was before. */
export function ownPage(before, after, name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const path = (u) => decodeURIComponent(new URL(u).pathname).toLowerCase();
  if (slug.length < 3 || !path(after.url).split('/').some((s) => s === slug || s.startsWith(`${slug}-`)) || path(before.url).includes(slug)) return null;
  if (!`${after.title} ${after.text.slice(0, 3000)}`.toLowerCase().includes(name.toLowerCase())) return null;
  const u = new URL(after.url);
  return `${u.origin}${u.pathname.replace(/\/(plans?|pricing|edit|success|done|share|badge|dashboard|settings|upgrade|checkout)\/?$/i, '')}`;
}
/** The link that leads from one way of signing in to another. */
export function authLink(p, want, tried) {
  const re = { signup: /sign ?up|create (an |your )?(free )?account|register|\bjoin\b|new here/i, login: /^(sign|log) ?in\b|already (have|registered|a member)|(sign|log) ?in (here|instead|now)/i, reset: /forgot|reset (my |your )?password|(can.?t|trouble) (sign|log)/i }[want];
  return p.buttons.find((b) => !b.off && !b.submit && re.test(b.text) && !OAUTH.test(b.text) && !tried.has(`${want}|${p.url}|${b.text}`)) ?? null;
}

/** Runs in the page before a form is sent: remembers messages that come and go, and what the site answered. */
export const WATCH = `(() => {
  const w = window.__sf = window.__sf || { on: false, said: [], net: [] };
  w.said.length = 0; w.net.length = 0;
  if (w.on) return '1';
  w.on = true;
  const add = (t) => { t = String(t || '').replace(/\\s+/g, ' ').trim(); if (t.length > 3 && t.length < 400 && w.said.length < 80) w.said.push(t); };
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'characterData') add(m.target.data); for (const n of m.addedNodes) if (n.nodeType === 3) add(n.data); else if (n.nodeType === 1 && !/^(SCRIPT|STYLE|LINK)$/.test(n.tagName)) add(n.innerText || n.textContent); } }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  const net = (method, url, status, body) => { try { const u = new URL(url, location.href); if (!/^(GET|HEAD|OPTIONS)$/i.test(method || 'GET') && w.net.length < 20) w.net.push({ host: u.hostname, path: u.pathname, status, body: String(body || '').slice(0, 600) }); } catch {} };
  const F = window.fetch;
  window.fetch = async function (i, o) { const r = await F.apply(this, arguments); try { r.clone().text().then((t) => net((o && o.method) || (i && i.method), (i && i.url) || i, r.status, t), () => {}); } catch {} return r; };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) { this.addEventListener('loadend', () => { let t = ''; try { t = this.responseText; } catch {} net(m, u, this.status, t); }); return open.apply(this, arguments); };
  return '1';
})()`;
export const HEARD = `JSON.stringify(window.__sf ? { alive: true, said: window.__sf.said, net: window.__sf.net } : { alive: false, said: [], net: [] })`;

const NO = /error|fail|invalid|required|wrong|unable|could ?n.t|can ?not|can.t be|too (short|long|many)|not (allowed|valid|found)|already|please |at least|must (be|have|contain|select|choose)|choose (a|an|one|at)|select (a|an|one|at)|is missing|problem with|try again|blank/i;
const base2 = (x) => x.split('.').slice(-2).join('.');
/**
 * The requests that could have carried the form: to the site itself or the service behind its forms, and not its
 * counters, previews, drafts, sign-ins or saved state.
 */
export const carried = (h, pageHost) => h.net.filter((n) => (base2(n.host) === base2(pageHost) || /supabase|convex|firebase|formspree|tally|airtable|getform|formspark|basin|web3forms|hsforms|typeform/.test(n.host))
  && !/analytic|track|event|collect|vitals|telemetry|pageview|session|csrf|\blog\b|ping|beacon|view|search|suggest|upload|presign|auth|like|vote|state|preview|draft|autosave|validat|check|lookup|scrape|fetch|metadata|import|extract|token|refresh/i.test(n.path ?? ''));
/** What a passing message or the site's own answer says about the form: { said } it has it, { refused } it does not. */
export function heard(h, pageHost) {
  const base = (x) => x.split('.').slice(-2).join('.');
  for (const t of h.said) if (t.length < 200 && meant(t) && !NO.test(t) && !/submitting|sending|newsletter|subscri|cookie|free submission|get submitted/i.test(t) && /\b(submitted|submission (received|saved|created)|received your|successfully|success!|thank(s| you)|added to (the )?(queue|directory))\b/i.test(t)) return { said: t };
  for (const n of h.net.filter((x) => base(x.host) === base(pageHost) || /supabase|convex|firebase|formspree|tally|airtable/.test(x.host))) {
    const m = n.body.match(/"(?:message|error|detail|msg|description)"\s*:\s*"([^"]{4,200})"/i)?.[1];
    if (n.status >= 400 && n.status !== 404) return { refused: `the site answered ${n.status}${m ? `: ${m}` : ''}` };
    if (n.status < 300 && m && meant(m) && !NO.test(m) && /submitted|received|success|thank|review|added/i.test(m)) return { said: m };
  }
  const t = h.said.find((x) => x.length < 160 && NO.test(x) && !/required fields? (are )?marked/i.test(x));
  if (t) return { refused: t };
  // No words at all, but the site's own server took the request that carried the form. Not its counters and trackers.
  const took = carried(h, pageHost).find((n) => n.status >= 200 && n.status < 300 && !/"(error|errors)"\s*:\s*(?!null|\[\]|\{\}|""|false)|"(success|ok)"\s*:\s*false/i.test(n.body));
  return took ? { took: `The site accepted the form (its server answered ${took.status} at ${(took.path ?? '').slice(0, 60)})` } : {};
}
/** Fields the browser itself would not send the form without. Only when what was typed is still there. */
export const stopped = (q, filled) => (filled.some((n) => q.fields.find((f) => f.n === n)?.value) ? q.fields.filter((f) => f.stops && !filled.includes(f.n)).map((f) => `${(f.label || f.hint || f.name).slice(0, 60)}: ${f.stops}`) : []);

/** The free way on, where a plan has to be picked after the form. */
export const freeWay = (p, seen) => p.buttons.find((b) => !b.off && !seen.has(`${p.url}|${b.text}`) && has(/\bfree\b|no,? thanks|skip|maybe later|not now|continue without/i, b.text) && !has(/free (tools?|trial|seo|guide)|\$[1-9]/i, b.text)) ?? null;

/** What the form complains about, if it does. */
export function complaints(before, after) {
  const bad = after.fields.filter((f) => f.bad).map((f) => f.label || f.name);
  const old = before.text;
  const said = [...after.text.matchAll(/[^.!?\n]{0,60}(is required|required field|please (enter|fill|select|choose|provide|add|upload|answer|complete)|invalid|must be|too (short|long)|already (exists|registered|taken|in use|been submitted|listed)|submission failed|there was (a |an )?(problem|error)|something went wrong|can(no|.)t be blank|at least (one|\d+)|answer the (math|question)|incorrect (answer|captcha))[^.!?\n]{0,80}/gi)].map((m) => m[0].trim()).filter((q) => !old.includes(q));
  return [...new Set([...bad, ...said])].slice(0, 4);
}

/** Past a wall of Google and GitHub buttons: the one that offers an address and a password, or a mailed link. */
export function emailWay(p, tried) {
  return p.buttons.find((b) => !b.off && !tried.has(`email|${p.url}|${b.text}`) && has(/(continue|sign[ -]?(in|up)|log[ -]?in|register|join) (with|via|using) (your )?(e-?mail|password|a? ?(magic )?link|code)|^(use|with|or) (your )?e-?mail|e-?mail (instead|address|and password|me a)|^e-?mail$|other (sign[ -]?in )?options/i, b.text)) ?? null;
}

/** Where directories usually keep their form, for a page that links to none. Same site only. */
export function guesses(url) {
  const u = new URL(url);
  const here = u.pathname.replace(/\/+$/, '');
  return ['/submit', '/add', '/submit-tool', '/submit-startup', '/submit-product', '/launch', '/get-listed', '/add-tool', '/add-listing', '/submit-a-tool', '/submit-your-tool', '/new'].filter((x) => x !== here).map((x) => `${u.origin}${x}`);
}

/** The directory says it already has this product: what was sent before did arrive. Never about an account's address. */
export function already(before, after, extra = '') {
  const old = before.text;
  const re = /[^.!?\n]{0,80}\b(url|site|website|domain|product|tool|app|startup|project|listing|submission|link|it)\b[^.!?\n]{0,60}\b(already|has been|was) (been )?(exists?|submitted|added|listed|registered|in (our|the) (directory|database|queue|list|system))[^.!?\n]{0,60}|[^.!?\n]{0,60}\b(already (submitted|listed|in (our|the) (directory|database|queue))|duplicate (submission|entry|listing|url))[^.!?\n]{0,60}/gi;
  for (const m of `${after.text}\n${extra}`.matchAll(re)) {
    const q = m[0].trim();
    if (!old.includes(q) && !/e-?mail|account|user ?name|address|password|sign|log[ -]?in/i.test(q)) return q.slice(0, 240);
  }
  return null;
}

/** "What is 3 + 4?": the small sum some forms ask instead of a CAPTCHA. The answer, or null when it asks none. */
export function sum(f) {
  const w = `${f.label} ${f.hint}`;
  const m = w.match(/(\d{1,3})\s*([+\-−x×*])\s*(\d{1,3})\s*(=|\?)?/i);
  // Said to be a sum, or written as one ("3 + 4 = ?"): a range such as "5-10 people" is neither.
  if (!m || !(/math|equation|\bsum\b|human|robot|spam|captcha/i.test(w) || m[4])) return null;
  const [a, b] = [Number(m[1]), Number(m[3])];
  return String(m[2] === '+' ? a + b : /[-−]/.test(m[2]) ? a - b : a * b);
}
