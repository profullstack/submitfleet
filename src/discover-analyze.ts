/**
 * Reading a site's own HTML to tell whether it is a place that takes submissions, and what its
 * submit form asks for. Code only: nothing here calls a model or opens a browser, so tens of
 * thousands of sites can be read for the price of two page fetches each.
 *
 * What comes out is a guess, and is stored as one (`auto_hint`): the automatic runner's own try at
 * the form is what decides whether a directory "works".
 */

export interface Link {
  url: string;
  host: string;
  /** Visible words of the anchor, or the alt/title of the picture it wraps. */
  text: string;
  /** The picture inside the anchor, if any: its src, alt and title in one string. */
  img: string;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) =>
  s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) || 32)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16) || 32)).replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decode(m[2] ?? m[3] ?? m[4] ?? '').trim() : '';
}

export const hostOf = (h: string) => h.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');

/** Removes <script>…</script> and the like by position, so an unclosed one ends the text instead of stalling on it. */
function dropBlocks(html: string): string {
  const low = html.toLowerCase();
  const names = ['script', 'style', 'noscript', 'svg', 'template'];
  // Where each kind next opens. Found once and moved forward: a kind the page does not have is searched for once.
  const next = names.map((n) => low.indexOf(`<${n}`));
  let out = '';
  let at = 0;
  for (;;) {
    let k = -1;
    for (let i = 0; i < names.length; i++) {
      if (next[i]! >= 0 && next[i]! < at) next[i] = low.indexOf(`<${names[i]}`, at);
      if (next[i]! >= 0 && (k < 0 || next[i]! < next[k]!)) k = i;
    }
    if (k < 0) return out + html.slice(at);
    const first = next[k]!;
    out += `${html.slice(at, first)} `;
    const close = low.indexOf(`</${names[k]}`, first);
    if (close < 0) return out;
    const gt = low.indexOf('>', close);
    at = gt < 0 ? html.length : gt + 1;
  }
}

