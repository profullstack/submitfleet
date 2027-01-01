import { createPasskey, passkeysSupported } from './webauthn.js';

// ── Tiny DOM helpers: every value goes in as text, never as HTML ──
const $ = (s, root = document) => root.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const fmt = (n) => (n == null ? '–' : Intl.NumberFormat(undefined, { notation: n >= 10000 ? 'compact' : 'standard' }).format(n));
const when = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(t._t);
  t._t = setTimeout(() => (t.style.display = 'none'), 3200);
}

async function api(path, opts = {}) {
  const res = await fetch(path.startsWith('/api') ? path : `/api/v1${path}`, {
    credentials: 'same-origin',
    ...opts,
    headers: { ...(opts.body && !(opts.body instanceof Blob) ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) },
  });
  if (res.status === 401) {
    location.assign(`/login?next=${encodeURIComponent(location.pathname)}`);
    throw new Error('signed out');
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw Object.assign(new Error((data && (data.message || data.error)) || `HTTP ${res.status}`), { code: data && data.error });
  return data;
}
async function upgrade(btn, plan) {
  btn.disabled = true;
  try {
    location.assign((await post('/billing/checkout', { plan })).url);
  } catch (e) {
    btn.disabled = false;
    toast(e.message);
  }
}
const upgradeButton = (label, plan = 'pro', cls = 'btn primary') => h('button', { class: cls, type: 'button', onclick: (e) => upgrade(e.currentTarget, plan) }, label);
const fullButton = (plan, cls) => upgradeButton(`Full launch: $${plan.full_price_usd}`, 'full', cls);
const post = (p, body) => api(p, { method: 'POST', body: JSON.stringify(body ?? {}) });

async function copy(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
    return true;
  } catch {
    // Clipboard blocked (permissions, insecure context): show the text selected instead.
    const ta = h('textarea', { class: 'token', readonly: true, rows: 4 });
    ta.value = text;
    const dlg = h('div', { class: 'notice warn' }, 'Copy is blocked here. The text is selected: copy it manually.', ta);
    $('#view').prepend(dlg);
    ta.focus();
    ta.select();
    return false;
  }
}

const STATE = {
  needs_human: ['Your turn', 'amber'],
  queued: ['Queued', 'blue'],
  executing: ['Submitting', 'blue'],
  uncertain: ['Checking', 'amber'],
  submitted: ['Submitted', 'blue'],
  scheduled: ['Scheduled', 'blue'],
  under_review: ['In review', 'blue'],
  published_verified: ['Live', 'green'],
  rejected: ['Rejected', 'red'],
  removal_observed: ['Removed', 'red'],
  failed: ['Skipped', ''],
  canceled: ['Canceled', ''],
};
const pill = (state, reason) => {
  const [label, color] = STATE[state] || [state, ''];
  return h('span', { class: `pill ${color}`, title: reason || '' }, state === 'failed' && reason && !reason.startsWith('skipped') ? 'Failed' : label);
};
// With automatic submission on, a prepared submission is ours to file. Only 'person' asks anything of the owner.
const AUTO = {
  queued: ['In line', 'blue'],
  working: ['Filing now', 'blue'],
  sent: ['Sent, not confirmed', 'amber'],
  held: ['Campaign paused', ''],
  person: ['Your turn', 'amber'],
  waiting: ['Your turn', 'amber'],
  closed: ['Cannot be filed', ''],
};
const standingPill = (i) => {
  if (i.state !== 'needs_human' || !i.auto) return pill(i.state, i.reason_code);
  const [label, color] = AUTO[i.auto.state];
  return h('span', { class: `pill ${color}`, title: i.auto.why || '' }, label);
};
const CHANNELS = [
  ['directory', 'Directories'],
  ['product-launch-site', 'Launch sites'],
  ['citation', 'Business citations'],
  ['community', 'Communities'],
  ['newsletter', 'Newsletters'],
  ['subreddit', 'Subreddits'],
  ['marketplace', 'Marketplaces'],
];
const channelName = (c) => (CHANNELS.find((x) => x[0] === c) || [c, c])[1];
const PRICING = { source_labeled_free: ['Free', 'green'], verified_free: ['Free (verified)', 'green'], paid: ['Paid', 'red'], conditional_free: ['Conditions', 'amber'], unknown: ['Price unknown', ''] };
const pricePill = (p) => h('span', { class: `pill ${PRICING[p]?.[1] || ''}` }, PRICING[p]?.[0] || p);
const logoEl = (p, cls = 'logo') =>
  p.logo_path ? h('img', { class: cls, src: `/p/${p.id}/logo?v=${encodeURIComponent(p.updated_at)}`, alt: '' }) : h('div', { class: cls }, (p.name || p.url || '?').replace(/^https?:\/\/(www\.)?/, '').charAt(0).toUpperCase());

function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub ? h('p', {}, sub) : null), actions.length ? h('div', { class: 'btn-row' }, actions) : null);
}
const link = (href, text, cls) => h('a', { href, class: cls, 'data-link': true }, text);

// ── Router ──
const routes = [
  [/^\/app\/?$/, home],
  [/^\/app\/products\/?$/, productsPage],
  [/^\/app\/products\/new$/, newProduct],
  [/^\/app\/products\/([\w-]+)\/launch$/, launchPage],
  [/^\/app\/products\/([\w-]+)$/, productPage],
  [/^\/app\/campaigns\/?$/, campaignsPage],
  [/^\/app\/campaigns\/([\w-]+)$/, campaignPage],
  [/^\/app\/destinations\/?$/, destinationsPage],
  [/^\/app\/settings\/?$/, settingsPage],
  [/^\/app\/invites\/?$/, invitesPage],
];
let me = null;
async function render() {
  const path = location.pathname;
  const view = $('#view');
  const section = path.split('/')[2] || 'home';
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === section) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  for (const [re, fn] of routes) {
    const m = path.match(re);
    if (m) {
      view.replaceChildren(h('div', { class: 'skeleton' }, 'Loading…'));
      try {
        const node = await fn(...m.slice(1));
        view.replaceChildren(node);
      } catch (e) {
        if (e.message !== 'signed out') view.replaceChildren(h('div', { class: 'notice bad' }, e.message));
      }
      window.scrollTo(0, 0);
      return;
    }
  }
  view.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Not found'), link('/app', 'Back to overview', 'btn')));
}
function go(path) {
  history.pushState(null, '', path);
  render();
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/app"]');
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && a.target !== '_blank') {
    e.preventDefault();
    go(a.getAttribute('href'));
  }
});
window.addEventListener('popstate', render);

// ── Overview ──
/** One line about the plan on the overview: Pro and its price are not a secret kept in Settings. */
function planLine(plan) {
  if (!plan || !plan.billing || plan.admin || plan.pro_active) return null;
  return h('div', { class: 'card' },
    h('p', {}, h('span', { class: 'pill' }, 'Free'), ` ${plan.free_left} of ${plan.free_submissions} free prepared submissions left. `,
      h('b', {}, `Pro is $${plan.price_usd} for ${plan.price_days} days`), ': we submit to directories for you. ', h('b', {}, `Full launch is $${plan.full_price_usd}`), ': the whole catalog, with no cap. Nothing renews by itself.'),
    h('div', { class: 'btn-row' }, fullButton(plan), upgradeButton('Get Pro', 'pro', 'btn'), h('a', { href: '/pricing', target: '_blank' }, 'Compare plans'), link('/app/settings#code', 'Have a code?')));
}

async function home() {
  const [products, campaigns, queue, plan] = await Promise.all([api('/products'), api('/campaigns'), api('/human-queue'), api('/plan').catch(() => null)]);
  const welcome = new URLSearchParams(location.search).get('welcome');
  const root = h('div');
  if (welcome) {
    history.replaceState(null, '', '/app');
    root.append(
      h('div', { class: 'notice ok' }, 'Your account is ready. ', passkeysSupported() ? h('span', {}, 'Add a passkey in ', link('/app/settings', 'Settings'), ' for one-tap sign-in next time.') : null),
    );
  }
  if (!products.length) {
    root.append(
      h('div', { class: 'card empty' },
        h('h2', {}, 'Add your first product'),
        h('p', {}, 'Paste your product URL. SubmitFleet drafts the listing details from your page, you review them once, then pick where to launch.'),
        link('/app/products/new', 'Add a product', 'btn primary lg')),
    );
    const firstLine = planLine(plan);
    if (firstLine) root.append(firstLine);
    return root;
  }
  // One count for the whole workspace: the campaign cards below only show the latest eight.
  const o = await api('/overview').catch(() => null);
  const statuses = await Promise.all(campaigns.slice(0, 8).map((c) => api(`/campaigns/${c.id}/status`)));
  const waiting = o ? o.waiting : queue.filter((q) => q.state === 'needs_human').length;
  const live = o ? o.live : statuses.reduce((n, s) => n + (s.intents.published_verified || 0), 0);
  const submitted = o ? o.submitted : statuses.reduce((n, s) => n + (s.intents.submitted || 0) + (s.intents.scheduled || 0) + (s.intents.under_review || 0), 0);
  const kpi = (n, label) => h('div', { class: 'card kpi' }, h('b', {}, fmt(n)), h('span', {}, label));
  root.append(
    pageHead('Overview', null, link('/app/products/new', 'Add product', 'btn')),
    h('div', { class: o?.automatic ? 'grid4' : 'grid3' },
      o?.automatic ? kpi(o.queued + o.working, o.working ? `in line, ${fmt(o.working)} being filed now` : 'in line to be submitted for you') : null,
      kpi(submitted, 'submitted, awaiting review'),
      kpi(live, 'live listings'),
      kpi(waiting, 'waiting for you')),
    o?.automatic ? autoLine(o) : null,
    h('div', { class: 'section-title' }, 'Products'),
    h('div', { class: 'grid2' }, products.map(productCard)),
  );
  if (campaigns.length) {
    root.append(h('div', { class: 'section-title' }, 'Recent campaigns'), campaignList(campaigns.slice(0, 8), statuses, products));
  }
  const line = planLine(plan);
  if (line) root.append(h('div', { class: 'section-title' }, 'Plan'), line);
  return root;
}

