// What a page is and what can be filled in on it, read by ordinary code.

/** Runs in the page: tags each usable control with data-sf and describes it. Returns a JSON string. */
export const READ = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const txt = (e) => (e ? (e.innerText || e.textContent || '') : '').replace(/\\s+/g, ' ').trim();
  const label = (e) => {
    const by = (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map((i) => i && txt(document.getElementById(i))).filter(Boolean).join(' ');
    const own = [...(e.labels || [])].map(txt).filter(Boolean).join(' ');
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
      options: type === 'select' ? [...e.options].map((o) => txt(o)).filter(Boolean).slice(0, 80) : undefined, form: e.form ? [...document.forms].indexOf(e.form) : -1, bad: e.getAttribute('aria-invalid') === 'true' });
  }
  for (const e of document.querySelectorAll('button,input[type=submit],input[type=button],[role=button],a[href]')) {
    const t = (txt(e) || e.value || e.getAttribute('aria-label') || '').slice(0, 80);
    if (!t || !vis(e) || e.disabled) continue;
    const link = e.tagName === 'A' ? e.href : null;
    if (link && !/submit|add|list|post|sign|log ?in|register|join|get started|continue|free|account|launch/i.test(t)) continue;
    e.setAttribute('data-sf', ++n);
    buttons.push({ n, text: t, link, submit: e.type === 'submit', form: e.form ? [...document.forms].indexOf(e.form) : -1 });
    if (buttons.length > 60) break;
  }
  const frames = [...document.querySelectorAll('iframe')].filter(vis).map((f) => f.src);
  const captcha = frames.some((s) => /recaptcha\\/(api2|enterprise)\\/anchor(?!.*size=invisible)|hcaptcha\\.com|challenges\\.cloudflare\\.com|arkoselabs|funcaptcha/i.test(s)) || [...document.querySelectorAll('.g-recaptcha:not([data-size=invisible]),.h-captcha,.cf-turnstile')].some(vis);
  return JSON.stringify({ url: location.href, title: document.title, text: txt(document.body).slice(0, 12000), fields, buttons, captcha });
})()`;

const has = (re, s) => re.test(s || '');
const words = (f) => `${f.label} ${f.hint} ${f.name.replace(/[_\-[\].]+|(?<=[a-z])(?=[A-Z])/g, ' ')}`.toLowerCase();

/** The approved fact a field asks for, by its own words. Null when the words do not settle it. */
export function factFor(f) {
  const w = words(f);
  if (f.type === 'password') return 'account.password';
  if (f.type === 'file') return has(/logo|icon|avatar|image|thumbnail/, w) && !has(/screenshot|gallery|cover|banner|video/, w) ? 'logo' : null;
  if (has(/coupon|promo code|discount|search|referr|captcha|phone|budget|newsletter/, w)) return null;
  if (has(/twitter|\bx (handle|account|profile|url|link)|@handle/, w)) return 'fact.x';
  if (has(/github/, w)) return 'fact.github';
  if (has(/linkedin/, w)) return 'fact.linkedin';
  if (has(/video|youtube|demo|screenshot|affiliate|facebook|instagram|discord|docs|privacy|terms/, w)) return null;
  if (f.type === 'email' || has(/e-?mail/, w)) return 'account.email';
  if (has(/user ?name|handle/, w)) return 'account.username';
  if (has(/logo|icon/, w)) return 'logo';
  if (has(/tag ?line|one[- ]liner|slogan|headline|short (pitch|summary)|subtitle|in one sentence/, w)) return 'tagline';
  if (has(/short desc|brief|summary/, w)) return 'short_description';
  if (f.type === 'textarea' || f.type === 'editor' ? has(/desc|about|detail|tell us|what (does|is)|overview|pitch/, w) : has(/description/, w)) return f.max && f.max <= 200 ? 'short_description' : 'description';
  if (f.type === 'url' || has(/website|web site|\burl\b|homepage|landing page|domain|\blink\b/, w)) return 'url';
  if (has(/(your|full|first|last|founder|maker|contact|submitter|author)('s)? ?name|^name of founder/, w)) return 'fact.founder';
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
const OAUTH = /(continue|sign ?(in|up)|log ?in|register) (with|via|using) |^(google|github|twitter|x|linkedin|apple|microsoft)$/i;

export function kind(p) {
  const pass = p.fields.filter((f) => f.type === 'password');
  const facts = new Set(p.fields.map(factFor));
  const product = ['url', 'name', 'tagline', 'description', 'short_description'].filter((k) => facts.has(k)).length;
  if (has(/checkout\.stripe|paypal\.com|lemonsqueezy|paddle\.com|gumroad\.com\/checkout/, p.url)) return 'payment';
  if (has(/just a moment|verify(ing)? you are human|checking your browser|attention required/i, `${p.title} ${p.text.slice(0, 300)}`) && p.fields.length < 3) return 'challenge';
  if (has(/access denied|403 forbidden|you have been blocked|error 1020/i, `${p.title} ${p.text.slice(0, 300)}`) && !p.fields.length) return 'blocked';
  if (product >= 2 && !pass.length) return 'product_form';
  if (pass.length) return pass.length > 1 || has(/sign ?up|create (an |your )?account|register|join/i, `${p.title} ${p.url} ${p.buttons.filter((b) => b.submit).map((b) => b.text).join(' ')}`) ? 'signup' : 'login';
  if (facts.has('account.email') && product === 0 && p.fields.length <= 3 && has(/sign|log ?in|magic|continue|account|code/i, `${p.title} ${p.url} ${p.buttons.map((b) => b.text).join(' ')}`)) return 'email_login';
  if (p.fields.length && p.fields.length <= 8 && p.fields.some((f) => has(/code|otp|digit/, words(f)) || f.max === 1)) return 'code';
  if (product === 1 && facts.has('url')) return 'product_form';
  if (p.buttons.some((b) => OAUTH.test(b.text)) && !p.fields.some((f) => f.type !== 'checkbox')) return 'sso';
  return 'other';
}

/** The button that sends the form the filled fields are in. */
export function submitButton(p, filled) {
  const forms = filled.map((n) => p.fields.find((f) => f.n === n)?.form).filter((x) => x !== undefined);
  const form = forms.sort((a, b) => forms.filter((x) => x === b).length - forms.filter((x) => x === a).length)[0];
  const score = (b) => {
    if (b.link || OAUTH.test(b.text) || isPaidButton(b.text) || has(/cancel|back|reset|search|subscribe|log ?out|upload|add (another|more)|preview|close|menu/i, b.text)) return -1;
    return (b.submit ? 3 : 0) + (b.form === form && form !== -1 ? 3 : 0) + (has(/submit|send|publish|list (my|your|it)|add (my|your|tool|product|startup|site)|launch/i, b.text) ? 4 : 0) + (has(/next|continue|save|create|sign ?up|register|log ?in|sign ?in|verify|confirm|get started/i, b.text) ? 2 : 0) + (has(/free/i, b.text) ? 2 : 0);
  };
  return p.buttons.map((b) => [score(b), b]).filter(([s]) => s > 1).sort((a, b) => b[0] - a[0])[0]?.[1] ?? null;
}

/** A link or button that leads toward the submission form. */
export function wayIn(p, seen) {
  const fresh = p.buttons.filter((b) => !isPaidButton(b.text) && !seen.has(`${p.url}|${b.text}`) && !OAUTH.test(b.text));
  return fresh.find((b) => has(/submit|add (your|a|my)|list (your|a|my)|(new|post a) (listing|product|tool)|launch (your|now|a)/i, b.text)) ?? fresh.find((b) => has(/sign ?up|create (an )?account|register|get started|join/i, b.text)) ?? fresh.find((b) => has(/free/i, b.text)) ?? fresh.find((b) => has(/^(sign|log) ?in$/i, b.text)) ?? null;
}

const DONE = /(thank(s| you)[^.!?\n]{0,120}|[^.!?\n]{0,80}(successfully (submitted|added|sent|received|listed|created)|(has|have) been (submitted|received|added|sent|listed)|submission (received|sent|complete|successful|confirmed)|we('| wi)ll (review|get back|be in touch|email)|(pending|under|in|awaiting) (review|approval|moderation)|in the (review )?queue|is (now )?live)[^.!?\n]{0,120})/gi;
/** The directory's words that it has the submission: only ones that were not on the page before it was sent. */
export function confirmation(before, after) {
  const old = before.text.toLowerCase();
  for (const m of after.text.matchAll(DONE)) {
    const q = m[0].trim();
    if (!old.includes(q.toLowerCase()) && !/thank(s| you) for (visiting|your interest|subscribing)|cookie|newsletter/i.test(q)) return q.slice(0, 280);
  }
  return null;
}
/** What the form complains about, if it does. */
export function complaints(before, after) {
  const bad = after.fields.filter((f) => f.bad).map((f) => f.label || f.name);
  const old = before.text;
  const said = [...after.text.matchAll(/[^.!?\n]{0,60}(is required|required field|please (enter|fill|select|choose|provide|add|upload)|invalid|must be|too (short|long)|already (exists|registered|taken|in use|been submitted|listed))[^.!?\n]{0,80}/gi)].map((m) => m[0].trim()).filter((q) => !old.includes(q));
  return [...new Set([...bad, ...said])].slice(0, 4);
}
