/**
 * Where a product is already listed: the page each directory gave it, and that directory's badge for
 * it. Sites print these in their own footer, so every site links to its own listing under its own id
 * (/product/c0mpute on c0mpute.com) and a site with no listing shows none.
 *
 * GET /badges/<host>.json is public and is read by @profullstack/footer while it renders. It answers
 * only for the workspaces named in SUBMITFLEET_BADGE_WORKSPACES: anyone can add a product with any
 * address here, and must not be able to put a link in the footer of a site that is not theirs.
 */
import { all, one, run, type Db } from './db.js';
import { fetchPublic } from './extract.js';
import { newId, nowIso, SubmitFleetError } from './util.js';

export interface Listing {
  id: string;
  directory: string;
  name: string;
  url: string;
  badge_url: string | null;
  /** The data attributes of the directory's embed code. Set (even if empty) means: print the link exactly as it is. */
  attrs?: Record<string, string>;
}
/** Undefined is the guarded fetch, which refuses private addresses. */
type Fetch = typeof fetch | undefined;

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');
function https(raw: string, what: string): URL {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' && !u.username && !u.password) return u;
  } catch { /* refused below */ }
  throw new SubmitFleetError('invalid_request', `${what} must be an https address`);
}

/** Many directories serve /badge/<id>.svg next to /product/<id>. Used only when it really is an image. */
async function findBadge(url: URL, f: Fetch): Promise<string | null> {
  const id = /^\/product\/([\w.-]+)\/?$/.exec(url.pathname)?.[1];
  if (!id) return null;
  const guess = `${url.origin}/badge/${id}.svg`;
  try {
    return /^image\//.test((await fetchPublic(guess, f, 'image/*')).type) ? guess : null;
  } catch {
    return null;
  }
}

export async function addListing(db: Db, workspaceId: string, productId: string, i: { url: string; name?: string; badge_url?: string }, f: Fetch): Promise<Listing> {
  const url = https(i.url, 'the listing');
  const directory = bare(url.hostname);
  const badge = i.badge_url ? https(i.badge_url, 'the badge').href : await findBadge(url, f);
  const known = await one<{ name: string }>(db, 'SELECT name FROM destinations WHERE canonical_domain = ? LIMIT 1', directory);
  const name = (i.name?.trim() || known?.name || directory).slice(0, 80);
  // One listing per directory: adding it again corrects it.
  await run(db, `INSERT INTO product_listings (id, workspace_id, product_id, directory, name, url, badge_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (product_id, directory) DO UPDATE SET name = excluded.name, url = excluded.url, badge_url = excluded.badge_url`,
    newId('lst'), workspaceId, productId, directory, name, url.href, badge, nowIso());
  return (await one<Listing>(db, 'SELECT id, directory, name, url, badge_url FROM product_listings WHERE product_id = ? AND directory = ?', productId, directory))!;
}

export async function removeListing(db: Db, workspaceId: string, productId: string, id: string): Promise<void> {
  if (!(await run(db, 'DELETE FROM product_listings WHERE id = ? AND product_id = ? AND workspace_id = ?', id, productId, workspaceId))) throw new SubmitFleetError('not_found', 'listing');
}

/** The saved ones, then submissions confirmed live that are not saved by hand. */
/** Same registrable site, near enough: launchpanda.dev and www.launchpanda.dev and cdn.launchpanda.dev. */
const sameSite = (host: string, domain: string) => bare(host) === domain || bare(host).endsWith(`.${domain}`);

/**
 * Reads the badge code a directory hands out: one link around one image. It comes from a stranger's page
 * and ends up on our home pages, so nothing of it is kept but a link and an image on that directory's own
 * domain and plain data-* attributes.
 */
