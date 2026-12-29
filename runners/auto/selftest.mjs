// Runs the engine against a practice site on this machine, in a local TronBrowser: node selftest.mjs
import { createServer } from 'node:http';
import { ai, pick } from './ai.mjs';
import { local } from './browser.mjs';
import { submit } from './engine.mjs';
import { confirmation } from './page.mjs';

const page = (t, b) => `<!doctype html><meta charset=utf-8><title>${t}</title><body><h1>${t}</h1>${b}`;
const FORM = (extra = '', action = '') => `<form method=post action="${action}"><p><label>Tool name * <input name=n required></label><p><label>Website * <input type=url name=u required></label><p><label>Tagline <input name=t maxlength=50></label><p>Tell us about it<br><textarea name=d required></textarea>${extra}<p><label><input type=checkbox name=news> Send me the newsletter</label><p><button type=button>Boost for $49</button> <button>Submit tool</button></form>`;
const got = {};
const flags = {};
const ROBOT = () => FORM('<div class="g-recaptcha" data-sitekey="6Lpractice00000000000000000000000000000" style="width:300px;height:70px">robot?<textarea name="g-recaptcha-response" style="display:none"></textarea></div>');
let user = null, code = null;
const mails = [];
let pw = 'something we no longer know';
const LOGIN = '<form method=post><label>Email <input type=email name=e required></label><label>Password <input type=password name=p required></label><button>Log in</button></form><a href=/ours-forgot>Forgot password?</a> <a href=/ours-join>Sign up</a>';
const JOIN = '<form method=post><label>Email <input type=email name=e required></label><label>Password <input type=password name=p required></label><button>Create account</button></form><a href=/ours-login>Sign in</a>';
const server = createServer(async (q, s) => {
  const u = new URL(q.url, 'http://x'); let body = ''; for await (const c of q) body += c;
  const f = Object.fromEntries(new URLSearchParams(body)); const send = (h) => (s.setHeader('content-type', 'text/html'), s.end(h)); const go = (l) => s.writeHead(303, { location: l }).end();
  const post = q.method === 'POST';
  if (post) got[u.pathname] = f;
  switch (u.pathname) {
    case '/plain': return post ? send(page('Done', '<p>Thank you! We will review your tool within 3 days.</p>')) : send(page('Submit your tool', FORM()));
    case '/select': return post ? send(page('Done', '<p>Your listing has been submitted.</p>')) : send(page('Submit', FORM('<p><label>Category * <select name=c required><option value="">Select one<option>Marketing<option>Developer Tools<option>Cooking</select></label><p><label><input type=checkbox required name=ok> I agree to the terms *</label>')));
    case '/captcha': return send(page('Submit', FORM('<div class="g-recaptcha" style="width:300px;height:70px">robot?</div>')));
    case '/paid': return send(page('Submit', '<form><p><label>Tool name <input name=n></label><p><label>Website <input type=url name=u></label><p><button>Pay $29 and submit</button></form>'));
    case '/silent': return send(page('Submit', FORM()));
    case '/picky': return post ? send(page('Submit', `<p>The description is too short. Please enter at least 5000 characters.</p>${FORM()}`)) : send(page('Submit', FORM()));
    case '/asks': return send(page('Submit', FORM('<p><label>Annual revenue in USD * <input name=r required></label>')));
    case '/oauth': return send(page('Sign in', '<button>Continue with Google</button><button>Continue with GitHub</button>'));
    case '/home': return send(page('A directory', '<p>Welcome to the best directory of software on the web, with thousands of tools.</p><a href="/plain">Submit your tool</a> <a href="/about">About</a>'));
    case '/member': if (!user) return go('/signup'); return post ? send(page('Done', '<p>Submission received. It is pending review.</p>')) : send(page('Add your product', FORM()));
    case '/signup': if (post) { code = '482913'; mails.push({ at: Date.now(), links: [], codes: [code], email: f.e }); return go('/code'); } return send(page('Create your account', '<form method=post><p><label>Email <input type=email name=e required></label><p><label>Password <input type=password name=p required></label><p><label>Confirm password <input type=password name=p2 required></label><p><button>Create account</button></form><button>Continue with Google</button>'));
    case '/code': if (post) { if (f.c === code) { user = 1; return go('/dash'); } return send(page('Enter the code', 'invalid code')); } return send(page('Enter the code', '<p>We sent a code to your email.</p><form method=post><label>Verification code <input name=c maxlength=6></label><button>Verify</button></form>'));
    case '/magic': if (!user) return go('/mail-login'); return send(page('Welcome', '<p>Good to see you again. Pick something to do today, there is plenty.</p><a href="/import">Submit product</a> <a href="/archive">Launch archive</a>'));
    case '/mail-login': if (post) { mails.push({ at: Date.now(), codes: [], links: [`${base}/enter`] }); return send(page('Check your email', '<p>We sent you a sign-in link.</p>')); } return send(page('Log in', '<form method=post><label>Email <input type=email name=e></label><button>Continue with email</button></form><button>Continue with Google</button><form><p>Get our newsletter in your inbox</p><input type=email name=nl placeholder=you@example.com required><button>Subscribe</button></form>'));
    case '/enter': user = 1; return go('/magic');
    case '/import': return post ? go('/details') : send(page('Submit', '<form method=post><label>Product URL <input name=u type=url></label><button>Continue</button></form>'));
    case '/details': return post ? send(page('Done', '<p>Thanks! Your product is in the review queue.</p>')) : send(page('Details', `<style>.x{position:fixed;inset:0;background:#0008}</style><div class=x id=onetrust-consent-sdk><button>Accept all</button></div>${FORM().replace('<button>Submit tool', '<button id=go disabled>Submit tool')}<script>document.querySelector('[name=d]').oninput=()=>{go.disabled=false}</script>`));
    case '/plans-form': return post ? go('/p/acme-sons/plans') : send(page('Submit', FORM()));
    case '/p/acme-sons/plans': return send(page('Pick a plan for Acme & "Sons"', '<button>Pro launch $49</button> <a href="/p/acme-sons">Continue with free</a>'));
    case '/p/acme-sons': return send(page('Acme & "Sons"', '<p>Invoices that chase themselves. Visit website. Upvote.</p>'));
    case '/late': return post ? send(page('Done', '<p>Thanks for submitting.</p>')) : send(page('Submit', FORM().replace('<button>Submit tool', '<button id=go disabled>Submit tool') + '<script>setTimeout(()=>{go.disabled=false},900)</script>'));
    case '/taken': return post ? send(page('Create your account', '<p>An account with this email already exists.</p><form method=post><label>Email <input type=email name=e></label><label>Password <input type=password name=p></label><button>Sign up</button></form>')) : send(page('Create your account', '<form method=post><label>Email <input type=email name=e></label><label>Password <input type=password name=p></label><button>Sign up</button></form>'));
    // An account of ours whose password is lost: log in, be refused, ask for a new one by mail, set it, log in.
    case '/ours': if (user !== 'ours') return go('/ours-login'); return post ? send(page('Done', '<p>Your submission has been received.</p>')) : send(page('Submit', FORM()));
    case '/ours-login': if (post) { if (f.p === pw) { user = 'ours'; return go('/ours'); } return send(page('Log in', `<p>Invalid email or password.</p>${LOGIN}`)); } return send(page('Log in', LOGIN));
    case '/ours-join': return post ? send(page('Create your account', `<p>This email is already registered.</p>${JOIN}`)) : send(page('Create your account', JOIN));
    case '/ours-forgot': if (post) { mails.push({ at: Date.now(), codes: [], links: [`${base}/ours-new`] }); return send(page('Forgot password', '<p>Check your email for the link.</p>')); } return send(page('Forgot password', '<form method=post><label>Email <input type=email name=e required></label><button>Send reset email</button></form>'));
    case '/ours-new': if (post) { pw = f.p; return go('/ours-login'); } return send(page('Choose a new password', '<form method=post><label>New password <input type=password name=p required></label><label>Again <input type=password name=p2 required></label><button>Reset password</button></form>'));
    // A mail link that only counts once a button on its page is pressed.
    case '/press': if (user !== 'press') return go('/press-login'); return post ? send(page('Done', '<p>Thanks for submitting.</p>')) : send(page('Submit', FORM()));
    case '/press-login': if (post) { mails.push({ at: Date.now(), codes: [], links: [`${base}/press-confirm`] }); return send(page('Check your email', '<p>We sent you a sign-in link.</p>')); } return send(page('Log in', '<form method=post><label>Email <input type=email name=e></label><button>Email me a sign-in link</button></form>'));
    case '/press-confirm': if (post) { user = 'press'; return go('/press-home'); } return send(page('Almost there', '<form method=post><button>Confirm sign in</button></form>'));
    // Only a message that is gone again after a moment says it worked.
    case '/for-directories': return post ? send(page('Done', '<p>Thank you.</p>')) : send(page('Add your directory', '<form method=post><label>Website <input type=url name=u></label><button>Submit</button></form>'));
    case '/toast': return send(page('Submit', `${FORM()}<script>document.forms[0].onsubmit=(e)=>{e.preventDefault();const t=document.createElement('div');t.textContent='Product submitted successfully';document.body.append(t);setTimeout(()=>t.remove(),150);document.forms[0].reset()}</script>`));
    case '/api-says': return send(page('Submit', `${FORM()}<script>document.forms[0].onsubmit=(e)=>{e.preventDefault();fetch('/api-no',{method:'POST'})}</script>`));
    case '/api-no': return s.writeHead(422, { 'content-type': 'application/json' }).end('{"error":"This domain is not on our list"}');
    // The browser holds the form back over a field whose label did not say it was needed.
    case '/held': return send(page('Submit', FORM('<p><label>Favourite colour <input name=z pattern="[a-z]+" value="123"></label>')));
    case '/pictures': return post ? send(page('Done', '<p>Thank you for your submission.</p>')) : send(page('Submit', `${FORM('<p><label>Logo * <input type=file accept="image/*" name=l required></label><p><label>Screenshots * <input type=file accept="image/*" name=s required multiple></label><input type=hidden name=files>')}<script>document.forms[0].onsubmit=()=>{const f=document.forms[0];f.files.value=f.l.files[0].name+','+f.s.files[0].name}</script>`));
    // A wall of Google and GitHub buttons, the email way behind one more link, and a terms box the site drew itself.
    case '/wall': if (user !== 'wall') return go('/wall-in'); return post ? send(page('Done', '<p>Submission received. It is pending review.</p>')) : send(page('Add your product', FORM()));
    case '/wall-in': return send(page('Sign in', '<button>Continue with Google</button><button>Continue with GitHub</button><a href="/wall-email">Continue with email</a>'));
    case '/wall-email': if (post) { user = 'wall'; return go('/wall'); } return send(page('Create your account', '<form method=post><p><label>Email <input type=email name=e required></label><p><label>Password <input type=password name=p required></label><div role=checkbox aria-checked=false id=tos tabindex=0 style="width:18px;height:18px;border:1px solid">&nbsp;</div><label for=tos>I agree to the terms</label><p><button id=mk disabled>Create account</button></form><script>tos.onclick=()=>{tos.setAttribute("aria-checked","true");mk.disabled=false}</script>'));
    // No link to the form anywhere: it is where such forms usually are.
    case '/nolink': return send(page('A quiet directory', '<p>Hand-picked software for people who make things, updated every week by two editors who try each one.</p><a href="/about">About</a>'));
    case '/submit-startup': if (flags.listed) return post ? send(page('Done', '<p>Thanks! Your product is in the review queue.</p>')) : send(page('Get listed', FORM())); return send(page('Dashboard', '<p>Welcome back. Nothing here yet, but this page has some words on it so it looks real.</p>'));
    // Not a word: its own server takes the form, and the page empties it.
    case '/quiet': return send(page('Submit', `${FORM()}<script>document.forms[0].onsubmit=(e)=>{e.preventDefault();fetch('/api/tools',{method:'POST',body:new URLSearchParams(new FormData(document.forms[0]))}).then(()=>document.forms[0].reset())}</script>`));
    case '/api/tools': return s.writeHead(201, { 'content-type': 'application/json' }).end('{"id":7}');
    // Sent once before: the directory says it already has it.
    case '/dupe': return post ? send(page('Submit', `<p>This website has already been submitted to our directory.</p>${FORM()}`)) : send(page('Submit', FORM()));
    // A CAPTCHA, and the answer a solver gives is what the site checks.
    case '/robot': return post ? (f['g-recaptcha-response'] === 'tok-123' ? send(page('Done', '<p>Thanks for submitting.</p>')) : send(page('Submit', `<p>Invalid captcha, please try again.</p>${ROBOT()}`))) : send(page('Submit', ROBOT()));
    // A first step whose server answers and whose next step is empty: not done, the second step is.
    case '/steps': return send(page('Submit', `<form id=a><p><label>Tool name * <input name=n required></label><p><label>Website * <input type=url name=u required></label><p><button>Continue</button></form><script>a.onsubmit=(e)=>{e.preventDefault();fetch('/api/items',{method:'POST',body:new URLSearchParams(new FormData(a))}).then(()=>{document.body.innerHTML='<h1>Submit</h1><form method=post action="/steps-2"><p><label>Tagline * <input name=t required></label><p>Tell us about it<br><textarea name=d required></textarea><p><button>Submit tool</button></form>'})}</script>`));
    case '/api/items': return s.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    case '/steps-2': return send(page('Done', '<p>Thanks! Your product is in the review queue.</p>'));
    // The page holds the form back and asks its server for nothing: it never left, so it was not sent.
    case '/mute': return send(page('Submit', `${FORM()}<script>document.forms[0].onsubmit=(e)=>{e.preventDefault()}</script>`));
    // Boxes that are a choice: one has to be ticked before the form goes.
    case '/boxes': return send(page('Submit', `${FORM('<p>Platforms</p><label><input type=checkbox name=web> Web</label><label><input type=checkbox name=ios> iOS</label><label><input type=checkbox name=android> Android</label>')}<p id=m></p><script>document.forms[0].onsubmit=(e)=>{e.preventDefault();const f=document.forms[0];if(!f.web.checked&&!f.ios.checked&&!f.android.checked){m.textContent='Choose at least one platform.';return}fetch('/api/tools',{method:'POST',body:new URLSearchParams(new FormData(f))}).then(()=>f.reset())}</script>`));
    // A small sum instead of a CAPTCHA, and a contact's name where the customer gave no person's.
    case '/sum': return post ? (f.q === '7' ? send(page('Done', '<p>Thanks for submitting.</p>')) : send(page('Submit', `<p>Submission failed. There was a problem with your submission: answer the math equation.</p>${FORM()}`))) : send(page('Submit', FORM('<p><label>Contact Name * <input name=c required></label><p><label>Are you human? What is 3 + 4 * <input name=q required></label>')));
    // A CAPTCHA the page does not show: it only says so once the form is sent without one.
    case '/hidden-robot': { const F = FORM('<div data-sitekey="6Lpractice00000000000000000000000000000" style="display:none"><textarea name="g-recaptcha-response"></textarea></div><script src="/recaptcha/api.js"></script>'); return post ? (f['g-recaptcha-response'] === 'tok-123' ? send(page('Done', '<p>Thanks for submitting.</p>')) : send(page('Submit', `<p>Please complete the captcha before submitting.</p>${F}`))) : send(page('Submit', F)); }
    case '/recaptcha/api.js': return s.writeHead(200, { 'content-type': 'text/javascript' }).end('');
    // A newsletter box is not a way to sign in.
    case '/letter': return send(page('Tools weekly', '<p>The best new tools every week, read by thousands of makers around the whole world, free.</p><a href="/x-login">Sign in</a><form method=post><input type=email name=nl placeholder="you@example.com" required><button>Subscribe</button></form>'));
    default: return send(page('Dashboard', '<p>Welcome back. Nothing here yet, but this page has some words on it so it looks real.</p>'));
  }
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = local('autotest');
const PNG = (name) => ({ name, type: 'image/png', base64: 'iVBORw0KGgo=' });
const facts = { name: 'Acme & "Sons"', url: 'https://acme.test/', tagline: 'Invoices that chase themselves, politely, until the money is in', short_description: 'Invoices that chase themselves.', description: 'Acme sends invoices and follows up.\nIt stops when they are paid.', categories: 'invoicing, saas' };
const run = (path, ask = async (_a, open, keys) => pick({ fields: open.flatMap((x) => (x.options ? [{ n: x.n, option: 'Developer Tools' }] : [{ n: x.n, fact: 'invented_fact' }])) }, open, keys), known = false, captcha = null) =>
  submit({ browser, captcha, log: process.env.V ? console.log : undefined, url: base + path, facts, about: 'Acme', ask, settleMs: 350, mail: async ({ used }) => mails.filter((m) => !used?.has(m)).at(-1) ?? null, pictures: { logo: PNG('logo.png'), shot: PNG('screenshot.png') }, account: { email: 'go-1@in.submitfleet.com', username: 'go1', password: 'pw-A7!xxxxxxx', known } });
let bad = 0;
const expect = async (path, status, check = () => true, known = false, captcha = null) => {
  const r = await run(path, undefined, known, captcha).catch((e) => ({ status: 'threw', reason: e.message }));
  const ok = r.status === status && check(r, got[path]);
  if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'BAD ', path, r.status, r.confirmation ?? r.reason ?? '', ok ? '' : JSON.stringify(got[path]));
};
await expect('/plain', 'submitted', (r, f) => f.n === facts.name && f.u === facts.url && f.t.length <= 50 && f.d.replace(/\r/g, '') === facts.description && !f.news && /Thank you/.test(r.confirmation) && Object.keys(r.recipe.map).length >= 4);
await expect('/select', 'submitted', (_r, f) => f.c === 'Developer Tools' && f.ok);
await expect('/captcha', 'needs_human', (r) => r.outlook === 'captcha');
await expect('/paid', 'skipped', (r) => r.outlook === 'paid');
await expect('/silent', 'unconfirmed');
await expect('/picky', 'needs_human', (r) => /too short/i.test(r.reason));
await expect('/asks', 'needs_human', (r) => /revenue/i.test(r.reason) && !got['/asks']);
await expect('/oauth', 'needs_human', (r) => r.outlook === 'sso');
await expect('/home', 'submitted');
await expect('/member', 'submitted', (_r, f) => f.n === facts.name && got['/signup'].e === 'go-1@in.submitfleet.com' && got['/signup'].p === got['/signup'].p2);
await expect('/plans-form', 'submitted', (r) => r.listing_url === base + '/p/acme-sons');
await expect('/late', 'submitted');
user = null;
await expect('/magic', 'submitted', (_r, f) => got['/details']?.n === facts.name && got['/import'].u === facts.url && !got['/mail-login'].nl);
await expect('/taken', 'needs_human', (r) => /already exists/.test(r.reason));
user = null; mails.length = 0;
await expect('/ours', 'submitted', () => pw === 'pw-A7!xxxxxxx', true);
user = null; mails.length = 0; pw = 'lost again';
await expect('/ours', 'submitted', () => pw === 'pw-A7!xxxxxxx');
user = null; mails.length = 0;
await expect('/press', 'submitted');
await expect('/toast', 'submitted', (r) => /submitted successfully/.test(r.confirmation));
await expect('/api-says', 'needs_human', (r) => /not on our list/.test(r.reason));
await expect('/held', 'needs_human', (r) => /colour/.test(r.reason));
await expect('/pictures', 'submitted', (_r, f) => f.files === 'logo.png,screenshot.png');
{
  const no = ['No refunds once your listing is live', "We check every directory by hand before it goes live, and we'll email you either way", 'thanks, submit for free review Terms Privacy', 'No badge, live in minutes Free listings join the review queue once our badge is on the homepage', 'Back Free launches go live after admin review Sign in to launch Your place in line $0'];
  const yes = ['Thanks, your listing is in review', 'Your tool has been submitted and will go live after review', 'Submission successful', 'Thank you for adding your Web site to the search engine', 'Thank you'];
  const wrong = [...no.filter((q) => confirmation({ text: '' }, { text: q })), ...yes.filter((q) => !confirmation({ text: '' }, { text: q }))];
  if (wrong.length) bad++;
  console.log(wrong.length ? 'BAD ' : 'ok  ', 'what counts as confirmed', wrong.join(' / '));
}
await expect('/for-directories', 'needs_human', (r) => r.outlook === 'no_form' && !got['/for-directories']);
// Engine 5: the email way past sign-in buttons, forms no link leads to, answers without words, and CAPTCHAs.
await expect('/wall', 'submitted', (_r, f) => f.n === facts.name && got['/wall-email'].e === 'go-1@in.submitfleet.com');
await expect('/nolink', 'needs_human', (r) => r.outlook === 'no_form' && r.evidence?.url?.endsWith('/nolink'));
flags.listed = true;
await expect('/nolink', 'submitted', () => got['/submit-startup']?.n === facts.name);
flags.listed = false;
await expect('/quiet', 'submitted', (r) => /accepted the form/.test(r.confirmation) && got['/api/tools']?.n === facts.name);
await expect('/dupe', 'submitted', (r) => /already has it/.test(r.confirmation));
await expect('/robot', 'needs_human', (r) => r.outlook === 'captcha' && !got['/robot']);
await expect('/robot', 'submitted', (_r, f) => f['g-recaptcha-response'] === 'tok-123', false, async (c) => (c.kind === 'recaptcha_v2' && c.site_key.startsWith('6Lpractice') && c.website_url.endsWith('/robot') ? 'tok-123' : null));
await expect('/robot', 'needs_human', (r) => r.outlook === 'captcha', false, async () => null);
await expect('/letter', 'needs_human', (r) => r.outlook === 'no_form' && !got['/letter']);
// Engine 6: a next step is not the end, a form that never left the page was not sent, and what forms ask besides the profile.
await expect('/steps', 'submitted', (r) => /Thanks/.test(r.confirmation) && got['/steps-2']?.t && got['/api/items']?.n === facts.name);
await expect('/mute', 'needs_human', (r) => /did not go/.test(r.reason) && r.evidence?.kind === 'product_form');
await expect('/boxes', 'submitted', (r) => /accepted the form/.test(r.confirmation) && got['/api/tools']?.web === 'on' && !got['/api/tools']?.ios);
await expect('/hidden-robot', 'needs_human', (r) => r.outlook === 'captcha');
await expect('/hidden-robot', 'submitted', (_r, f) => f['g-recaptcha-response'] === 'tok-123', false, async (c) => (c.site_key.startsWith('6Lpractice') ? 'tok-123' : null));
await expect('/sum', 'submitted', (_r, f) => f.q === '7' && f.c === `${facts.name} Team`);
// The model is only asked what code cannot settle, and only for a number.
{
  const asked = [];
  const ask = ai({ key: 'x', models: ['m'], fetch: async (_u, o) => { asked.push(JSON.parse(o.body).messages[0].content); return { json: async () => ({ choices: [{ message: { content: 'The answer is 2.' } }] }) }; } });
  const got = await ask('Acme: x. Categories: developer tools, security Pricing: freemium', [
    { n: 1, type: 'select', label: 'Category', options: ['Select one', 'Cooking', 'Developer Tools', 'Security'], required: true },
    { n: 2, type: 'select', label: 'Pricing model', options: ['Free', 'Freemium', 'Paid'] },
    { n: 3, type: 'select', label: 'Audience', options: ['Choose', 'Parents', 'Engineers'] },
    { n: 4, type: 'select', label: 'How did you hear about us?', options: ['Friend', 'Google', 'Other'] }], []);
  const ok = got.get(1).option === 'Developer Tools' && got.get(2).option === 'Freemium' && got.get(3).option === 'Engineers' && got.get(4).option === 'Other' && asked.length === 1;
  if (!ok) bad++;
  console.log(ok ? 'ok  ' : 'BAD ', 'choices', JSON.stringify([...got]), asked.length);
}
server.close();
console.log(bad ? `${bad} failed` : 'all good');
process.exit(bad ? 1 : 0);