/** What automatic submission did with the rest: nothing here is asked of the owner. */
function autoLine(o) {
  const parts = [];
  if (o.sent) parts.push(`${fmt(o.sent)} sent, the site did not say it has them`);
  if (o.held) parts.push(`${fmt(o.held)} in campaigns that are paused or not started`);
  if (!parts.length && !o.closed) return null;
  return h('div', { class: 'card' },
    parts.length ? h('p', { class: 'small' }, `${parts.join(' · ')}.`) : null,
    o.closed ? h('p', { class: 'small' }, h('b', {}, `${fmt(o.closed)} closed to automatic submission: `), o.closed_why.map((w) => `${fmt(w.n)} ${w.why}`).join(' · '), '. ', o.person ? `${fmt(o.person)} of them you can finish yourself: open one under Your turn in its campaign and we hand you a browser with the form filled in.` : 'Nothing is asked of you.') : null);
}

function productCard(p) {
  return h('a', { href: `/app/products/${p.id}`, class: 'card-link' },
    h('div', { class: 'card product-card' }, logoEl(p),
      h('div', { class: 'meta' }, h('b', {}, p.name || p.url), h('span', {}, p.tagline || p.url)),
      p.approved_at ? h('span', { class: 'pill green' }, 'Ready') : h('span', { class: 'pill amber' }, 'Needs review')));
}

function campaignList(campaigns, statuses, products) {
  return sizeBars(h('div', { class: 'list' }, campaigns.map((c, i) => {
    const st = statuses[i]?.intents || {};
    const total = Object.values(st).reduce((a, b) => a + b, 0) || c.executable_count;
    const live = st.published_verified || 0;
    const sub = (st.submitted || 0) + (st.scheduled || 0) + (st.under_review || 0);
    const skip = (st.failed || 0) + (st.rejected || 0) + (st.canceled || 0);
    const todo = st.needs_human || 0;
    const p = products.find((x) => x.id === c.product_id);
    return h('a', { href: `/app/campaigns/${c.id}`, class: 'card-link' },
      h('div', { class: 'item' }, p ? logoEl(p, 'fav') : h('span'),
        h('div', {},
          h('div', { class: 'title' }, `${p?.name || 'Campaign'} · ${fmt(total)} destinations`),
          h('div', { class: 'progress', 'data-total': total }, h('i', { class: 'live', 'data-w': live }), h('i', { class: 'sub', 'data-w': sub }), h('i', { class: 'skip', 'data-w': skip })),
          h('div', { class: 'sub' }, h('span', {}, `${todo} not submitted yet · ${sub} submitted · ${live} live`), h('span', {}, `· started ${when(c.created_at)}`))),
        h('span', { class: 'pill' }, c.status.replace(/_/g, ' '))));
  })));
}
// Width via CSSOM (allowed by CSP), not inline style attributes.
function sizeBars(node) {
  queueMicrotask(() => {
    for (const bar of document.querySelectorAll('.progress')) {
      const parts = [...bar.children];
      const total = Number(bar.dataset.total) || parts.reduce((n, p) => n + Number(p.dataset.w || 0), 0);
      for (const p of parts) p.style.width = total ? `${(100 * Number(p.dataset.w || 0)) / total}%` : '0';
    }
  });
  return node;
}

// ── Products ──
async function productsPage() {
  const products = await api('/products');
  return h('div', {}, pageHead('Products', 'Everything you launch, each with one approved profile.', link('/app/products/new', 'Add product', 'btn primary')),
    products.length ? h('div', { class: 'grid2' }, products.map(productCard)) : h('div', { class: 'card empty' }, h('p', {}, 'No products yet.'), link('/app/products/new', 'Add a product', 'btn primary')));
}

function productForm(p, onSave, submitLabel) {
  const f = (name, label, el, hint) => h('div', { class: 'field' }, h('label', { for: name }, label), el, hint ? h('div', { class: 'hint' }, hint) : null);
  const input = (name, value, type = 'text', extra = {}) => h('input', { id: name, name, type, value: value ?? '', ...extra });
  const facts = p.facts || {};
  const desc = h('textarea', { id: 'description', name: 'description', rows: 6, maxlength: 5000 });
  desc.value = p.description || '';
  const pricing = h('select', { id: 'pricing_model', name: 'pricing_model' }, ['', 'Free', 'Freemium', 'Paid', 'Free trial', 'Open source'].map((o) => h('option', { value: o }, o || 'Choose…')));
  pricing.value = facts.pricing_model || '';
  const form = h('form', { class: 'card', novalidate: true },
    f('url', 'Website', input('url', p.url, 'url', { required: true, readonly: p.id ? true : null })),
    h('div', { class: 'grid2' },
      f('name', 'Product name', input('name', p.name, 'text', { maxlength: 80, required: true })),
      f('tagline', 'Tagline', input('tagline', p.tagline, 'text', { maxlength: 120 }), 'One line. Most forms cut at 60 characters.')),
    f('description', 'Description', desc, 'Plain text, a few sentences. A 160-character version is made for you.'),
    h('div', { class: 'grid2' },
      f('categories', 'Categories', input('categories', (p.categories || []).join(', '), 'text', { placeholder: 'productivity, saas, ai' }), 'Comma separated. Used to match destinations.'),
      f('contact_email', 'Contact email', input('contact_email', p.contact_email, 'email'), 'Shown on listings that ask for one.')),
    h('div', { class: 'grid3' },
      f('pricing_model', 'Pricing', pricing),
      f('x', 'X / Twitter', input('x', facts.x, 'text', { placeholder: '@handle' })),
      f('github', 'GitHub', input('github', facts.github, 'url', { placeholder: 'https://github.com/…' }))),
    f('founder', 'Founder or maker', input('founder', facts.founder, 'text', { maxlength: 80 })),
    h('div', { id: 'form-msg' }),
    h('button', { class: 'btn primary', type: 'submit' }, submitLabel));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = (k) => form.elements[k].value.trim();
    if (!v('url') || !v('name')) return form.querySelector('#form-msg').replaceChildren(h('div', { class: 'notice bad' }, 'Website and product name are required.'));
    const body = {
      url: v('url'),
      name: v('name'),
      tagline: v('tagline') || null,
      description: v('description') || null,
      categories: v('categories').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 20),
      contact_email: v('contact_email') || null,
      facts: Object.fromEntries(['pricing_model', 'x', 'github', 'founder'].map((k) => [k, v(k)]).filter(([, x]) => x)),
    };
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await onSave(body);
    } catch (err) {
      form.querySelector('#form-msg').replaceChildren(h('div', { class: 'notice bad' }, err.message));
      btn.disabled = false;
    }
  });
  return form;
}

async function newProduct() {
  const root = h('div', {}, h('div', { class: 'crumbs' }, link('/app/products', '← Products')), pageHead('Add a product', 'Start from your URL. Nothing is sent anywhere until you approve it.'));
  const urlInput = h('input', { type: 'url', placeholder: 'https://your-product.com', id: 'start-url', required: true });
  const msg = h('div');
  const holder = h('div');
  let icon = null;
  let iconCandidates = [];
  const fetchBtn = h('button', { class: 'btn primary', type: 'submit' }, 'Fetch details');
  const start = h('form', { class: 'card stack' }, h('label', { for: 'start-url' }, 'Product URL'), h('div', { class: 'btn-row' }, urlInput, fetchBtn), msg,
    h('button', { class: 'btn ghost sm', type: 'button', onclick: () => showForm({ url: urlInput.value.trim() }) }, 'Skip and fill in by hand'));
  const showForm = (draft) => {
    const iconBox = icon ? h('div', { class: 'card product-card stack' }, h('img', { class: 'logo lg', src: icon, alt: '' }), h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'use-icon', checked: true }), 'Use this as the logo')) : null;
    holder.replaceChildren(
      h('div', { class: 'section-title' }, 'Review the details'),
      iconBox,
      productForm(draft, async (body) => {
        const p = await post('/products', body);
        if (icon && document.getElementById('use-icon')?.checked) await post(`/products/${p.id}/logo/from-url`, { urls: iconCandidates }).catch(() => toast('Logo could not be fetched; upload one on the next page.'));
        go(`/app/products/${p.id}`);
      }, 'Save product'),
    );
    start.hidden = true;
  };
  start.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = urlInput.value.trim();
    if (!/^https?:\/\//.test(url)) return msg.replaceChildren(h('div', { class: 'notice bad' }, 'Enter the full URL, starting with https://'));
    fetchBtn.disabled = true;
    fetchBtn.textContent = 'Reading your page…';
    try {
      const facts = await post('/products/extract', { url });
      icon = facts.icon_url;
      iconCandidates = facts.icon_candidates || (icon ? [icon] : []);
      showForm({ url, name: facts.name, tagline: facts.tagline, description: facts.description, facts: { x: facts.x, github: facts.github } });
    } catch (err) {
      msg.replaceChildren(h('div', { class: 'notice warn' }, `Could not read that page (${err.message}). Fill in the details by hand.`));
      showForm({ url });
    }
  });
  root.append(start, holder, massPastePanel());
  return root;
}