/** Words a person would see: scripts, styles and tags removed. */
export function visibleText(html: string): string {
  return decode(dropBlocks(html.length > 800_000 ? html.slice(0, 800_000) : html).replace(/<!--[\s\S]{0,20000}?-->/g, ' ').replace(/<[^>]{0,5000}>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Pages are read up to this many characters: the head, the navigation and the first screens of listings. */
const READ = 800_000;
/** An anchor's contents are looked at this far: a call to action or a card, never the rest of a broken page. */
const ANCHOR = 3000;

/**
 * Links of a page. Scanned by position, not one pattern over the whole text: a page of unclosed
 * anchors must cost the same as a tidy one.
 */
export function pageLinks(html: string, base: string): Link[] {
  const out: Link[] = [];
  const doc = html.length > READ ? html.slice(0, READ) : html;
  const low = doc.toLowerCase();
  let at = 0;
  while (out.length < 4000) {
    const open = low.indexOf('<a', at);
    if (open < 0) break;
    at = open + 2;
    const next = low.charCodeAt(open + 2);
    // "<a " or "<a\n", not "<abbr" or "<article".
    if (!(next === 32 || next === 9 || next === 10 || next === 13)) continue;
    const end = low.indexOf('>', open);
    if (end < 0) break;
    const tag = doc.slice(open + 2, end);
    at = end + 1;
    const href = attr(tag, 'href');
    if (!href || /^(#|javascript:|mailto:|tel:|data:)/i.test(href)) continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    // The closing tag is looked for inside the window only: searching the rest of the page for one that is not
    // there, once per anchor, is the quadratic cost this function exists to avoid.
    const close = low.slice(end + 1, end + 1 + ANCHOR).indexOf('</a');
    const inner = doc.slice(end + 1, end + 1 + (close < 0 ? ANCHOR : close));
    const imgTag = /<img\b[^>]*>/i.exec(inner)?.[0] ?? '';
    const img = imgTag ? `${attr(imgTag, 'src')} ${attr(imgTag, 'alt')} ${attr(imgTag, 'title')}`.trim() : '';
    const text = (visibleText(inner) || attr(tag, 'aria-label') || attr(tag, 'title') || (imgTag ? attr(imgTag, 'alt') : '')).slice(0, 160);
    u.hash = '';
    out.push({ url: u.toString(), host: hostOf(u.hostname), text, img });
  }
  return out;
}

// ── Which links lead somewhere worth reading ─────────────────────────────────

/** Platforms, networks and infrastructure: never a directory to submit a product to through a form of its own. */
const NEVER =
  /(^|\.)(google|gstatic|googleapis|youtube|youtu|facebook|fb|instagram|twitter|x|t|linkedin|tiktok|pinterest|reddit|discord|discordapp|telegram|whatsapp|snapchat|threads|bsky|mastodon|medium|substack|github|gitlab|bitbucket|npmjs|pypi|apple|microsoft|live|office|bing|amazon|amazonaws|cloudflare|cloudfront|vercel|netlify|heroku|stripe|paypal|gumroad|lemonsqueezy|shopify|wix|squarespace|wordpress|wp|blogspot|tumblr|gravatar|w3|schema|archive|wikipedia|wikimedia|creativecommons|mozilla|opera|brave|duckduckgo|yahoo|yandex|baidu|vimeo|twitch|spotify|soundcloud|zoom|slack|notion|figma|canva|dropbox|calendly|typeform|tally|airtable|jotform|intercom|crisp|hubspot|mailchimp|sentry|trustpilot|g2|capterra|crunchbase|ycombinator|producthunt|openai|anthropic|chatgpt|huggingface|replit|codepen|stackoverflow|stackexchange|quora|whatsapp|bit|t|goo|ow|buff|lnkd|tinyurl|cal|doubleclick|googletagmanager|google-analytics|jsdelivr|unpkg|cdnjs|fonts|fontawesome|bootstrapcdn|jquery|gov|edu|mil)\.[a-z.]{2,}$/i;

export const ignoredHost = (host: string) => !host.includes('.') || NEVER.test(host) || /\.(gov|edu|mil)(\.[a-z]{2})?$/.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.length > 80;

/** A host whose name says "list of things": worth one look when another site links to it. */
export const DIRECTORY_HOST =
  /(director|listing|\bdir\b|tools?\b|toolbox|toolkit|launch|hunt|startup|saas|\bapps?\b|showcase|awesome|alternat|catalog|collection|finder|\bhub\b|index|stack|market|store|gallery|resources?|submit|backlink|bookmark|\bai\b|aitool|agents?\b|\bmcp\b|\bgpts?\b|indie|maker|founder|product|software|webtool|nocode|opensource|plugins?|extensions?|templates?|themes?|review|compare|ranking|\btop\b|\bbest\b|trend)/i;

/** The stricter test for a bare host name from a bulk list, where nothing else vouches for it. */
export const DIRECTORY_NAME =
  /(director|listing|tool|\bai[-]?(hub|list|hunt|dir|index|finder|stack|pedia|verse|zone|land|base|box|collection|library|search|scout|valley|center|depot)|launch|hunt(er|s)?\b|startup(s|list|hub|base|dir|index|rank|buffer|stash|inspire|tracker)?\b|saas(hub|list|dir|base|hunt|index|pedia|worthy|genius)?\b|showcase|awesome|alternat|catalog|collection|finder|\bhub\b|\bindex\b|submit|backlink|bookmark|\bgpts?(store|hunt|list|dir)?\b|indie|maker|\bmcp|agents?(list|hub|dir|index|store|hunt)?\b|webdir|linkdir|\bdir\b|dirs?\b|listed|featured|product(hunt|list|s?hub)|stack(list|hub|share)|nocode|opensource|betalist|betapage)/i;

/**
 * A "Featured on X" badge: the picture link a directory gives its listed products to put on their own
 * site. Finding one on a product's page names a directory that lists products and has a badge to show
 * for it, which is exactly the kind we can be listed on for free.
 */
const BADGE = /(badge|featured[-_ ]?(on|in)|listed[-_ ]?on|launched[-_ ]?on|verified[-_ ]?on|as[-_ ]?seen|embed[-_ ]?image|\bwidget|vote[-_ ]?for|review[-_ ]?us|find[-_ ]?us[-_ ]?on|utm_source=badge)/i;
export const isBadgeLink = (l: Link) => Boolean(l.img) && (BADGE.test(l.img) || BADGE.test(l.url) || /^(featured|listed|launched|verified|find us|vote for us|review us|rated|as seen) (on|in)\b/i.test(l.text));

// ── The home page ────────────────────────────────────────────────────────────

const THING = '(tool|product|startup|app|site|website|web ?site|listing|project|saas|business|company|url|link|resource|software|ai|agent|server|mcp|director(y|ies)|game|extension|plugin|theme|template|service|platform|store|shop|brand|community|newsletter|podcast|api|bot|gpt|prompt|model|dataset|library|package|repo|launch|idea|side ?project|boilerplate|kit)s?';
const SUBMIT_STRONG = new RegExp(`\\b(submit|add|list|post|launch|suggest|promote|share|recommend|register|feature)\\b.{0,25}?\\b(your |yours|a |an |new |my |our |the )?${THING}\\b`, 'i');
const SUBMIT_NAV = /^\W*(submit|submit now|submit here|submit yours|add listing|add yours|add new|get listed|get featured|list your \w+|list yours|launch|launch now|post|\+ ?submit|\+ ?add|submission|submissions)\W*$/i;
/** The submit word leads the path (after at most a language or one section): /submit, /en/submit, /tools/submit-free. */
const SUBMIT_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:[a-z0-9-]{2,20}\/)?(submit|submission|submissions|add|new|launch|post|suggest|get-listed|get-featured|list-your-[a-z-]+|add-listing|add-your-[a-z-]+|submit-[a-z-]+|add-[a-z]+|new-[a-z]+)\/?$/i;
/** A listed thing, a category or an article: never the submit page, whatever its title says. */
const NOT_SUBMIT_PATH = /^\/(?:[a-z]{2}\/)?(blog|news|articles?|posts?|categor(y|ies)|tags?|topics?|items?|tools?|products?|startups?|apps?|listings?|alternatives?|compare|vs|best|top|guides?|docs?|help|faq|about|pricing|privacy|terms)\/[^/]+/i;
/** Submissions of another kind: papers, tickets, jobs, stories. Not somewhere a product gets listed. */
const NOT_A_LISTING = /\b(manuscript|paper|abstract|ticket|request|bug|issue|feedback|complaint|claim|assignment|resume|cv|application|job|vacanc|guest post|article|story|stories|tip|news|press release|event|photo|video|recipe|poem|testimonial|question|comment|review|rfp|proposal|pull request|patch|report|essay|entry|entries|nomination|quote|order|payment|form 10|tax|homework|sitemap)\b/i;
/** Forms hosted elsewhere: a person can fill them, and so can a browser, but the directory's own page has no form. */
const FORM_HOST = /(^|\.)(tally\.so|typeform\.com|airtable\.com|forms\.gle|docs\.google\.com|jotform\.com|fillout\.com|formspree\.io|notion\.site|paperform\.co|formstack\.com|wufoo\.com|cognitoforms\.com|youform\.com|zcal\.co)$/i;

const HOME_WORDS = /\b(director(y|ies)|listings?|launch(pad| platform| your)?|discover|curated|collection|catalog(ue)?|tools?|startups?|products?|apps?|resources|alternatives|showcase|marketplace|hub|index|hunt|makers?|founders?|indie|submit|browse|categories|trending|featured|newest|upvotes?)\b/gi;
/** Detail pages of a listing: /tool/x, /product/y. Many of them on one page means a grid of listed things. */
const DETAIL = /^\/(tools?|products?|startups?|apps?|listings?|items?|sites?|ai|software|projects?|p|t|s|d|directory|directories|compan(y|ies)|resources?|launch(es)?|servers?|agents?|posts?|entry|entries|detail|view|go|out|visit)\/[^/]+\/?$/i;

export interface HomeSignals {
  title: string;
  site_name: string;
  description: string;
  /** Where the submit form may be, best guess first. */
  submit: string[];
  /** 0 = nothing says directory; 5 and up = reads like one. */
  score: number;
  reasons: string[];
  /** Links to other hosts. */
  outbound: Link[];
  /** The site's own pages for the things it lists (/tool/x), in page order: the newest usually come first. */
  listings: string[];
  /** A bot wall or challenge page instead of the site. */
  wall: boolean;
  /** Almost nothing in the HTML: the page is drawn by JavaScript. */
  empty: boolean;
}

const meta = (html: string, key: string) => {
  const re = new RegExp(`<meta\\b[^>]*(?:name|property)\\s*=\\s*["']${key}["'][^>]*>`, 'i');
  const tag = re.exec(html)?.[0];
  return tag ? attr(tag, 'content').replace(/\s+/g, ' ').trim() : '';
};

export const isWall = (html: string, text = visibleText(html)) =>
  /(cf-browser-verification|cf_chl_|challenge-platform|just a moment\.\.\.|attention required! \| cloudflare|verifying you are human|vercel security checkpoint|_vercel\/security|ddos-guard|px-captcha|perimeterx|datadome|incapsula|access denied|are you a robot|enable javascript and cookies to continue)/i.test(html.slice(0, 20_000)) && text.length < 1500;

export function analyzeHome(page: string, pageUrl: string): HomeSignals {
  const html = page.length > READ ? page.slice(0, READ) : page;
  const here = hostOf(new URL(pageUrl).hostname);
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const description = (meta(html, 'description') || meta(html, 'og:description')).slice(0, 400);
  const site_name = meta(html, 'og:site_name').slice(0, 80);
  const links = pageLinks(html, pageUrl);
  const text = visibleText(html);
  const reasons: string[] = [];

  const ranked: Array<{ url: string; s: number }> = [];
  for (const l of links) {
    const same = l.host === here || l.host.endsWith(`.${here}`) || here.endsWith(`.${l.host}`);
    const form = FORM_HOST.test(l.host);
    if (!same && !form) continue;
    let s = 0;
    const path = new URL(l.url).pathname;
    // A call to action is a few words. A long anchor is a listing card that happens to say "launch your product".
    const cta = l.text.length <= 40;
    if (cta && SUBMIT_STRONG.test(l.text)) s += 3;
    else if (SUBMIT_NAV.test(l.text)) s += 2;
    if (same && SUBMIT_PATH.test(path)) s += 3;
    if (form && s < 2) continue;
    else if (same && NOT_SUBMIT_PATH.test(path)) s -= 4;
    if (NOT_A_LISTING.test(l.text) || NOT_A_LISTING.test(path.replace(/[-_/]/g, ' '))) s -= 6;
    if (s >= 2) ranked.push({ url: l.url, s });
  }
  ranked.sort((a, b) => b.s - a.s);
  const submit = [...new Set(ranked.map((r) => r.url))].slice(0, 3);
  let score = 0;
  if (ranked[0]) {
    score += Math.min(3, ranked[0].s >= 3 ? 3 : 2);
    reasons.push(`submit link (${ranked[0].s})`);
  }

  const words = new Set((`${title} ${description} ${text.slice(0, 1500)}`.match(HOME_WORDS) ?? []).map((w) => w.toLowerCase()));
  const kw = Math.min(3, Math.floor(words.size / 2));
  if (kw) {
    score += kw;
    reasons.push(`${words.size} directory words`);
  }

  const outbound = links.filter((l) => l.host !== here && !l.host.endsWith(`.${here}`) && !here.endsWith(`.${l.host}`));
  const outHosts = new Set(outbound.filter((l) => !ignoredHost(l.host)).map((l) => l.host));
  const detail = new Map<string, number>();
  const listings = new Set<string>();
  for (const l of links) {
    if (l.host !== here) continue;
    const p = new URL(l.url).pathname;
    if (!DETAIL.test(p)) continue;
    detail.set(p.split('/')[1]!, (detail.get(p.split('/')[1]!) ?? 0) + 1);
    if (!SUBMIT_PATH.test(p)) listings.add(l.url.replace(/#.*$/, ''));
  }
  const grid = Math.max(0, ...detail.values());
  if (grid >= 8) {
    score += 2;
    reasons.push(`${grid} listing pages`);
  } else if (outHosts.size >= 25) {
    score += 2;
    reasons.push(`${outHosts.size} sites linked`);
  } else if (outHosts.size >= 8 || grid >= 4) {
    score += 1;
    reasons.push('some listings');
  }
  if (DIRECTORY_HOST.test(here.replace(/\.[a-z.]+$/, ''))) {
    score += 1;
    reasons.push('name');
  }
  return { title, site_name, description, submit, score, reasons, outbound, listings: [...listings].slice(0, 60), wall: isWall(html, text), empty: links.length < 3 && text.length < 300 };
}

// ── The submit page ──────────────────────────────────────────────────────────

export type Captcha = 'recaptcha' | 'recaptcha_v3' | 'hcaptcha' | 'turnstile' | 'other';

export interface SubmitSignals {
  form: boolean;
  /** Text-like inputs and text areas. */
  fields: number;
  url_field: boolean;
  email_field: boolean;
  password_field: boolean;
  file_field: boolean;
  captcha: Captcha | null;
  oauth: string[];
  /** Only "Continue with Google/GitHub": no email or password to sign in with. */
  sso_only: boolean;
  /** The page asks to sign in before the form is shown. */
  login_wall: boolean;
  /** Prices on the page, in whole currency units. */
  money: number[];
  free: boolean;
  checkout: boolean;
  /** A badge or link back: `required` when a free listing depends on it. */
  badge: 'required' | 'offered' | null;
  external_form: boolean;
  empty: boolean;
  wall: boolean;
}

const OAUTH: Array<[string, RegExp]> = [
  ['google', /(continue|sign ?in|log ?in|sign ?up|register|connect) (with|using|via) google|accounts\.google\.com\/o\/oauth|\/auth\/google|provider=google|google-oauth|gsi\/client/i],
  ['github', /(continue|sign ?in|log ?in|sign ?up|register|connect) (with|using|via) github|github\.com\/login\/oauth|\/auth\/github|provider=github/i],
  ['twitter', /(continue|sign ?in|log ?in|sign ?up|connect) (with|using|via) (twitter|x)\b|\/auth\/twitter|provider=twitter/i],
  ['linkedin', /(continue|sign ?in|log ?in|sign ?up|connect) (with|using|via) linkedin|\/auth\/linkedin|provider=linkedin/i],
];

export function analyzeSubmit(page: string, pageUrl: string, askedUrl = pageUrl): SubmitSignals {
  const html = page.length > READ ? page.slice(0, READ) : page;
  const text = visibleText(html);
  const low = text.toLowerCase();
  const inputs = html.match(/<(input|textarea|select)\b[^>]*>/gi) ?? [];
  let fields = 0;
  let url_field = false;
  let email_field = false;
  let password_field = false;
  let file_field = false;
  for (const tag of inputs) {
    const type = (attr(tag, 'type') || (tag.startsWith('<textarea') ? 'textarea' : tag.startsWith('<select') ? 'select' : 'text')).toLowerCase();
    if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'image', 'reset', 'search'].includes(type)) continue;
    const what = `${attr(tag, 'name')} ${attr(tag, 'id')} ${attr(tag, 'placeholder')} ${attr(tag, 'aria-label')} ${attr(tag, 'autocomplete')}`.toLowerCase();
    if (type === 'password') password_field = true;
    else if (type === 'file') file_field = true;
    else if (type === 'email' || /\be-?mail\b/.test(what)) email_field = true;
    if (type === 'url' || /\b(url|website|web ?site|link|domain|homepage|https?:)/.test(what)) url_field = true;
    if (!['password', 'file'].includes(type)) fields++;
  }
  // React pages often have inputs and no <form> around them.
  const form = fields > 0 && (/<form\b/i.test(html) || fields >= 2);

  let captcha: Captcha | null = null;
  if (/cf-turnstile|challenges\.cloudflare\.com\/turnstile/i.test(html)) captcha = 'turnstile';
  else if (/h-captcha|hcaptcha\.com\/1\/api/i.test(html)) captcha = 'hcaptcha';
  else if (/class=["'][^"']*g-recaptcha|recaptcha\/api\.js(?![^"']*render=[^e"'])|data-sitekey/i.test(html)) captcha = 'recaptcha';
  else if (/recaptcha\/(api|enterprise)\.js[^"']*render=|grecaptcha\.execute/i.test(html)) captcha = 'recaptcha_v3';
  else if (/friendlycaptcha|frc-captcha|mtcaptcha|arkoselabs|funcaptcha|geetest|captcha\.js|<img[^>]+captcha|name=["']captcha/i.test(html)) captcha = 'other';

  const oauth = OAUTH.filter(([, re]) => re.test(html)).map(([k]) => k);
  const asked = new URL(askedUrl);
  const got = new URL(pageUrl);
  const authPath = /\/(log[-_]?in|sign[-_]?in|sign[-_]?up|signup|register|auth|account\/login|users\/sign_in|sso)(\/|$|\?)/i;
  const moved = authPath.test(got.pathname) && !authPath.test(asked.pathname);
  const asks = /\b(sign in|log in|login|sign up|create an account|register) (to|before|first|and) (submit|add|list|post|launch|continue)|you (must|need to) be (logged|signed) in|please (log|sign) in/i.test(text);
  const login_wall = moved || (asks && !url_field) || (password_field && !url_field);
  const sso_only = oauth.length > 0 && !email_field && !password_field && !url_field && (login_wall || /\b(sign in|log in|continue with|sign up)\b/i.test(text));

  const money = [...low.matchAll(/(?:\$|€|£|usd ?)\s?(\d{1,4})(?:[.,]\d{2})?\b/g)].map((m) => Number(m[1])).filter((n) => n > 0).slice(0, 12);
  const free = /\bfree\b|no cost|at no charge|\$0\b|gratis|kostenlos|gratuit/i.test(text);
  const checkout = /(checkout\.stripe\.com|buy\.stripe\.com|js\.stripe\.com|lemonsqueezy\.com\/(checkout|buy)|paddle\.com|gumroad\.com\/l\/|paypal\.com\/(sdk|checkoutnow)|polar\.sh\/checkout|creem\.io)/i.test(html) || /\b(pay now|buy now|purchase|checkout|one[- ]time (fee|payment)|listing fee|submission fee)\b/i.test(text);

  let badge: SubmitSignals['badge'] = null;
  if (/\b(badge|backlink|back-link|link back|link to us|reciprocal link|dofollow|do-follow|embed (the|our|this) (code|badge)|featured on)\b/i.test(text)) {
    badge = 'offered';
    if (
      /\b(free)\b[^.!?]{0,140}\b(badge|backlink|link back|reciprocal)\b/i.test(text) ||
      /\b(badge|backlink|link back|reciprocal link)\b[^.!?]{0,140}\b(required|mandatory|must|free listing|for free|to get listed|to be listed|to qualify|verif|in exchange|before (we|you|your))\b/i.test(text) ||
      /\b(add|place|put|include|embed|display|install)\b[^.!?]{0,60}\b(badge|backlink)\b[^.!?]{0,120}\b(free|approve|approval|listed|verif|publish)/i.test(text)
    ) badge = 'required';
  }

  return {
    form, fields, url_field, email_field, password_field, file_field, captcha, oauth, sso_only, login_wall, money, free, checkout, badge,
    external_form: FORM_HOST.test(hostOf(got.hostname)),
    empty: !form && text.length < 400,
    wall: isWall(html, text),
  };
}

// ── The verdict ──────────────────────────────────────────────────────────────

export type Hint = 'likely' | 'maybe' | 'unlikely';

export interface Verdict {
  directory: boolean;
  submission_url: string | null;
  fee: 'source_labeled_free' | 'paid' | 'unknown';
  fee_note: string | null;
  badge: 'required' | 'offered' | null;
  hint: Hint;
  /** Why the hint: form, sign_in_first, first_step, hidden_check, account, plans_first, drawn_by_script, external_form, captcha, sso, paid, wall. */
  why: string;
  score: number;
}

/** The lowest home-page score that reads as a directory once its submit page has been seen. */
export const DIRECTORY_SCORE = 5;

export function verdict(home: HomeSignals, submitUrl: string | null, s: SubmitSignals | null): Verdict {
  const none: Verdict = { directory: false, submission_url: null, fee: 'unknown', fee_note: null, badge: null, hint: 'unlikely', why: 'no_form', score: home.score };
  if (!submitUrl || !s) return none;
  // The submit page has to look like one (a form, a sign-in in front of it, a page a script draws), unless
  // the home page leaves little doubt: many directories put a choice of plans before the form.
  const looks = s.form || s.login_wall || s.sso_only || s.empty || s.external_form || s.wall;
  const listingForm = s.form && !s.password_field && (s.url_field || s.fields >= 4);
  const score = home.score + (listingForm ? 2 : 0);
  const directory = score >= DIRECTORY_SCORE && (looks || home.score >= DIRECTORY_SCORE + 1);

  let fee: Verdict['fee'] = 'unknown';
  let fee_note: string | null = null;
  const paidOnly = s.checkout && s.money.length > 0 && !s.free;
  if (paidOnly) {
    fee = 'paid';
    fee_note = `From $${Math.min(...s.money)}; no free option on the submit page`;
  } else if (s.free) {
    fee = 'source_labeled_free';
    const paidToo = s.money.filter((n) => n > 0).length > 0;
    fee_note = s.badge === 'required' ? 'Free with a badge or link back on your site' : paidToo ? `Free option; paid upgrades from $${Math.min(...s.money)}` : null;
  } else if (s.badge === 'required') {
    fee = 'source_labeled_free';
    fee_note = 'Free with a badge or link back on your site';
  }

  let hint: Hint = 'maybe';
  let why = 'account';
  if (s.wall) [hint, why] = ['unlikely', 'wall'];
  else if (fee === 'paid') [hint, why] = ['unlikely', 'paid'];
  else if (s.captcha && s.captcha !== 'recaptcha_v3') [hint, why] = ['unlikely', 'captcha'];
  else if (s.sso_only) [hint, why] = ['unlikely', 'sso'];
  // Measured on 660 directories the runner had tried: a form of two or more fields with no sign-in button
  // beside it was filed about half the time; with a "Continue with Google" on the page, 1 time in 19;
  // a single field (the first step of several), 2 in 18.
  else if (listingForm && s.oauth.length === 0 && s.fields >= 2 && !s.captcha) [hint, why] = ['likely', 'form'];
  else if (listingForm) [hint, why] = ['maybe', s.oauth.length ? 'sign_in_first' : s.captcha ? 'hidden_check' : 'first_step'];
  else if (s.external_form) [hint, why] = ['maybe', 'external_form'];
  else if (s.login_wall) [hint, why] = ['maybe', 'account'];
  else if (!s.form && !s.empty) [hint, why] = ['maybe', 'plans_first'];
  else if (s.form) [hint, why] = ['maybe', 'form'];
  else if (s.empty) [hint, why] = ['maybe', 'drawn_by_script'];
  return { directory, submission_url: submitUrl, fee, fee_note, badge: s.badge, hint, why, score };
}

/** A name for the catalog from what the site calls itself. */
export function siteName(home: HomeSignals, host: string): string {
  const fromHost = () => {
    const base = host.split('.').slice(0, -1).join(' ') || host;
    return base.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 60);
  };
  if (home.site_name && home.site_name.length <= 40) return home.site_name;
  const parts = home.title.split(/\s+[|\-–—:·•»]\s+/).map((p) => p.trim()).filter(Boolean);
  const bare = host.split('.')[0]!.replace(/[-_]/g, '');
  const named = parts.find((p) => p.toLowerCase().replace(/[^a-z0-9]/g, '').includes(bare) && p.length <= 40);
  if (named) return named;
  const short = parts.filter((p) => p.length <= 30).sort((a, b) => a.length - b.length)[0];
  return short && parts.length > 1 ? short : fromHost();
}

/** Catalog categories from the site's own words. A niche here keeps products of another kind away. */
export function siteCategories(home: HomeSignals, host: string): string[] {
  const t = `${home.title} ${home.description} ${host}`;
  const c: string[] = [];
  if (/\b(ai|a\.i\.|artificial intelligence|gpts?|llms?|chatbots?|agents?|mcp)\b/i.test(t) || /(^|[-.])ai[-.]|aitool|gpt/i.test(host)) c.push('ai');
  if (/\b(developers?|dev ?tools?|open[- ]source|apis?|sdk|github)\b/i.test(t)) c.push('developer-tools');
  if (/\b(design|designers?|figma|ui kits?|icons?|fonts?)\b/i.test(t)) c.push('design');
  if (/\b(startups?|indie|makers?|founders?|side ?projects?|launch)\b/i.test(t)) c.push('startup');
  if (/\b(saas|software)\b/i.test(t)) c.push('saas');
  if (/\b(business(es)?|compan(y|ies)|local|services?)\b/i.test(t)) c.push('business');
  if (/\b(tools?|apps?|products?|websites?|sites?|web director(y|ies)|resources?)\b/i.test(t)) c.push('tools');
  return [...new Set(c)].slice(0, 5);
}

/** Every http(s) address in a document that is not HTML: a README, a CSV, a JSON export. */
export function textUrls(doc: string): string[] {
  return [...new Set((doc.match(/https?:\/\/[^\s"'<>)\]|\\,]+/g) ?? []).map((u) => u.replace(/[.,;:!?*_`]+$/, '')))];
}

/** Site names written as plain text (example.com) rather than as links: for list pages that print them that way. */
export function bareHosts(doc: string): string[] {
  const text = doc.length > READ ? doc.slice(0, READ) : doc;
  const re = /(?:^|[\s,;|>("'])((?:[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?\.){1,3}(?:com|net|org|io|co|ai|app|dev|xyz|info|biz|us|uk|in|de|fr|me|so|sh|tools|directory|site|online|tech|ly|to|cc|gg|pro|club|top|store|page|space|world|one|live|ca|au|nl|es|it|se|no|pl|br|jp|tv|fm|is|eu))(?=$|[\s,;|<)"'/:])/gim;
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.size < 5000) out.add(hostOf(m[1]!));
  return [...out];
}
