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
export async function productListings(db: Db, productId: string): Promise<Listing[]> {
  const saved = await all<Listing>(db, 'SELECT id, directory, name, url, badge_url FROM product_listings WHERE product_id = ? ORDER BY name', productId);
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