// ── Mass paste: launch many products at once, fully automated ──
const BATCH_STATE = {
  launched: ['green', 'Launched'],
  created: ['amber', 'Ready, nothing to submit'],
  exists: ['amber', 'Already added'],
  skipped: ['', 'Duplicate line'],
  failed: ['red', 'Failed'],
  queued: ['', 'Waiting'],
  running: ['', 'Working…'],
};
function batchRow(url) {
  const pill = h('span', { class: 'pill' }, BATCH_STATE.queued[1]);
  const detail = h('span', { class: 'sub' }, '');
  const el = h('div', { class: 'dest-row' }, h('div', { class: 'd' }, h('b', {}, url), detail), h('div', { class: 'nums' }, pill));
  const set = (state, r = {}) => {
    const [cls, label] = BATCH_STATE[state] || BATCH_STATE.failed;
    pill.className = `pill ${cls}`.trim();
    pill.textContent = label;
    detail.replaceChildren();
    if (state === 'launched' && r.campaign_id) detail.append(h('a', { href: `/app/campaigns/${r.campaign_id}` }, `${r.queued ?? 0} queued — view campaign`));
    else if (r.product_id) {
      detail.append(h('a', { href: `/app/products/${r.product_id}` }, 'view product'));
      if (r.error) detail.append(document.createTextNode(` — ${r.error}`));
    } else if (r.error) detail.append(document.createTextNode(r.error));
  };
  // A note under a row that is still running, e.g. while it waits to try again.
  const wait = (text) => detail.replaceChildren(document.createTextNode(text));
  return { el, set, wait };
}
function massPastePanel() {
  const area = h('textarea', { rows: 8, placeholder: 'https://one-product.com\nanother-product.com\nthird.com/launch', class: 'token' });
  const unknown = h('input', { type: 'checkbox' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Launch all');
  const summary = h('div', { class: 'small muted' });
  const listEl = h('div', { class: 'list' });
  // The server keeps the list and works through it, so this page only shows how far it is: close it, reload
  // it, or lose the connection, and every line is still launched.
  let rows = [];
  const show = (l) => {
    if (rows.length !== l.items.length || rows[0]?.batch !== l.batch_id) {
      rows = l.items.map((i) => ({ ...batchRow(i.input), batch: l.batch_id, state: null }));
      listEl.replaceChildren(...rows.map((r) => r.el));
    }
    l.items.forEach((i, n) => { if (rows[n].state !== i.state) { rows[n].state = i.state; rows[n].set(i.state, i); } });
    const count = (...k) => l.items.filter((i) => k.includes(i.state)).length;
    summary.textContent = `${l.items.length - l.left}/${l.items.length} done: ${count('launched')} launched, ${count('created', 'exists', 'skipped')} nothing new to submit, ${count('failed')} failed.${l.left ? ' You can close this page.' : ''}`;
    btn.disabled = l.left > 0;
  };
  const follow = async () => {
    for (let first = true; first || listEl.isConnected; first = false) {
      try {
        const l = await api('/launch-list');
        if (!l.items.length) return;
        show(l);
        if (!l.left) return;
      } catch { /* the server is restarting: the list is safe there */ }
      await new Promise((r) => setTimeout(r, 3000));
    }
  };
  const run = async () => {
    const urls = [...new Set(area.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
    if (!urls.length) return toast('Paste at least one URL or domain.');
    if (urls.length > 1000) return toast(`That is ${fmt(urls.length)} lines. Paste up to 1,000 at a time.`);
    btn.disabled = true;
    summary.textContent = 'Saving the list…';
    try {
      show(await post('/launch-list', { urls, include_unknown_pricing: unknown.checked }));
      area.value = '';
      toast(`${fmt(urls.length)} saved. Launching them now.`);
      await follow();
    } catch (e) {
      // The list stays in the box, so nothing has to be pasted again.
      summary.textContent = `Not saved: ${e.message}. Your list is still here; press Launch all again.`;
      btn.disabled = false;
    }
  };
  const form = h('form', { class: 'card stack' },
    h('div', { class: 'section-title' }, 'Add many at once'),
    h('p', { class: 'muted' }, 'One URL or domain per line. Each one is read, created, approved and started on the 150 free directories most likely to take it. No further clicks. The list is saved first, so you can close this page while it runs.'),
    area,
    h('label', { class: 'check' }, unknown, 'Also include directories whose price we have not verified'),
    h('div', { class: 'btn-row' }, btn, summary),
    listEl);
  form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
  const box = h('details', { class: 'batch' }, h('summary', {}, 'Have a list? Paste many at once'), form);
  api('/launch-list').then((l) => { if (l.left) { box.open = true; show(l); void follow(); } }).catch(() => {});
  return box;
}

async function listingsCard(id) {
  const list = h('div', { class: 'list' });
  const draw = async () => {
    const rows = await api(`/products/${id}/listings`);
    list.replaceChildren(...(rows.length ? rows.map((l) => h('div', { class: 'item' },
      l.badge_url ? h('img', { src: l.badge_url, alt: '', height: 28, loading: 'lazy' }) : h('span'),
      h('div', {}, h('div', { class: 'title' }, l.name), h('a', { class: 'sub', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, l.url)),
      l.id.startsWith('lst_') ? h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { await api(`/products/${id}/listings/${l.id}`, { method: 'DELETE' }); draw(); } }, 'Remove') : h('span')))
      : [h('div', { class: 'item' }, h('span'), h('div', { class: 'muted' }, 'None yet.'), h('span'))]));
  };
  const url = h('input', { type: 'url', required: true, placeholder: 'https://directory.com/product/your-id', 'aria-label': 'Listing address' });
  const form = h('form', { class: 'btn-row' }, url, h('button', { class: 'btn', type: 'submit' }, 'Add listing'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await post(`/products/${id}/listings`, { url: url.value.trim() }); url.value = ''; await draw(); } catch (err) { toast(err.message); }
  });
  await draw();
  return h('div', { class: 'card stack' }, h('p', { class: 'muted small' }, 'The page each directory gave this product. Its own site can show these as badges.'), list, form);
}

/** Queue every directory in the catalog that fits, a step at a time so the count moves. */
async function fullLaunchCard(id) {
  const [plan, auto] = await Promise.all([api('/plan').catch(() => null), api('/auto').catch(() => null)]);
  if (!plan) return h('div');
  const said = h('div', { role: 'status', 'aria-live': 'polite' });
  const title = h('b', {}, 'Launch everywhere. ');
  if (plan.billing && !plan.admin && !plan.full_active) {
    return h('div', { class: 'card stack' }, h('p', {}, title, `Full launch queues every directory and launch site that fits this product, with no cap on automatic submissions for ${plan.full_days} days.`),
      h('div', { class: 'btn-row' }, fullButton(plan), h('a', { href: '/pricing', target: '_blank' }, 'What you get')));
  }
  const btn = h('button', { class: 'btn primary', type: 'button' }, 'Queue the whole catalog');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    let after = '';
    let queued = 0;
    try {
      do {
        said.replaceChildren(h('div', { class: 'notice info' }, `Queuing… ${fmt(queued)} so far. Keep this page open.`));
        const r = await post(`/products/${id}/full-launch`, { after });
        queued += r.queued;
        after = r.next;
      } while (after);
      said.replaceChildren(h('div', { class: 'notice ok' }, queued ? `${fmt(queued)} directories are in line. ` : 'Nothing new to queue: this product is already in line everywhere that fits. ', link('/app/campaigns', 'See campaigns')));
    } catch (e) {
      said.replaceChildren(h('div', { class: 'notice bad' }, `${e.message} ${queued ? `${fmt(queued)} are already in line. ` : ''}Press the button to carry on.`));
    }
    btn.disabled = false;
  });
  return h('div', { class: 'card stack' },
    h('p', {}, title, 'Puts this product in line at every directory and launch site that fits. Starting approves the list. Listing fees: $0. Press it again later to add new directories.'),
    auto && auto.available && !auto.enabled ? h('div', { class: 'notice warn' }, 'Automatic submission is off, so nothing is sent until you ', link('/app/settings', 'turn it on in Settings'), '.') : null,
    h('div', { class: 'btn-row' }, btn), said);
}

