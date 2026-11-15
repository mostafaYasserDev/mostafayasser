import React from 'react';
import type { Metadata } from 'next';
import { fetchDocBySlugOrId, PublicArticle, robustDecode, getPublicImageUrl } from '@/lib/public-fetch';
import { fetchPublishedDocs } from '@/lib/content';
import { serializeJsonLd } from '@/lib/json-ld';
import { SITE_URL, absoluteUrl, SITE_GITHUB } from '@/lib/site';
import ArticleDetailClient from './ArticleDetailClient';

export async function generateStaticParams() {
  try {
    const docs = await fetchPublishedDocs('articles');
    const paramsList: { id: string }[] = [];
    docs.forEach((data) => {
      if (data.slug) paramsList.push({ id: String(data.slug) });
      paramsList.push({ id: data.id });
    });
    return paramsList;
  } catch (err) {
    console.error('Error generating static params for articles:', err);
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: { id: string };
}): Promise<Metadata> {
  const article = await fetchDocBySlugOrId<PublicArticle>('articles', params.id);

  if (!article) {
    return {
      title: 'المقال | جذع - مصطفى ياسر',
      description: 'مقالات وحكايات في تطوير الويب والبرمجة مع مصطفى ياسر.',
    };
  }

  const title = `${article.title} | جذع`;
  const description =
    article.shortDescription ||
    `اقرأ مقال "${article.title}" بقلم مصطفى ياسر على موقع جذع. مقالات وحكايات في تطوير الويب والبرمجة.`;
  const image = getPublicImageUrl(article.coverImage, 'articles', article.id);
  const canonicalUrl = absoluteUrl(`/article/${encodeURIComponent(article.slug || article.id)}`);

  return {
    title,
    description,
    authors: [{ name: article.author || 'مصطفى ياسر' }],
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: 'جذع - حكاية تنمو | مصطفى ياسر',
      locale: 'ar_AR',
      type: 'article',
      publishedTime: article.publishDate,
      authors: [article.author || 'مصطفى ياسر'],
      images: [
        {
          url: image,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
      creator: '@mostafayasser',
    },
  };
}

export default async function ArticleDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const article = await fetchDocBySlugOrId<PublicArticle>('articles', params.id);
  const articleUrl = article
    ? absoluteUrl(`/article/${encodeURIComponent(article.slug || article.id)}`)
    : absoluteUrl('/');

  const articleJsonLd = article
    ? {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'BlogPosting',
            headline: article.title,
            description: article.shortDescription || article.title,
            image: getPublicImageUrl(article.coverImage, 'articles', article.id),
            datePublished: article.publishDate || new Date().toISOString(),
            dateModified: article.publishDate || new Date().toISOString(),
            url: articleUrl,
            inLanguage: 'ar',
            mainEntityOfPage: {
              '@type': 'WebPage',
              '@id': articleUrl,
            },
            author: {
              '@type': 'Person',
              name: article.author || 'مصطفى ياسر',
              url: absoluteUrl('/'),
              sameAs: SITE_GITHUB,
            },
            publisher: {
              '@type': 'Organization',
              name: 'جذع',
              logo: {
                '@type': 'ImageObject',
                url: `${SITE_URL}/assets/logo.png`,
              },
            },
          },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              {
                '@type': 'ListItem',
                position: 1,
                name: 'الرئيسية',
                item: absoluteUrl('/'),
              },
              {
                '@type': 'ListItem',
                position: 2,
                name: 'المقالات',
                item: absoluteUrl('/articles'),
              },
              {
                '@type': 'ListItem',
                position: 3,
                name: article.title,
                item: articleUrl,
              },
            ],
          },
        ],
      }
    : null;

  return (
    <>
      {articleJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(articleJsonLd) }}
        />
      )}
      <ArticleDetailClient initialArticle={article} paramId={params.id} />
    </>
  );
}
