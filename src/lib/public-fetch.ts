import { db, doc, getDoc, collection, query, where, getDocs } from '@/lib/firebase';
import { fetchPublishedDocs } from '@/lib/content';
import { SITE_URL } from '@/lib/site';

export interface PublicArticle {
  id: string;
  title: string;
  slug?: string;
  publishDate?: string;
  coverImage?: string;
  content: string;
  shortDescription?: string;
  author?: string;
}

export interface PublicProject {
  id: string;
  title: string;
  slug?: string;
  technologies?: string;
  shortDescription?: string;
  fullDescription: string;
  demoLink?: string;
  githubLink?: string;
  mainImage?: string;
  coverImage?: string;
  featured?: boolean;
}

export interface PublicService {
  id: string;
  title: string;
  slug?: string;
  description: string;
  mainImage?: string;
  coverImage?: string;
  featured?: boolean;
}



/**
 * Returns a valid, absolute public HTTP/HTTPS URL for Open Graph and social media previews.
 * Converts base64 data URIs into standard dynamic image endpoints so platforms like WhatsApp and Telegram can render them.
 */
export function getPublicImageUrl(
  image?: string,
  collectionName: 'articles' | 'projects' | 'services' = 'articles',
  docId?: string
): string {
  if (!image) return `${SITE_URL}/assets/og-banner.jpg`;
  const clean = image.trim();
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    return clean;
  }
  if (clean.startsWith('data:image') && docId) {
    return `${SITE_URL}/img/${collectionName}/${encodeURIComponent(docId)}.jpg`;
  }
  if (clean.startsWith('/')) {
    return `${SITE_URL}${clean}`;
  }
  return `${SITE_URL}/assets/og-banner.jpg`;
}

// Helper to thoroughly decode URI component safely (handles double/triple encoding)
export function robustDecode(raw: string): string {
  if (!raw) return '';
  let result = String(raw).trim();
  for (let i = 0; i < 3; i++) {
    if (result.includes('%')) {
      try {
        const next = decodeURIComponent(result);
        if (next === result) break;
        result = next;
      } catch {
        break;
      }
    } else {
      break;
    }
  }
  return result;
}

/**
 * Robustly fetch a single published document from Firestore by slug or
 * document ID. Drafts and archived documents are never returned to the
 * public site. Works in both server (build) and browser environments.
 */
export async function fetchDocBySlugOrId<T = any>(
  collectionName: 'articles' | 'projects' | 'services',
  rawId: string
): Promise<T | null> {
  if (!rawId) return null;

  const decoded = robustDecode(rawId);
  const rawClean = String(rawId).trim();
  const candidates = Array.from(new Set([decoded, rawClean].filter(Boolean)));

  const accept = (id: string, data: any) => {
    if (data?.status && data.status !== 'published') return null;
    return normalizeDocData<T>(collectionName, id, data);
  };

  try {
    // 1. Slug queries. The status filter is required once rules enforce
    //    published-only reads; the unfiltered pass keeps legacy documents
    //    readable during the status backfill.
    for (const slug of candidates) {
      for (const withStatus of [true, false]) {
        try {
          const constraints: any[] = [where('slug', '==', slug)];
          if (withStatus) constraints.push(where('status', '==', 'published'));
          const snap = await getDocs(query(collection(db, collectionName), ...constraints));
          if (!snap.empty) {
            const item = snap.docs[0];
            const normalized = accept(item.id, item.data());
            if (normalized) return normalized;
          }
        } catch {
          // Continue to the next lookup strategy.
        }
      }
    }

    // 2. Direct document ID lookup.
    for (const id of candidates) {
      try {
        const snap = await getDoc(doc(db, collectionName, id));
        if (snap.exists()) {
          const normalized = accept(snap.id, snap.data());
          if (normalized) return normalized;
        }
      } catch {
        // Permission denied for a draft, or invalid document path.
      }
    }

    // 3. Published collection scan (handles unusual encodings).
    const published = await fetchPublishedDocs(collectionName);
    const match = published.find(
      (item) =>
        candidates.includes(item.id) ||
        candidates.includes(String(item.slug || '')) ||
        candidates.includes(robustDecode(String(item.slug || '')))
    );
    return match ? accept(match.id, match) : null;
  } catch (err) {
    console.error(`[fetchDocBySlugOrId] Error fetching ${collectionName} with id "${rawId}":`, err);
    return null;
  }
}

function normalizeDocData<T>(collectionName: string, id: string, data: any): T {
  if (collectionName === 'articles') {
    const article: PublicArticle = {
      id,
      title: data.title || 'مقال بدون عنوان',
      slug: data.slug || '',
      publishDate: data.publishDate || '',
      coverImage: data.coverImage || '',
      content: data.content || data.contentHtml || data.shortDescription || data.fullDescription || '',
      shortDescription: data.shortDescription || '',
      author: data.author || 'مصطفى ياسر',
    };
    return article as unknown as T;
  }

  if (collectionName === 'projects') {
    const project: PublicProject = {
      id,
      title: data.title || 'مشروع بدون عنوان',
      slug: data.slug || '',
      technologies: data.technologies || '',
      shortDescription: data.shortDescription || '',
      fullDescription: data.fullDescription || data.content || data.contentHtml || data.shortDescription || '',
      demoLink: data.demoLink || data.demoUrl || '',
      githubLink: data.githubLink || data.codeUrl || '',
      mainImage: data.mainImage || data.coverImage || '',
      featured: Boolean(data.featured),
    };
    return project as unknown as T;
  }

  if (collectionName === 'services') {
    const service: PublicService = {
      id,
      title: data.title || 'خدمة بدون عنوان',
      slug: data.slug || '',
      description: data.description || data.fullDescription || data.content || data.shortDescription || '',
      mainImage: data.mainImage || data.coverImage || '',
      featured: Boolean(data.featured),
    };
    return service as unknown as T;
  }

  return { id, ...data } as T;
}