export function parseBadge(html: string, domain: string): { url: string; badge_url: string; attrs: Record<string, string> } {
  const refuse = (why: string): never => { throw new SubmitFleetError('invalid_request', `badge code: ${why}`); };
  const d = bare(domain);
  const a = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(html) ?? refuse('no link in it');
  const img = /<img\b([^>]*)>/i.exec(a[2]!) ?? refuse('no image inside the link');
  const attr = (tag: string, name: string) => {
    const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
    return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/&amp;/g, '&').trim();
  };
  const url = https(attr(a[1]!, 'href'), 'the badge link');
  const src = https(new URL(attr(img[1]!, 'src') || 'x:', url).href, 'the badge image');
  if (!sameSite(url.hostname, d)) refuse(`it links to ${url.hostname}, not ${d}`);
  if (!sameSite(src.hostname, d)) refuse(`its image is on ${src.hostname}, not ${d}`);
  const attrs: Record<string, string> = {};
  for (const m of a[1]!.matchAll(/\s(data-[a-z0-9-]{1,40})(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/gi)) {
    const v = m[2] ?? m[3] ?? '';
    if (/^[\w .:/-]{0,100}$/.test(v) && Object.keys(attrs).length < 5 && !/^data-pfs/i.test(m[1]!)) attrs[m[1]!.toLowerCase()] = v;
  }
  return { url: url.href, badge_url: src.href, attrs };
}

export async function addBadge(db: Db, workspaceId: string, productId: string, destinationSlug: string, html: string): Promise<Listing> {
  const d = await one<{ name: string; canonical_domain: string; submission_url: string | null }>(db, 'SELECT name, canonical_domain, submission_url FROM destinations WHERE slug = ?', destinationSlug);
  if (!d) throw new SubmitFleetError('not_found', 'destination');
  const b = parseBadge(html.slice(0, 5000), d.canonical_domain);
  const directory = bare(d.canonical_domain);
  await run(db, `INSERT INTO product_listings (id, workspace_id, product_id, directory, name, url, badge_url, attrs_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (product_id, directory) DO UPDATE SET url = excluded.url, badge_url = excluded.badge_url, attrs_json = excluded.attrs_json`,
    newId('lst'), workspaceId, productId, directory, d.name, b.url, b.badge_url, JSON.stringify(b.attrs), nowIso());
  return (await productListings(db, productId)).find((l) => l.directory === directory)!;
}

export async function productListings(db: Db, productId: string): Promise<Listing[]> {
  const saved = (await all<Listing & { attrs_json: string | null }>(db, 'SELECT id, directory, name, url, badge_url, attrs_json FROM product_listings WHERE product_id = ? ORDER BY name', productId)).map(({ attrs_json, ...l }) => ({ ...l, ...(attrs_json ? { attrs: JSON.parse(attrs_json) as Record<string, string> } : {}) }) as Listing);
  const seen = new Set(saved.map((l) => l.directory));
  const live = await all<{ id: string; name: string; url: string }>(db, "SELECT i.id, d.name, i.listing_url AS url FROM intents i JOIN destinations d ON d.id = i.destination_id WHERE i.product_id = ? AND i.state = 'published_verified' AND i.listing_url LIKE 'https://%' ORDER BY d.name", productId);
  for (const l of live) {
    const directory = bare(new URL(l.url).hostname);
    if (seen.has(directory)) continue;
    seen.add(directory);
    saved.push({ ...l, directory, badge_url: null });
  }
  return saved;
}

export async function siteBadges(db: Db, host: string, workspaces: string[]): Promise<Array<Omit<Listing, 'id'>>> {
  const h = bare(host);
  if (!workspaces.length || !/^[a-z0-9.-]{3,253}$/.test(h)) return [];
  const rows = await all<{ id: string; url: string }>(db, `SELECT id, url FROM products WHERE workspace_id IN (${workspaces.map(() => '?').join(', ')}) AND url LIKE ? ORDER BY created_at`, ...workspaces, `%${h}%`);
  const mine = rows.filter((p) => bare(new URL(p.url).hostname) === h);
  const out = new Map<string, Omit<Listing, 'id'>>();
  for (const p of mine) for (const { id: _id, ...l } of await productListings(db, p.id)) if (!out.has(l.directory)) out.set(l.directory, l);
  return [...out.values()];
}