async function productPage(id) {
  const [p, campaigns] = await Promise.all([api(`/products/${id}`), api('/campaigns')]);
  const mine = campaigns.filter((c) => c.product_id === id);
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'sr', id: 'logo-file' });
  file.addEventListener('change', async () => {
    const f = file.files[0];
    if (!f) return;
    if (f.size > 1_000_000) return toast('Logo must be under 1 MB');
    try {
      await api(`/products/${id}/logo`, { method: 'PUT', body: f, headers: { 'content-type': f.type } });
      toast('Logo updated');
      render();
    } catch (e) {
      toast(e.message);
    }
  });
  const approve = async () => {
    await post(`/products/${id}/approve-facts`);
    toast('Approved');
    render();
  };
  const root = h('div', {},
    h('div', { class: 'crumbs' }, link('/app/products', '← Products')),
    h('div', { class: 'page-head' },
      h('div', { class: 'product-card' }, logoEl(p, 'logo lg'), h('div', { class: 'meta' }, h('h1', {}, p.name || p.url), h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.url))),
      h('div', { class: 'btn-row' }, h('label', { class: 'btn', for: 'logo-file' }, p.logo_path ? 'Change logo' : 'Upload logo'), file,
        p.approved_at ? link(`/app/products/${id}/launch`, 'Launch it', 'btn primary') : null)),
  );
  if (!p.approved_at) {
    root.append(h('div', { class: 'notice warn' }, h('b', {}, 'Review and approve these details. '), 'Every submission uses exactly what you approve here, so check spelling, claims and the description first. ',
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary sm', type: 'button', onclick: approve }, 'Approve details'))));
  } else {
    root.append(h('div', { class: 'notice ok' }, `Approved ${when(p.approved_at)}. Editing anything asks you to approve again.`), await fullLaunchCard(id));
  }
  root.append(
    productForm(p, async (body) => {
      const { url: _u, ...patch } = body;
      await api(`/products/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      toast('Saved. Approve the details again to launch.');
      render();
    }, 'Save changes'),
  );
  if (mine.length) {
    const statuses = await Promise.all(mine.map((c) => api(`/campaigns/${c.id}/status`)));
    root.append(h('div', { class: 'section-title' }, 'Campaigns'), campaignList(mine, statuses, [p]));
  }
  root.append(h('div', { class: 'section-title', id: 'listings' }, 'Live listings'), await listingsCard(id));
  return root;
}

// ── Launch planner ──
async function launchPage(id) {
  const p = await api(`/products/${id}`);
  if (!p.approved_at) {
    go(`/app/products/${id}`);
    return h('div');
  }
  const chosen = new Set(['directory', 'product-launch-site']);
  let includeUnknown = false;
  let q = '';
  const selected = new Map();
  let list = [];
  const listEl = h('div', { class: 'list' });
  const countEl = h('b');
  const startBtn = h('button', { class: 'btn primary lg', type: 'button' }, 'Prepare submissions');
  const filters = h('div', { class: 'filters' }, CHANNELS.map(([k, label]) => {
    const cb = h('input', { type: 'checkbox', checked: chosen.has(k) });
    cb.addEventListener('change', () => (cb.checked ? chosen.add(k) : chosen.delete(k), load()));
    return h('label', { class: 'chip' }, cb, label);
  }));
  const unknown = h('input', { type: 'checkbox' });
  unknown.addEventListener('change', () => ((includeUnknown = unknown.checked), load()));
  const search = h('input', { type: 'search', placeholder: 'Search destinations' });
  search.addEventListener('input', () => {
    q = search.value.trim().toLowerCase();
    draw();
  });
  const updateCount = () => {
    countEl.textContent = `${selected.size} selected`;
    startBtn.disabled = selected.size === 0;
  };
  const draw = () => {
    const shown = list.filter((d) => !q || `${d.name} ${d.description || ''} ${d.categories.join(' ')}`.toLowerCase().includes(q));
    listEl.replaceChildren(...(shown.length ? shown.map(destRow) : [h('div', { class: 'empty muted' }, 'No destinations match these filters.')]));
    updateCount();
  };
  const destRow = (d) => {
    const cb = h('input', { type: 'checkbox', checked: selected.has(d.slug) });
    cb.addEventListener('change', () => (cb.checked ? selected.set(d.slug, d) : selected.delete(d.slug), updateCount()));
    return h('label', { class: 'dest-row' }, cb, h('img', { class: 'fav', src: `/d/${d.slug}/icon`, alt: '', loading: 'lazy' }),
      h('div', { class: 'd' }, h('b', {}, d.name), h('span', {}, d.description || d.canonical_domain)),
      h('div', { class: 'nums' }, d.fit === 'strong' ? h('span', { class: 'pill green' }, 'Good fit') : d.fit === 'weak' ? h('span', { class: 'pill amber', title: 'Unchecked by default' }, d.reason) : null,
        h('span', { class: 'pill' }, channelName(d.channel)), pricePill(d.fee_status), d.domain_rating != null ? h('span', { class: 'pill' }, `DR ${d.domain_rating}`) : null));
  };
  const load = async () => {
    const pricing = ['source_labeled_free', 'verified_free', ...(includeUnknown ? ['unknown'] : [])];
    list = chosen.size ? await api(`/catalog?product=${id}&channel=${[...chosen].join(',')}&pricing=${pricing.join(',')}`) : [];
    selected.clear();
    for (const d of list) if (d.fit !== 'weak') selected.set(d.slug, d);
    draw();
  };
  const msg = h('div');
  startBtn.addEventListener('click', async () => {
    startBtn.disabled = true;
    startBtn.textContent = 'Preparing…';
    try {
      const plan = await post('/campaigns', { product_id: id, destinations: [...selected.keys()], channels: [...chosen], include_unknown_pricing: includeUnknown });
      if (plan.counts.executable === 0) {
        const dupes = plan.targets.filter((t) => t.blockers.some((b) => b.startsWith('duplicate'))).length;
        throw new Error(dupes ? `Every selected destination already has a submission for this product (${dupes}).` : 'None of the selected destinations can take this product.');
      }
      const req = await post(`/campaigns/${plan.campaign.id}/approval-request`);
      await post(`/campaigns/${plan.campaign.id}/approve`, { scope_hash: req.scope_hash });
      await post(`/campaigns/${plan.campaign.id}/run`);
      go(`/app/campaigns/${plan.campaign.id}`);
    } catch (e) {
      msg.replaceChildren(h('div', { class: 'notice bad' }, e.message));
      startBtn.disabled = false;
      startBtn.textContent = 'Prepare submissions';
    }
  });
  await load();
  return h('div', {},
    h('div', { class: 'crumbs' }, link(`/app/products/${id}`, `← ${p.name}`)),
    pageHead(`Launch ${p.name}`, 'Choose where to submit. Free listings only, and anywhere this product was already submitted is left out.'),
    filters,
    h('div', { class: 'filters' }, h('label', { class: 'chip' }, unknown, 'Include unknown pricing'), search,
      h('button', { class: 'btn sm', type: 'button', onclick: () => (list.forEach((d) => selected.set(d.slug, d)), draw()) }, 'Select all'),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: () => (selected.clear(), draw()) }, 'Clear')),
    msg,
    listEl,
    h('div', { class: 'sticky-bar' }, h('div', {}, countEl, h('div', { class: 'small muted' }, 'You approve this exact list by starting. Listing fees: $0.')), startBtn));
}

// ── Campaigns ──
async function campaignsPage() {
  const [campaigns, products] = await Promise.all([api('/campaigns'), api('/products')]);
  if (!campaigns.length) return h('div', {}, pageHead('Campaigns'), h('div', { class: 'card empty' }, h('p', {}, 'No campaigns yet. Open a product and press Launch it.'), link('/app/products', 'Go to products', 'btn')));
  const statuses = await Promise.all(campaigns.map((c) => api(`/campaigns/${c.id}/status`)));
  return h('div', {}, pageHead('Campaigns'), campaignList(campaigns, statuses, products));
}

async function campaignPage(id) {
  const [status, items, products] = await Promise.all([api(`/campaigns/${id}/status`), api(`/campaigns/${id}/queue`), api('/products')]);
  const c = status.campaign;
  const p = products.find((x) => x.id === c.product_id) || { name: 'Product' };
  const groups = {
    todo: (i) => i.state === 'needs_human' && (!i.auto || i.auto.state === 'person' || i.auto.state === 'waiting'),
    line: (i) => ['queued', 'executing', 'uncertain'].includes(i.state) || (i.state === 'needs_human' && !!i.auto && ['queued', 'working', 'sent', 'held'].includes(i.auto.state)),
    submitted: (i) => ['submitted', 'scheduled', 'under_review'].includes(i.state),
    live: (i) => i.state === 'published_verified',
    closed: (i) => ['failed', 'rejected', 'canceled', 'removal_observed'].includes(i.state) || (i.state === 'needs_human' && i.auto?.state === 'closed'),
  };
  let tab = ['line', 'todo', 'submitted'].find((k) => items.some(groups[k])) || 'submitted';
  let open = null;
  const listEl = h('div', { class: 'list' });
  const tabs = h('div', { class: 'tabs' });
  const counts = () => Object.fromEntries(Object.entries(groups).map(([k, f]) => [k, items.filter(f).length]));
  const drawTabs = () => {
    const n = counts();
    tabs.replaceChildren(...[['line', 'Automatic'], ['todo', 'Your turn'], ['submitted', 'Submitted'], ['live', 'Live'], ['closed', 'Skipped']].map(([k, label]) =>
      h('button', { type: 'button', 'aria-selected': String(tab === k), onclick: () => ((tab = k), (open = null), draw()) }, `${label} ${n[k]}`)));
  };
  const progress = h('div', { class: 'progress' });
  const drawProgress = () => {
    const n = counts();
    progress.dataset.total = items.length;
    progress.replaceChildren(h('i', { class: 'live', 'data-w': n.live }), h('i', { class: 'sub', 'data-w': n.submitted }), h('i', { class: 'skip', 'data-w': n.closed }));
    sizeBars(progress);
  };
  const draw = () => {
    drawTabs();
    drawProgress();
    const shown = items.filter(groups[tab]);
    listEl.replaceChildren(...(shown.length ? shown.map(row) : [h('div', { class: 'empty muted' }, tab === 'todo' ? 'Nothing needs you.' : 'Nothing here yet.')]));
    if (open) {
      const el = listEl.querySelector(`[data-id="${open}"]`);
      el?.scrollIntoView({ block: 'nearest' });
    }
  };
  const next = (afterId) => {
    const shown = items.filter(groups.todo);
    const idx = shown.findIndex((x) => x.id === afterId);
    open = shown[idx + 1]?.id || shown[0]?.id || null;
  };
  const mark = async (item, action, extra = {}) => {
    const r = await post(`/submissions/${item.id}/mark`, { action, ...extra });
    item.state = r.state;
    if (extra.listing_url) item.listing_url = extra.listing_url;
    toast({ submitted: 'Marked submitted', live: 'Marked live', skipped: 'Skipped', rejected: 'Marked rejected' }[action]);
    if (action === 'submitted' || action === 'skipped') next(item.id);
    else open = null;
    draw();
  };
  const row = (i) => {
    const el = h('div', { class: `item${open === i.id ? ' open' : ''}`, 'data-id': i.id },
      h('img', { class: 'fav', src: `/d/${i.destination}/icon`, alt: '', loading: 'lazy' }),
      h('div', {}, h('div', { class: 'title' }, i.name),
        h('div', { class: 'sub' }, h('span', {}, channelName(i.channel)), i.domain_rating != null ? h('span', {}, `DR ${i.domain_rating}`) : null, i.monthly_traffic ? h('span', {}, `${fmt(i.monthly_traffic)} visits/mo`) : null,
          i.fit === 'strong' ? h('span', { class: 'pill green' }, 'Good fit') : i.fit === 'weak' ? h('span', { class: 'pill amber' }, i.fit_reason) : null,
          i.state === 'needs_human' && i.auto?.why ? h('span', {}, i.auto.why) : null,
          i.mode === 'auto' ? h('span', { class: 'pill blue' }, 'automatic') : null, i.listing_url ? h('a', { href: i.listing_url, target: '_blank', rel: 'noopener noreferrer' }, 'listing') : null)),
      h('div', { class: 'btn-row' }, standingPill(i), h('button', { class: 'btn sm', type: 'button', onclick: () => ((open = open === i.id ? null : i.id), draw()) }, open === i.id ? 'Close' : 'Open')));
    if (open === i.id) el.append(kitPanel(i));
    return el;
  };
  /** A c0mpute browser with the form filled in, for what only a person can finish. */
  const finishCard = (i) => {
    const box = h('div', { class: 'notice info', role: 'status', 'aria-live': 'polite' });
    const ask = async () => {
      box.replaceChildren('Asking for a browser…');
      try { show(await post(`/submissions/${i.id}/browser`, {})); } catch (e) { box.replaceChildren(e.message); }
    };
    const start = (said) => box.replaceChildren(h('p', {}, said || `${i.auto.why ? `Stopped here: ${i.auto.why}. ` : ''}We fill in the form, then you finish it in the same browser.`),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', type: 'button', onclick: ask }, 'Finish in a c0mpute browser')));
    const show = (s) => {
      if (s.status === 'none') return start();
      if (s.status === 'closed') return start('That browser is closed. Ask for another one if you still need it.');
      if (s.status === 'ready') box.replaceChildren(h('p', {}, h('b', {}, 'Your browser is ready. '), s.reason ? `We stopped at: ${s.reason}. ` : '', `Finish there by ${new Date(s.expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then press Mark submitted.`),
        h('div', { class: 'btn-row' }, h('a', { class: 'btn primary', href: s.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open the browser'),
          h('button', { class: 'btn ghost', type: 'button', onclick: async () => show(await api(`/submissions/${i.id}/browser`, { method: 'DELETE' })) }, 'Close it')));
      else box.replaceChildren(s.status === 'working' ? 'Filling in the form. Your browser opens when we get stuck; this takes a few minutes.' : 'You are next. A browser is starting; this takes a few minutes.');
      setTimeout(look, 4000);
    };
    const look = async () => {
      if (!box.isConnected) return;
      try {
        const s = await api(`/submissions/${i.id}/browser`);
        if (s.status === 'closed') await refresh(true);
        if (box.isConnected) show(s);
      } catch { setTimeout(look, 8000); }
    };
    start();
    api(`/submissions/${i.id}/browser`).then((s) => { if (s.status === 'requested' || s.status === 'working' || s.status === 'ready') show(s); }).catch(() => {});
    return box;
  };
  const kitPanel = (i) => {
    const box = h('div', { class: 'kit' }, h('div', { class: 'muted small' }, 'Loading…'));
    api(`/submissions/${i.id}/kit`).then((kit) => {
      const d = kit.destination;
      const urlInput = h('input', { type: 'url', placeholder: 'Listing or confirmation URL (optional)' });
      const facts = h('div', { class: 'facts' }, pricePill(d.pricing), d.link_type ? h('span', { class: 'pill' }, `${d.link_type} link`) : null, d.audience ? h('span', { class: 'pill', title: d.audience }, 'Audience') : null);
      const actions = h('div', { class: 'actions' });
      if (i.state === 'needs_human' && i.mode !== 'auto') {
        actions.append(urlInput,
          h('button', { class: 'btn primary', type: 'button', onclick: () => mark(i, 'submitted', { listing_url: urlInput.value.trim() || null }) }, 'Mark submitted'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => {
            const why = prompt('Why skip it? (optional, e.g. "only paid listings")');
            if (why !== null) mark(i, 'skipped', { note: why || null });
          } }, 'Skip'));
      } else if (['submitted', 'scheduled', 'under_review'].includes(i.state)) {
        urlInput.placeholder = 'Public listing URL';
        if (i.listing_url) urlInput.value = i.listing_url;
        actions.append(urlInput,
          h('button', { class: 'btn primary', type: 'button', onclick: () => (urlInput.value.trim() ? mark(i, 'live', { listing_url: urlInput.value.trim() }) : toast('Paste the public listing URL first')) }, 'Mark live'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => mark(i, 'rejected') }, 'They rejected it'));
      } else if (i.state === 'needs_human') {
        actions.append(h('span', { class: 'muted small' }, `Waiting on: ${i.reason_code}`));
      }
      box.replaceChildren(...[
        d.eligibility ? h('div', { class: 'notice info small' }, h('b', {}, 'Who they accept: '), d.eligibility) : null,
        d.pricing_note ? h('div', { class: 'notice warn small' }, h('b', {}, 'Pricing: '), d.pricing_note) : null,
        facts,
        i.state === 'needs_human' && i.auto?.state === 'person' && i.auto.why !== 'a community, left to people' ? finishCard(i) : null,
        h('ol', {}, kit.steps.map((s) => h('li', {}, s))),
        d.submit_url ? h('div', { class: 'btn-row' }, h('a', { class: 'btn primary', href: d.submit_url, target: '_blank', rel: 'noopener noreferrer' }, `Open ${d.name} ↗`),
          h('button', { class: 'btn', type: 'button', onclick: () => copy(kit.fields.map((f) => `${f.label}: ${f.value}`).join('\n\n'), 'All fields copied') }, 'Copy all fields')) : null,
        h('div', {}, kit.fields.map((f) => h('div', { class: 'field-row' }, h('div', { class: 'k' }, f.label, f.max ? h('span', { class: 'muted' }, ` (≤${f.max})`) : null), h('div', { class: 'v' }, f.value),
          h('button', { class: 'btn sm', type: 'button', onclick: () => copy(f.value, `${f.label} copied`) }, 'Copy')))),
        actions].filter(Boolean));
    }).catch((e) => box.replaceChildren(h('div', { class: `notice ${e.code === 'payment_required' ? 'info' : 'bad'}` }, e.message),
      ...(e.code === 'payment_required' ? [h('div', { class: 'btn-row' }, upgradeButton('Get Pro'), link('/app/settings', 'Have a code?'))] : [])));
    return box;
  };
  const exportBtn = (fmtName, label) => h('button', { class: 'btn sm', type: 'button', onclick: async () => {
    const text = await api(`/reports/${id}?format=${fmtName}`);
    const blob = new Blob([typeof text === 'string' ? text : JSON.stringify(text, null, 2)], { type: 'text/plain' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `submitfleet-${id}.${fmtName === 'markdown' ? 'md' : fmtName}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } }, label);
  // Automatic submission moves things along while the page is open.
  async function refresh(force) {
    const fresh = await api(`/campaigns/${id}/queue`).catch(() => null);
    if (!fresh || (open && !force)) return;
    items.splice(0, items.length, ...fresh);
    draw();
  }
  const ticking = setInterval(() => {
    if (!listEl.isConnected) return clearInterval(ticking);
    if (!document.hidden && !open) void refresh();
  }, 45_000);
  if (tab === 'todo') open = items.find(groups.todo)?.id || null;
  draw();
  return h('div', {},
    h('div', { class: 'crumbs' }, link('/app/campaigns', '← Campaigns')),
    pageHead(`${p.name} launch`, `${items.length} destinations · started ${when(c.created_at)}`,
      h('button', { class: 'btn sm', type: 'button', onclick: async () => copy(await api(`/reports/${id}?format=markdown`), 'Report copied as Markdown') }, 'Copy Markdown'),
      exportBtn('csv', 'CSV'), exportBtn('json', 'JSON')),
    progress, await autoNote(), tabs, listEl);
}

// ── Destinations ──
const autoPill = (d) =>
  d.outlook === 'works' ? h('span', { class: 'pill green', title: 'SubmitFleet has filed this form automatically and the directory confirmed it' }, 'automatic')
  : !d.outlook && d.auto_hint === 'likely' ? h('span', { class: 'pill blue', title: 'Not tried yet. Its form has no CAPTCHA and no Google-only sign-in' }, 'likely automatic')
  : null;
const badgePill = (d) => (d.badge_program === 'required' ? h('span', { class: 'pill', title: 'Lists for free when its badge or a link back is on your site' }, 'free with badge') : null);

async function destinationsPage() {
  const stats = await api('/catalog-stats');
  const PAGE = 200;
  const chosen = new Set();
  const flags = new Set();
  let q = '';
  let shown = 0;
  const listEl = h('div', { class: 'list' });
  const moreBtn = h('button', { class: 'btn', type: 'button' }, 'Show more');
  const moreEl = h('div', { class: 'filters', hidden: true }, moreBtn);
  const row = (d) => h('div', { class: 'dest-row' }, h('span'),
    h('img', { class: 'fav', src: `/d/${d.slug}/icon`, alt: '', loading: 'lazy' }),
    h('div', { class: 'd' }, h('b', {}, h('a', { href: d.website_url || `https://${d.canonical_domain}`, target: '_blank', rel: 'noopener noreferrer' }, d.name)), h('span', {}, d.description || d.canonical_domain)),
    h('div', { class: 'nums' }, autoPill(d), badgePill(d), h('span', { class: 'pill' }, channelName(d.channel)), pricePill(d.fee_status), d.domain_rating != null ? h('span', { class: 'pill' }, `DR ${d.domain_rating}`) : null));
  const load = async (more = false) => {
    if (!more) shown = 0;
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(shown) });
    if (chosen.size) qs.set('channel', [...chosen].join(','));
    if (q) qs.set('q', q);
    if (flags.has('works')) qs.set('auto', 'works');
    else if (flags.has('likely')) qs.set('auto', 'likely');
    if (flags.has('free')) qs.set('pricing', 'source_labeled_free,verified_free');
    if (flags.has('badge')) qs.set('badge', '1');
    if (flags.has('new')) qs.set('new', '1');
    const ds = await api(`/catalog?${qs}`);
    const rows = ds.map(row);
    if (more) listEl.append(...rows);
    else listEl.replaceChildren(...(rows.length ? rows : [h('div', { class: 'empty muted' }, 'Nothing matches.')]));
    shown += ds.length;
    moreEl.hidden = ds.length < PAGE;
  };
  moreBtn.addEventListener('click', () => load(true));
  const search = h('input', { type: 'search', placeholder: 'Search by name, topic or category' });
  let t;
  search.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => ((q = search.value.trim()), load()), 250);
  });
  await load();
  const chip = (set, k, label) => {
    const cb = h('input', { type: 'checkbox' });
    cb.addEventListener('change', () => (cb.checked ? set.add(k) : set.delete(k), load()));
    return h('label', { class: 'chip' }, cb, label);
  };
  const dq = stats.discovery || {};
  const finding = dq.waiting_candidates || dq.read
    ? h('p', { class: 'small muted' }, `We keep looking for more: ${fmt(stats.discovered)} added by reading the web`, stats.discovered_last_day ? ` (${fmt(stats.discovered_last_day)} in the last day)` : '', `, ${fmt(dq.read || 0)} sites read so far, ${fmt(dq.waiting_candidates || 0)} in line to be read.`)
    : null;
  return h('div', {}, pageHead('Destinations', `${fmt(stats.total)} launch sites and directories · ${fmt(stats.free)} free to list · ${fmt(stats.automated)} submit automatically`),
    finding,
    h('div', { class: 'filters' },
      chip(flags, 'works', `Automatic ${fmt(stats.automated)}`), chip(flags, 'likely', `Automatic or likely ${fmt(stats.automated + stats.likely)}`),
      chip(flags, 'free', `Free ${fmt(stats.free)}`), chip(flags, 'badge', `Free with badge ${fmt(stats.badge)}`), stats.discovered ? chip(flags, 'new', `Newly found ${fmt(stats.discovered)}`) : null),
    h('div', { class: 'filters' }, CHANNELS.map(([k, label]) => chip(chosen, k, `${label} ${fmt(stats.by_channel[k] ?? 0)}`))),
    h('div', { class: 'filters' }, search), listEl, moreEl);
}

