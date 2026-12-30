const $ = (id) => document.getElementById(id);
const MAX = 5000;
const GROUPS = [
  ['queued', 'Queued to be read'],
  ['waiting', 'Already in line, moved up'],
  ['listed', 'Already in the catalog'],
  ['read', 'Read before, not listed'],
  ['rejected', 'Not taken'],
];
const n = (v) => v.toLocaleString('en-US');

/** The addresses in whatever was pasted or dropped: a list, a CSV export, OPML, HTML, JSON. */
function addresses(text) {
  const out = /https?:\/\//i.test(text) && /[<{]/.test(text)
    ? [...text.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)].map((m) => m[0].replace(/&amp;/g, '&'))
    : text.split(/[\s,;|]+/).filter((w) => /^(https?:\/\/\S+|([\w-]+\.)+[a-z][a-z0-9-]+(\/\S*)?)$/i.test(w));
  return [...new Set(out.map((u) => u.replace(/[),.;]+$/, '')))];
}

function count() {
  const k = addresses($('ms-urls').value).length;
  $('ms-count').textContent = k ? `${n(k)} address${k === 1 ? '' : 'es'}` : '';
  return k;
}
function fail(message) {
  $('ms-error').textContent = message;
  $('ms-error').hidden = !message;
}

$('ms-urls').addEventListener('input', count);
$('ms-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const found = addresses(await f.text());
  fail(found.length ? '' : `No web addresses found in ${f.name}.`);
  if (found.length) $('ms-urls').value = [$('ms-urls').value.trim(), ...found].filter(Boolean).join('\n');
  e.target.value = '';
  count();
});

$('ms-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const urls = addresses($('ms-urls').value);
  if (!urls.length) return fail('Paste at least one web address.');
  fail('');
  $('ms-go').disabled = true;
  $('ms-go').textContent = 'Submitting';
  const sum = { queued: 0, results: [] };
  try {
    for (let i = 0; i < urls.length; i += MAX) {
      const r = await fetch('/api/v1/submit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ urls: urls.slice(i, i + MAX) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `The server answered ${r.status}. Try again in a minute.`);
      sum.queued += j.queued + j.waiting;
      sum.results.push(...j.results);
    }
  } catch (err) {
    fail(err.message || 'Could not reach the server. Try again.');
  }
  $('ms-go').disabled = false;
  $('ms-go').textContent = 'Submit';
  if (sum.results.length) show(sum);
});

function show(sum) {
  $('ms-headline').textContent = sum.queued ? `${n(sum.queued)} of ${n(sum.results.length)} in line to be read` : 'Nothing new on this list';
  $('ms-groups').replaceChildren(...GROUPS.flatMap(([status, label]) => {
    const rows = sum.results.filter((r) => r.status === status);
    if (!rows.length) return [];
    const d = document.createElement('details');
    const s = document.createElement('summary');
    s.textContent = `${label}: ${n(rows.length)}`;
    const ul = document.createElement('ul');
    ul.className = 'ms-list';
    ul.append(...rows.map((r) => {
      const li = document.createElement('li');
      li.textContent = r.reason ? `${r.url} (${r.reason})` : r.url;
      return li;
    }));
    d.append(s, ul);
    return [d];
  }));
  $('ms-result').hidden = false;
  $('ms-result').focus();
}
