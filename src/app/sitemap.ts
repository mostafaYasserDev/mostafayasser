import { MetadataRoute } from 'next';
import { fetchPublishedDocs, toDate } from '@/lib/content';
import { absoluteUrl } from '@/lib/site';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();

  const staticRoutes: MetadataRoute.Sitemap = [
    { url: absoluteUrl('/'), lastModified: now, changeFrequency: 'weekly', priority: 1.0 },
    { url: absoluteUrl('/services'), lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
    { url: absoluteUrl('/projects'), lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
    { url: absoluteUrl('/articles'), lastModified: now, changeFrequency: 'daily', priority: 0.9 },
    { url: absoluteUrl('/contact'), lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: absoluteUrl('/feedback'), lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: absoluteUrl('/donation'), lastModified: now, changeFrequency: 'monthly', priority: 0.7 },
  ];

  try {
    const [articles, projects, services] = await Promise.all([
      fetchPublishedDocs('articles'),
      fetchPublishedDocs('projects'),
      fetchPublishedDocs('services'),
    ]);

    const articleRoutes: MetadataRoute.Sitemap = articles.map((data) => ({
      url: absoluteUrl(`/article/${encodeURIComponent(String(data.slug || data.id))}`),
      lastModified: new Date(toDate(data.updatedAt || data.publishDate || data.createdAt) || Date.now()),
      changeFrequency: 'weekly',
      priority: 0.85,
    }));

    const projectRoutes: MetadataRoute.Sitemap = projects.map((data) => ({
      url: absoluteUrl(`/project/${encodeURIComponent(String(data.slug || data.id))}`),
      lastModified: new Date(toDate(data.updatedAt || data.createdAt) || Date.now()),
      changeFrequency: 'weekly',
      priority: 0.85,
    }));

    const serviceRoutes: MetadataRoute.Sitemap = services.map((data) => ({
      url: absoluteUrl(`/service/${encodeURIComponent(String(data.slug || data.id))}`),
      lastModified: new Date(toDate(data.updatedAt || data.createdAt) || Date.now()),
      changeFrequency: 'monthly',
      priority: 0.8,
    }));

    return [...staticRoutes, ...articleRoutes, ...projectRoutes, ...serviceRoutes];
  } catch (err) {
    console.error('Error generating dynamic sitemap:', err);
    return staticRoutes;
  }
}
