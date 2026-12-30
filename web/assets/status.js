// The public status page: draws what /api/v1/status says and asks again every 15 seconds.
// Directory names come from other people's sites, so everything is written with textContent.

const REFRESH_MS = 15_000;
const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat();
const fmt = (n) => (n == null ? '–' : nf.format(n));
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const hourFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const SVG = 'http://www.w3.org/2000/svg';
/** A short hour for the axis: "7 AM" where the reader's clock has AM and PM, "07:00" where it does not. */
const shortHour = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });
const axisHour = (date) => (shortHour.formatToParts(date).some((p) => p.type === 'dayPeriod') ? shortHour.format(date) : hourFmt.format(date));
const JOB = { catalog: 'Line up directories added to the catalog', lists: 'Read pages that list directories', read: 'Read sites waiting in line', nichedb: 'Read new products on NicheDB', revisit: 'Re-read known directories for new listings', 'top-up': 'Queue new directories for our own products' };

function el(tag, attrs = {}, ...kids) {
  const node = tag === 'svg' || attrs.svg ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k !== 'svg' && v != null) node.setAttribute(k, String(v));
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid instanceof Node ? kid : String(kid));
  return node;
}
const s = (tag, attrs, ...kids) => el(tag, { ...attrs, svg: true }, ...kids);

function ago(iso, now = Date.now()) {
  if (!iso) return 'never';
  const sec = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (sec < 60) return `${sec} s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86_400) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86_400)} d ago`;
}
function until(iso, now = Date.now()) {
  if (!iso) return '–';
  const sec = Math.round((Date.parse(iso) - now) / 1000);
  if (sec <= 0) return 'due now';
  if (sec < 60) return `in ${sec} s`;
  if (sec < 3600) return `in ${Math.round(sec / 60)} min`;
  return `in ${Math.round(sec / 3600)} h`;
}

// ── One small column chart: a single series, its own axis, a tooltip per column ──

