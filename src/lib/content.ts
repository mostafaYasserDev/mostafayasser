import { db, collection, getDocs, query, where } from '@/lib/firebase';

export type ContentCollection = 'articles' | 'projects' | 'services';

export interface ContentRecord {
  id: string;
  status?: string;
  // The shape differs per collection; callers cast to their domain type.
  [key: string]: any;
}

/**
 * Returns every published document in a content collection.
 *
 * Firestore security rules are not filters: once `articles` requires
 * `status == 'published'`, every list query must include the same filter.
 * The fallback below keeps the site working while legacy documents (created
 * before the `status` migration) are being backfilled. It never returns a
 * draft: documents with an explicit non-published status are filtered out.
 */
export async function fetchPublishedDocs<T extends ContentRecord = ContentRecord>(
  collectionName: ContentCollection
): Promise<T[]> {
  try {
    const published = await getDocs(
      query(collection(db, collectionName), where('status', '==', 'published'))
    );
    if (!published.empty) {
      return published.docs.map((item) => ({ id: item.id, ...item.data() })) as T[];
    }
  } catch (err) {
    // Rules may still be the pre-migration version, or the query may be
    // denied while no published documents exist. Fall through to the
    // legacy-safe read below.
    console.warn(`[content] published query failed for ${collectionName}:`, err);
  }

  try {
    const legacy = await getDocs(collection(db, collectionName));
    return legacy.docs
      .map((item) => ({ id: item.id, ...item.data() }) as T)
      .filter((item) => !item.status || item.status === 'published');
  } catch (err) {
    console.error(`[content] unable to load ${collectionName}:`, err);
    return [];
  }
}

/** Reads a single public document, hiding drafts/archived records. */
export async function fetchPublishedDoc<T extends ContentRecord = ContentRecord>(
  collectionName: ContentCollection,
  id: string
): Promise<T | null> {
  const docs = await fetchPublishedDocs<T>(collectionName);
  return (
    docs.find((item) => item.id === id || item.slug === id || item.slug === decodeURIComponent(id)) ||
    null
  );
}

/**
 * Returns approved client reviews for server rendering.
 * Only `visible == true` documents are readable by the public rules, so the
 * query is both authorized and index-free.
 */
export async function fetchVisibleReviews<T extends ContentRecord = ContentRecord>(
  max = 6
): Promise<T[]> {
  try {
    const snap = await getDocs(query(collection(db, 'reviews'), where('visible', '==', true)));
    const items = snap.docs.map((item) => ({ id: item.id, ...item.data() }) as T);
    return [...items]
      .sort((a, b) => toDate(b.createdAt || b.date) - toDate(a.createdAt || a.date))
      .slice(0, max);
  } catch (err) {
    console.error('[content] unable to load reviews:', err);
    return [];
  }
}

export function sortByDateDesc<T extends ContentRecord>(items: T[], field = 'publishDate'): T[] {  return [...items].sort((a, b) => toDate(b[field] || b.updatedAt || b.createdAt) - toDate(a[field] || a.updatedAt || a.createdAt));
}

export function toDate(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = new Date(value).getTime();
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  const maybe = value as { toMillis?: () => number; seconds?: number };
  if (typeof maybe.toMillis === 'function') return maybe.toMillis();
  if (typeof maybe.seconds === 'number') return maybe.seconds * 1000;
  return 0;
}
