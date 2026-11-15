/**
 * Single source of truth for canonical URLs and site identity.
 * `NEXT_PUBLIC_SITE_URL` can override the domain at build time (staging,
 * previews) without touching every metadata file.
 */
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || 'https://mostafayasser.online'
).replace(/\/+$/, '');

export const SITE_NAME = 'جذع | مصطفى ياسر';
export const SITE_AUTHOR = 'مصطفى ياسر';
export const SITE_AUTHOR_EN = 'Mostafa Yasser';
export const SITE_LOCALE = 'ar_AR';
export const SITE_TWITTER = '@mostafayasser';
export const SITE_GITHUB = 'https://github.com/mostafaYasserDev';
export const SITE_LINKEDIN = 'https://linkedin.com/in/mostafa-yasser';
export const SITE_TELEGRAM = 'https://t.me/mostafayasserdev';

/**
 * Builds an absolute canonical URL. Next.js uses `trailingSlash: true`, so
 * page URLs always end with `/` to avoid canonical/redirect mismatches.
 */
export function absoluteUrl(path = '/'): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  const withSlash = clean.endsWith('/') ? clean : `${clean}/`;
  return `${SITE_URL}${withSlash}`;
}

/** Absolute URL for files (images, PDFs) where a trailing slash is wrong. */
export function assetUrl(path: string): string {
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}