/** The axis top: the next clean number at or above the largest value. */
function niceTop(max) {
  if (max <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 4, 5, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}
const tip = $('st-tip');
function showTip(event, lines) {
  tip.replaceChildren(...lines.map((l, i) => el('div', {}, i === 0 ? el('b', {}, l) : l)));
  tip.hidden = false;
  const pad = 12;
  const r = tip.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY - r.height - pad;
  if (x + r.width > innerWidth - 4) x = event.clientX - r.width - pad;
  if (y < 4) y = event.clientY + pad;
  tip.style.left = `${Math.max(4, x)}px`;
  tip.style.top = `${y}px`;
}
const hideTip = () => (tip.hidden = true);

function columns(host, hours, value, describe) {
  const W = Math.max(240, Math.round(host.clientWidth || 300));
  const H = 132;
  const m = { top: 8, right: 2, bottom: 20, left: 34 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const base = m.top + plotH;
  const values = hours.map(value);
  const max = Math.max(...values, 0);
  const top = niceTop(max);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': describe.label(values.reduce((a, b) => a + b, 0)) });
  const axisText = (n) => (top >= 10_000 ? compact.format(n) : nf.format(n));
  for (const t of [0, top / 2, top]) {
    const y = base - (t / top) * plotH;
    svg.append(s('line', { class: 'grid', x1: m.left, x2: W - m.right, y1: y, y2: y }), s('text', { class: 'axis', x: m.left - 6, y: y + 3.5, 'text-anchor': 'end' }, axisText(t)));
  }
  const band = plotW / hours.length;
  const colW = Math.min(24, Math.max(2, band - 2));
  hours.forEach((h, i) => {
    const x0 = m.left + i * band;
    const v = values[i];
    const g = s('g', { class: 'band' });
    // The whole band is the hover target: a short column is still easy to point at.
    const hit = s('rect', { class: 'hit', x: x0, y: m.top, width: band, height: plotH });
    g.append(hit);
    if (v > 0) {
      const hgt = Math.max(2, (v / top) * plotH);
      const x = x0 + (band - colW) / 2;
      const y = base - hgt;
      const r = Math.min(4, colW / 2, hgt);
      // Rounded at the data end, square at the baseline.
      g.append(s('path', { class: 'col', d: `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + colW - r}Q${x + colW},${y} ${x + colW},${y + r}V${base}Z` }));
    }
    const start = new Date(h.hour);
    const end = new Date(start.getTime() + 3_600_000);
    const lines = [describe.value(h), `${hourFmt.format(start)} to ${hourFmt.format(end)}`];
    g.addEventListener('pointermove', (e) => { g.classList.add('on'); showTip(e, lines); });
    g.addEventListener('pointerleave', () => { g.classList.remove('on'); hideTip(); });
    svg.append(g);
    if (i % 6 === 0 || i === hours.length - 1) {
      svg.append(s('text', { class: 'axis', x: x0 + band / 2, y: H - 5, 'text-anchor': i === 0 ? 'start' : i === hours.length - 1 ? 'end' : 'middle' }, i === hours.length - 1 ? 'now' : axisHour(start)));
    }
  });
  if (max === 0) svg.append(s('text', { class: 'empty', x: m.left + plotW / 2, y: m.top + plotH / 2, 'text-anchor': 'middle' }, 'Nothing in the last 24 hours'));
  host.replaceChildren(svg);
}

// ── The page ──

const STATE = { running: 'Running', degraded: 'Needs attention', idle: 'Idle' };
let data = null;
let loadedAt = 0;
let failed = false;

function setText(id, text) {
  const node = $(id);
  if (node && node.textContent !== text) node.textContent = text;
}
const rows = (id, list, cells, empty) => {
  $(id).replaceChildren(...(list.length ? list.map((r) => el('tr', {}, cells(r).map((c) => el('td', {}, c)))) : [el('tr', {}, el('td', { colspan: 5, class: 'muted' }, empty))]));
};

function draw() {
  if (!data) return;
  const d = data;
  const now = Date.now();
  $('st-pill').dataset.state = d.state;
  setText('st-pill-text', STATE[d.state] ?? d.state);
  setText('st-summary', d.summary);

  setText('t-total', fmt(d.catalog.total));
  setText('t-added', fmt(d.catalog.discovered_last_day));
  setText('t-auto', fmt(d.catalog.automated));
  setText('t-likely', fmt(d.catalog.likely));
  setText('t-badge', fmt(d.catalog.badge));
  setText('t-waiting', fmt(d.discovery.waiting_candidates));

  const total = (k) => d.hours.reduce((a, h) => a + h[k], 0);
  setText('c-read-total', `${fmt(total('read'))} in 24 h`);
  setText('c-added-total', `${fmt(total('added'))} in 24 h`);
  setText('c-confirmed-total', `${fmt(total('confirmed'))} of ${fmt(total('runs'))} tries`);
  columns($('c-read'), d.hours, (h) => h.read, { label: (n) => `Sites read by the hour, ${fmt(n)} in the last 24 hours`, value: (h) => `${fmt(h.read)} sites read` });
  columns($('c-added'), d.hours, (h) => h.added, { label: (n) => `Directories added by the hour, ${fmt(n)} in the last 24 hours`, value: (h) => `${fmt(h.added)} directories added` });
  columns($('c-confirmed'), d.hours, (h) => h.confirmed, { label: (n) => `Submissions confirmed by the hour, ${fmt(n)} in the last 24 hours`, value: (h) => `${fmt(h.confirmed)} confirmed of ${fmt(h.runs)} tried` });
  rows('hours-body', [...d.hours].reverse(), (h) => [hourFmt.format(new Date(h.hour)), fmt(h.read), fmt(h.added), fmt(h.runs), fmt(h.confirmed)], 'No data.');

  const ds = $('d-state');
  ds.textContent = { reading: 'Reading', stalled: 'Stalled', off: 'Off' }[d.discovery.state] ?? d.discovery.state;
  ds.dataset.on = d.discovery.state === 'reading' ? '1' : d.discovery.state === 'stalled' ? 'warn' : '0';
  setText('d-hour', fmt(d.discovery.read_last_hour));
  setText('d-read', fmt(d.discovery.read));
  setText('d-waiting', fmt(d.discovery.waiting));
  setText('d-not', fmt(d.discovery.not_directories));
  setText('d-unreachable', fmt(d.discovery.unreachable));
  setText('d-known', fmt(d.discovery.directories));
  setText('d-again', fmt(d.discovery.revisited_last_day));
  rows('sources-body', d.discovery.sources, (r) => [r.source, fmt(r.read), fmt(r.directories), fmt(r.waiting)], 'No leads yet.');
  rows('jobs-body', d.discovery.jobs, (j) => [`${JOB[j.name] ?? j.name}${j.failing ? ' (failing)' : ''}`, j.running ? 'running now' : ago(j.last_ok, now), j.running ? '–' : until(j.next, now)], 'The crawler is not running in this process.');

  const rs = $('r-state');
  rs.textContent = d.runner.state === 'working' ? 'Working' : 'Idle';
  rs.dataset.on = d.runner.state === 'working' ? '1' : '0';
  setText('r-now', fmt(d.runner.working_now));
  setText('r-waiting', fmt(d.runner.waiting));
  setText('r-hour', fmt(d.runner.runs_last_hour));
  setText('r-hour-ok', fmt(d.runner.confirmed_last_hour));
  setText('r-last', ago(d.runner.last_run, now));
  const tries = d.runner.outcomes_last_day.reduce((a, o) => a + o.n, 0);
  rows('outcomes-body', d.runner.outcomes_last_day, (o) => [o.outcome, fmt(o.n), `${Math.round((o.n / Math.max(1, tries)) * 100)}%`], 'Nothing tried in the last 24 hours.');

  const item = (name, domain, when, tags = []) =>
    el('li', {}, el('span', { class: 'who' }, name, tags.length ? el('span', { class: 'tags' }, tags.map((t) => el('span', {}, t))) : null, el('small', {}, domain)), el('span', { class: 'when' }, ago(when, now)));
  $('new-list').replaceChildren(...(d.new_directories.length
    ? d.new_directories.map((x) => item(x.name, x.domain, x.at, [x.badge ? 'free with badge' : x.free ? 'free' : null, x.likely ? 'likely automatic' : null].filter(Boolean)))
    : [el('li', { class: 'none' }, 'None found yet.')]));
  $('confirmed-list').replaceChildren(...(d.confirmed.length ? d.confirmed.map((x) => item(x.directory, x.domain, x.at)) : [el('li', { class: 'none' }, 'None yet.')]));
}

function tick() {
  if (!loadedAt) return;
  const sec = Math.round((Date.now() - loadedAt) / 1000);
  setText('st-updated', failed ? `Could not reach the server; showing numbers from ${sec} s ago.` : sec < 2 ? 'Updated just now.' : `Updated ${sec} s ago.`);
}

async function load() {
  try {
    const r = await fetch('/api/v1/status', { headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    data = await r.json();
    loadedAt = Date.now();
    failed = false;
    draw();
  } catch {
    failed = true;
  }
  tick();
}

try {
  const first = JSON.parse($('st-data')?.textContent || 'null');
  if (first && first.at) {
    data = first;
    loadedAt = Date.now();
    draw();
  }
} catch {
  // The first fetch fills the page instead.
}
load();
let timer = setInterval(load, REFRESH_MS);
setInterval(tick, 1000);
// A tab nobody is looking at does not ask; it catches up the moment it is looked at again.
document.addEventListener('visibilitychange', () => {
  clearInterval(timer);
  if (document.hidden) return;
  load();
  timer = setInterval(load, REFRESH_MS);
});
let resizing;
addEventListener('resize', () => {
  clearTimeout(resizing);
  resizing = setTimeout(draw, 150);
});
addEventListener('scroll', hideTip, { passive: true });