// ── Settings ──
async function settingsPage() {
  me = await api('/api/me');
  const keys = await api('/keys');
  const root = h('div', {}, pageHead('Settings', me.user?.email));

  // Workspace key vault (unlock-on-use). The passphrase is only ever typed into
  // the CLI, which sends the server a sealed record or a derived key, never it.
  const vault = await api('/vault').catch(() => null);
  if (vault) {
    const vmsg = h('div', { role: 'status', 'aria-live': 'polite' });
    const lockBtn = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      try {
        await post('/vault/lock');
        vmsg.replaceChildren(h('div', { class: 'notice ok' }, 'Locked. Account-based submissions wait until you unlock again.'));
        lockBtn.remove();
      } catch (err) {
        vmsg.replaceChildren(h('div', { class: 'notice bad' }, err.message));
      }
    } }, 'Lock now');
    const state = !vault.exists
      ? 'No key vault yet. Directory-account credentials are sealed with a passphrase only you hold: run `submitfleet vault init` to create one.'
      : vault.unlocked
        ? `Unlocked until ${new Date(vault.expires_at).toLocaleString()}. Submissions that use your directory accounts can run.`
        : 'Locked: submissions that use your directory accounts wait. Unlock with `submitfleet vault unlock --ttl 8h` (up to 7d). A restart locks it too.';
    root.append(h('div', { class: 'section-title' }, 'Key vault'),
      h('div', { class: 'card stack' }, h('p', { class: 'small' }, state),
        h('p', { class: 'muted small' }, 'SubmitFleet cannot open your account credentials on its own. If you lose the passphrase and the recovery key, reconnect the accounts.'),
        vault.exists && vault.unlocked ? h('div', { class: 'btn-row' }, lockBtn) : '', vmsg));
  }

  // Profile (@profullstack/profile fields; GET/PATCH /api/v1/me/profile)
  const { profile } = await api('/me/profile');
  const PROFILE = [['first_name', 'First name', 'text', 'given-name'], ['last_name', 'Last name', 'text', 'family-name'], ['company_domain', 'Company domain', 'text', 'organization'], ['job_title', 'Job title', 'text', 'organization-title'], ['linkedin_url', 'LinkedIn', 'url', 'url']];
  const inputs = Object.fromEntries(PROFILE.map(([k, , type, ac]) => [k, h('input', { type, name: k, autocomplete: ac, value: profile?.[k] ?? '' })]));
  root.append(h('div', { class: 'section-title' }, 'Profile'),
    h('div', { class: 'card' }, PROFILE.map(([k, label]) => h('div', { class: 'field' }, h('label', {}, label), inputs[k])),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', type: 'button', onclick: async () => {
        try {
          const body = Object.fromEntries(PROFILE.map(([k]) => [k, inputs[k].value.trim() || null]));
          const r = await api('/me/profile', { method: 'PATCH', body: JSON.stringify(body) });
          for (const [k] of PROFILE) inputs[k].value = r.profile?.[k] ?? '';
          toast('Profile saved');
        } catch (e) {
          toast(e.message);
        }
      } }, 'Save profile'))));

  // Plan + "Have a code?"
  root.append(h('div', { class: 'section-title', id: 'code' }, 'Plan'), await planCard(), h('div', { class: 'section-title' }, 'Automatic submission'), await autoCard());

  // Passkeys
  const pkList = h('div', { class: 'list' }, me.passkeys.length ? me.passkeys.map((k) => h('div', { class: 'item' }, h('span', {}, '🔑'),
    h('div', {}, h('div', { class: 'title' }, k.name || 'Passkey'), h('div', { class: 'sub' }, h('span', {}, `added ${when(k.created_at)}`), k.last_used_at ? h('span', {}, `· last used ${when(k.last_used_at)}`) : null)),
    h('button', { class: 'btn sm danger', type: 'button', onclick: async () => {
      if (!confirm('Remove this passkey?')) return;
      await api(`/api/account/passkeys/${encodeURIComponent(k.id)}`, { method: 'DELETE' });
      render();
    } }, 'Remove'))) : [h('div', { class: 'item' }, h('span'), h('div', { class: 'muted' }, 'No passkeys yet.'), h('span'))]);
  const addPk = h('button', { class: 'btn primary', type: 'button', disabled: !passkeysSupported() }, 'Add a passkey');
  addPk.addEventListener('click', async () => {
    try {
      const { challenge_id, options } = await post('/api/account/passkeys/options');
      const response = await createPasskey(options);
      const name = /Mac|iPhone|iPad/.test(navigator.userAgent) ? 'Apple device' : /Android/.test(navigator.userAgent) ? 'Android device' : /Windows/.test(navigator.userAgent) ? 'Windows device' : 'Passkey';
      await post('/api/account/passkeys', { challenge_id, response, name });
      toast('Passkey added');
      render();
    } catch (e) {
      if (e.name !== 'NotAllowedError') toast(e.message);
    }
  });
  root.append(h('div', { class: 'section-title' }, 'Passkeys'), h('p', { class: 'muted' }, 'Sign in with your fingerprint, face or device PIN. No password to remember.'), pkList, h('div', { class: 'btn-row' }, addPk));

  // Password
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 10, placeholder: 'At least 10 characters' });
  root.append(h('div', { class: 'section-title' }, me.has_password ? 'Change password' : 'Add a password'),
    h('div', { class: 'card' }, h('p', { class: 'muted small' }, 'Optional. Useful on devices without passkeys. You can always sign in with an emailed link.'),
      h('div', { class: 'btn-row' }, pw, h('button', { class: 'btn', type: 'button', onclick: async () => {
        try {
          await post('/api/account/password', { password: pw.value });
          pw.value = '';
          toast('Password saved');
        } catch (e) {
          toast(e.message);
        }
      } }, 'Save'))));

  // API keys
  const label = h('input', { type: 'text', placeholder: 'What is it for? e.g. Claude Code', maxlength: 80 });
  const role = h('select', {}, h('option', { value: 'agent' }, 'Agent: can plan and ask'), h('option', { value: 'owner' }, 'Owner: full access'));
  const shown = h('div');
  root.append(h('div', { class: 'section-title' }, 'API keys'),
    h('p', { class: 'muted' }, 'For agents, scripts and the MCP server. Agent keys can plan campaigns and request approval; only you approve.'),
    shown,
    h('div', { class: 'list' }, keys.length ? keys.map((k) => h('div', { class: 'item' }, h('span', { class: 'pill' }, k.role),
      h('div', {}, h('div', { class: 'title' }, k.label), h('div', { class: 'sub' }, h('span', {}, `created ${when(k.created_at)}`), h('span', {}, k.last_used_at ? `· used ${when(k.last_used_at)}` : '· never used'))),
      h('button', { class: 'btn sm danger', type: 'button', onclick: async () => {
        if (!confirm('Revoke this key? Anything using it stops working.')) return;
        await api(`/keys/${k.id}`, { method: 'DELETE' });
        render();
      } }, 'Revoke'))) : [h('div', { class: 'item' }, h('span'), h('div', { class: 'muted' }, 'No keys.'), h('span'))]),
    h('div', { class: 'btn-row' }, label, role, h('button', { class: 'btn', type: 'button', onclick: async () => {
      const k = await post('/keys', { role: role.value, label: label.value.trim() || 'API key' });
      shown.replaceChildren(h('div', { class: 'notice ok' }, h('b', {}, 'Copy this key now. It is not shown again.'), h('div', { class: 'token' }, k.token),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(k.token, 'Key copied') }, 'Copy key'))));
      label.value = '';
    } }, 'Create key')));

  // Webhooks (owner only; /api/v1/webhooks from @profullstack/webhooks)
  if (me.role === 'owner') root.append(h('div', { class: 'section-title', id: 'webhooks' }, 'Webhooks'), await webhooksCard());

  // CLI + MCP
  const origin = location.origin;
  root.append(h('div', { class: 'section-title' }, 'CLI and MCP'),
    h('div', { class: 'card stack' },
      h('p', {}, 'Install the CLI and sign in from your terminal:'),
      h('pre', {}, h('code', {}, `curl -fsSL ${origin}/install.sh | sh\nsubmitfleet login`)),
      h('p', {}, 'Connect an MCP client (Claude Code, Cursor, …) with an agent key:'),
      h('pre', {}, h('code', {}, `claude mcp add --transport http submitfleet ${origin}/mcp --header "Authorization: Bearer <agent key>"`))));

  root.append(h('div', { class: 'section-title' }, 'Session'), h('button', { class: 'btn', type: 'button', onclick: signOut }, 'Sign out'));
  return root;
}

// ── Webhooks ──
async function webhooksCard() {
  const { endpoints, event_types } = await api('/webhooks');
  const shown = h('div');
  const showSecret = (title, secret) => shown.replaceChildren(h('div', { class: 'notice ok' }, h('b', {}, title), h('div', { class: 'token' }, secret),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(secret, 'Secret copied') }, 'Copy secret'))));
  const act = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      toast(e.message);
    }
  };
  const rows = endpoints.length ? endpoints.map((e) => h('div', { class: 'item' },
    h('span', { class: `pill ${e.enabled ? 'green' : 'red'}`, title: e.disabled_reason || '' }, e.enabled ? 'On' : 'Off'),
    h('div', {}, h('div', { class: 'title' }, e.url),
      h('div', { class: 'sub' }, h('span', {}, e.events.includes('*') ? 'every event' : e.events.join(', ')), e.description ? h('span', {}, `· ${e.description}`) : null,
        e.failures ? h('span', {}, `· ${e.failures} failed in a row`) : null, e.disabled_reason ? h('span', {}, `· ${e.disabled_reason}`) : null)),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn sm', type: 'button', onclick: act(async () => {
        const r = await post(`/webhooks/${e.id}/test`);
        toast(r.ok ? `Test delivered (HTTP ${r.status})` : `Test failed: ${r.error || `HTTP ${r.status}`}`);
      }) }, 'Send test'),
      h('button', { class: 'btn sm', type: 'button', onclick: act(async () => {
        await api(`/webhooks/${e.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: !e.enabled }) });
        render();
      }) }, e.enabled ? 'Turn off' : 'Turn on'),
      h('button', { class: 'btn sm', type: 'button', onclick: act(async () => {
        if (!confirm('Rotate the signing secret? The old one stops working now.')) return;
        const r = await post(`/webhooks/${e.id}/rotate`);
        showSecret('New signing secret. Copy it now: it is not shown again here.', r.secret);
      }) }, 'Rotate secret'),
      h('button', { class: 'btn sm danger', type: 'button', onclick: act(async () => {
        if (!confirm('Remove this webhook endpoint?')) return;
        await api(`/webhooks/${e.id}`, { method: 'DELETE' });
        render();
      }) }, 'Remove')))) : [h('div', { class: 'item' }, h('span'), h('div', { class: 'muted' }, 'No webhooks yet.'), h('span'))];

  const url = h('input', { type: 'url', placeholder: 'https://example.com/hooks/submitfleet', maxlength: 2000, required: true });
  const desc = h('input', { type: 'text', placeholder: 'Description (optional)', maxlength: 200 });
  const boxes = event_types.map((t) => h('input', { type: 'checkbox', value: t }));
  const form = h('form', { class: 'stack' },
    h('div', { class: 'field' }, h('label', {}, 'Endpoint URL (HTTPS)'), url),
    h('div', { class: 'field' }, h('label', {}, 'Events'), h('div', { class: 'hint' }, 'None checked = every event.'),
      h('div', { class: 'filters' }, boxes.map((cb) => h('label', { class: 'chip' }, cb, cb.value)))),
    h('div', { class: 'btn-row' }, desc, h('button', { class: 'btn primary', type: 'submit' }, 'Add webhook')));
  const add = act(async () => {
    const events = boxes.filter((b) => b.checked).map((b) => b.value);
    const r = await post('/webhooks', { url: url.value.trim(), events: events.length ? events : ['*'], description: desc.value.trim() });
    url.value = '';
    desc.value = '';
    boxes.forEach((b) => (b.checked = false));
    await render();
    const target = $('#webhooks');
    target?.after(h('div', { class: 'notice ok' }, h('b', {}, 'Signing secret for your new endpoint. Copy it now: it is not shown again here.'), h('div', { class: 'token' }, r.secret),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(r.secret, 'Secret copied') }, 'Copy secret'))));
    target?.scrollIntoView({ block: 'start' });
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    add();
  });
  return h('div', {},
    h('p', { class: 'muted' }, 'Get a signed POST when a campaign starts, pauses or completes, or a submission is submitted, goes live or is rejected. Payloads are CloudEvents; verify the webhook-signature header (Standard Webhooks) with the endpoint\'s secret.'),
    shown, h('div', { class: 'list' }, rows), h('div', { class: 'card' }, form));
}

// ── Automatic submission ──
const RUN = { submitted: ['Submitted', 'green'], unconfirmed: ['Sent, not confirmed', 'amber'], needs_human: ['Stopped', 'amber'], skipped: ['Skipped', ''], failed: ['Failed', 'red'] };
/** One line for a campaign's page. The workspace's own run list is in Settings: here it read as this campaign's. */
async function autoNote() {
  const a = await api('/auto').catch(() => null);
  if (!a?.available) return null;
  if (!a.enabled && !a.elsewhere) return h('div', { class: 'notice warn' }, 'Automatic submission is off, so each of these waits for you. ', link('/app/settings', a.pro ? 'Turn it on in Settings' : 'See what Pro does'), '.');
  return h('div', { class: 'notice info' }, h('b', {}, 'Automatic submission is on. '), 'We file these for you; only what is under Your turn needs you.',
    a.now.length ? [' Working now: ', a.now.map((n, k) => [k ? ', ' : '', n.view_url ? h('a', { href: n.view_url, target: '_blank', rel: 'noopener noreferrer' }, n.name) : n.name]), '.'] : null);
}
async function autoCard() {
  const box = h('div', { class: 'card stack', id: 'auto' });
  const draw = (a) => {
    if (!a.available) return box.replaceChildren(h('p', { class: 'muted' }, 'Automatic submission is not running on this server.'));
    const agree = h('input', { type: 'checkbox', id: 'auto-agree' });
    const set = async (enabled) => {
      try { draw(await api('/auto', { method: 'PUT', body: JSON.stringify({ enabled, consent: agree.checked }) })); toast(enabled ? 'On. We start with your oldest open campaign.' : 'Off'); } catch (e) { toast(e.message); }
    };
    const intro = h('p', {}, h('b', {}, 'We submit for you. '), `A browser of your own, rented on c0mpute, opens each directory, fills in the form with the details you approved, and confirms by email where a site asks for it. ${a.unlimited ? 'No cap on how many.' : `Up to ${a.per_period} directories every ${a.period_days} days.`}`);
    const limits = h('p', { class: 'muted small' }, 'Some directories will still need you: those with a CAPTCHA, or that only let you sign in with Google or GitHub. We never pay for a listing. A submission counts as done only when the directory says so.');
    if (a.elsewhere) return box.replaceChildren(h('p', {}, h('span', { class: 'pill green' }, 'On'), ' Your running campaigns are already being submitted for you.'));
    if (!a.pro) return box.replaceChildren(intro, limits, h('div', { class: 'btn-row' }, upgradeButton('Get Pro')));
    const rows = a.runs.map((r) => h('div', { class: 'item' }, h('img', { class: 'fav', src: `/d/${r.slug}/icon`, alt: '', loading: 'lazy' }),
      h('div', {}, h('div', { class: 'title' }, r.name), h('div', { class: 'sub' }, r.confirmation ? `They said: “${r.confirmation}”` : r.reason || '')),
      h('div', { class: 'btn-row' }, h('span', { class: `pill ${(RUN[r.status] || ['', ''])[1]}` }, (RUN[r.status] || [r.status])[0]), r.listing_url ? h('a', { href: r.listing_url, target: '_blank', rel: 'noopener noreferrer' }, 'open') : null)));
    box.replaceChildren(intro, limits,
      ...(a.enabled
        ? [h('p', {}, h('span', { class: 'pill green' }, 'On'), a.unlimited ? ` ${a.used} in the last ${a.period_days} days. No limit.` : ` ${a.used} of ${a.per_period} used, ${a.left} left.`),
          ...a.now.map((n) => h('div', { class: 'notice info' }, `Working on ${n.name}. `, n.view_url ? h('a', { href: n.view_url, target: '_blank', rel: 'noopener noreferrer' }, 'Watch it live') : null)),
          h('p', { class: 'muted small' }, `Directory accounts are made with ${a.mailbox}. Mail to it is passed on to you, so you can take over any of them with "forgot password".`),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn', type: 'button', onclick: () => set(false) }, 'Turn off'))]
        : [h('label', { class: 'small', for: 'auto-agree' }, agree, ' SubmitFleet may submit my approved products, create accounts on directories for me and accept their terms to do it.'),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => set(true) }, 'Submit for me'))]),
      ...(rows.length ? [h('div', { class: 'list' }, rows)] : []));
  };
  draw(await api('/auto'));
  return box;
}

// ── Plan and credit codes ──
const longDate = (iso) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
async function planCard() {
  const plan = await api('/plan');
  const paid = new URLSearchParams(location.search).has('paid');
  const status = h('div', {});
  const paint = (p) => status.replaceChildren(plan.admin
    ? h('p', {}, h('span', { class: 'pill green' }, 'Admin'), ' Everything, free, with no limits.')
    : p.full_active
    ? h('p', {}, h('span', { class: 'pill green' }, 'Full launch'), ` until ${longDate(p.full_until)}. The whole catalog, with no cap on automatic submissions.`)
    : p.pro_active
    ? h('p', {}, h('span', { class: 'pill green' }, 'Pro'), ` until ${longDate(p.pro_until)} (${p.days_left} ${p.days_left === 1 ? 'day' : 'days'} left)`)
    : h('p', {}, h('span', { class: 'pill' }, 'Free'), p.pro_until ? ` Pro ended ${longDate(p.pro_until)}.` : ''));
  paint(plan);
  const buy = plan.billing && !plan.admin
    ? h('div', { class: 'stack' },
        paid && !plan.pro_active ? h('div', { class: 'notice info' }, 'Thanks. Your plan starts as soon as the payment confirms, usually within a few minutes. Reload to check.') : null,
        h('p', {}, h('b', {}, `Pro: $${plan.price_usd} for ${plan.price_days} days. `), 'We submit to directories for you, and every other submission is prepared. For all your products. It does not renew by itself.'),
        h('p', {}, h('b', {}, `Full launch: $${plan.full_price_usd} for ${plan.full_days} days. `), 'Every directory and launch site that fits, with no cap. Includes Pro.'),
        plan.pro_active ? null : h('p', { class: 'muted small' }, `${plan.free_left} of ${plan.free_submissions} free submissions left.`),
        h('div', { class: 'btn-row' }, fullButton(plan), upgradeButton(plan.pro_active ? `Add ${plan.price_days} Pro days` : 'Get Pro', 'pro', 'btn'), h('span', { class: 'muted small' }, 'Any coin or PayPal, through CoinPay.')))
    : null;
  const input = h('input', { type: 'text', name: 'code', placeholder: 'SF-XXXX-XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', maxlength: 64 });
  const msg = h('div', { role: 'status', 'aria-live': 'polite' });
  const form = h('form', { class: 'btn-row' }, input, h('button', { class: 'btn primary', type: 'submit' }, 'Redeem'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    try {
      const r = await post('/credits/redeem', { code: input.value.trim() });
      input.value = '';
      paint(r);
      msg.replaceChildren(h('div', { class: 'notice ok' }, `Code redeemed: ${r.days} Pro ${r.days === 1 ? 'day' : 'days'} added.`));
    } catch (err) {
      msg.replaceChildren(h('div', { class: 'notice bad' }, err.message));
    }
  });
  return h('div', { class: 'card stack' }, status, buy,
    h('label', { class: 'small' }, h('b', {}, 'Have a code?'), ' Enter it here. Codes are case-insensitive; dashes and spaces are optional.'),
    form, msg,
    h('p', { class: 'muted small' }, 'Invite friends for more: ', link('/app/invites', 'your invites')));
}

// ── Invites ──
async function invitesPage() {
  const d = await api('/invites');
  const root = h('div', {}, pageHead('Invites', `Invites are scarce: you have ${d.quota.left} of ${d.quota.total} left. Each works once, for a new account, and expires after 30 days.`));
  if (d.bonus_days) root.append(h('p', { class: 'muted' }, `When someone joins with your invite, you both get ${d.bonus_days} days of SubmitFleet Pro.`));
  const shown = h('div');
  const note = h('input', { type: 'text', placeholder: 'Who is it for? (only you see this)', maxlength: 80 });
  const create = h('button', { class: 'btn primary', type: 'button', disabled: d.quota.left < 1 }, 'Create invite');
  create.addEventListener('click', async () => {
    try {
      const inv = await post('/invites', { note: note.value.trim() || undefined });
      const url = `${location.origin}/i/${inv.code}`;
      shown.replaceChildren(h('div', { class: 'notice ok' }, h('b', {}, 'Send this link. It is shown once.'), h('div', { class: 'token' }, url),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(url, 'Invite link copied') }, 'Copy link'))));
      note.value = '';
      const again = await api('/invites');
      list.replaceChildren(...inviteRows(again.invites));
      create.disabled = again.quota.left < 1;
    } catch (e) {
      toast(e.message);
    }
  });
  const inviteRows = (invites) => invites.length ? invites.map((i) => h('div', { class: 'item' },
    h('span', { class: `pill ${i.used ? 'green' : i.revoked ? 'red' : ''}` }, i.used ? 'Joined' : i.revoked ? 'Withdrawn' : i.expires_at && Date.parse(i.expires_at) < Date.now() ? 'Expired' : 'Open'),
    h('div', {}, h('div', { class: 'title' }, i.note || 'Invite'), h('div', { class: 'sub' }, h('span', {}, `created ${when(i.created_at)}`),
      i.used_at ? h('span', {}, `· joined ${when(i.used_at)}`) : null,
      i.bonus ? h('span', {}, i.bonus.status === 'granted' ? `· +${i.bonus.days} Pro days` : i.bonus.status === 'denied' ? `· no bonus (${i.bonus.reason})` : '· bonus pending') : null)),
    h('span'))) : [h('div', { class: 'item' }, h('span'), h('div', { class: 'muted' }, 'No invites yet.'), h('span'))];
  const list = h('div', { class: 'list' }, inviteRows(d.invites));
  root.append(shown, h('div', { class: 'btn-row' }, note, create), list);

  // Open affiliate link
  const ref = `${location.origin}/?ref=${d.affiliate_code}`;
  root.append(h('div', { class: 'section-title' }, 'Your link'),
    h('div', { class: 'card stack' }, h('p', { class: 'muted small' }, 'Share it anywhere. Sign-ups through it are credited to you.'), h('div', { class: 'token' }, ref),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(ref, 'Link copied') }, 'Copy link'))));

  // Accept an invite (new accounts)
  if (!d.accepted) {
    const code = h('input', { type: 'text', placeholder: 'INV-XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', maxlength: 64 });
    const msg = h('div', { role: 'status', 'aria-live': 'polite' });
    const form = h('form', { class: 'btn-row' }, code, h('button', { class: 'btn', type: 'submit' }, 'Accept invite'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await post('/invites/accept', { code: code.value.trim() });
        msg.replaceChildren(h('div', { class: 'notice ok' }, r.bonus?.status === 'granted' ? `Invite accepted: ${r.bonus.days} Pro days added for you both.` : 'Invite accepted.'));
        form.remove();
      } catch (err) {
        msg.replaceChildren(h('div', { class: 'notice bad' }, err.message));
      }
    });
    root.append(h('div', { class: 'section-title' }, 'Have an invite?'), h('div', { class: 'card stack' }, h('p', { class: 'muted small' }, 'For accounts created in the last 7 days.'), form, msg));
  } else {
    root.append(h('div', { class: 'section-title' }, 'Your invite'), h('p', { class: 'muted' }, d.accepted.status === 'granted' ? `You joined on an invite and got ${d.accepted.days} Pro days.` : 'You joined on an invite.'));
  }
  return root;
}

async function signOut() {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
  location.assign('/');
}

$('#pause-all').addEventListener('click', async () => {
  if (!confirm('Stop every automated submission now? Assisted work is not affected.')) return;
  await post('/pause');
  toast('Automated submissions paused');
});

api('/api/me').then((m) => {
  me = m;
  $('#who').textContent = m.user?.email || '';
}).catch(() => {});
render();
