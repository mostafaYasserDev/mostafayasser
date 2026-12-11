import React from 'react';
import type { Metadata } from 'next';
import { fetchDocBySlugOrId, PublicService, robustDecode, getPublicImageUrl } from '@/lib/public-fetch';
import { fetchPublishedDocs } from '@/lib/content';
import { serializeJsonLd } from '@/lib/json-ld';
import { SITE_URL, absoluteUrl } from '@/lib/site';
import { stripHtml } from '@/lib/text';
import ServiceDetailClient from './ServiceDetailClient';


export async function generateStaticParams() {
  try {
    const docs = await fetchPublishedDocs('services');
    const paramsList: { id: string }[] = [];
    docs.forEach((data) => {
      if (data.slug) paramsList.push({ id: String(data.slug) });
      paramsList.push({ id: data.id });
    });
    return paramsList;
  } catch (err) {
    console.error('Error generating static params for services:', err);
    return [];
  }
}

export async function generateMetadata({
  params,
}: {
  params: { id: string };
}): Promise<Metadata> {
  const service = await fetchDocBySlugOrId<PublicService>('services', params.id);

  if (!service) {
    return {
      title: 'الخدمة | جذع - مصطفى ياسر',
      description: 'خدمات برمجية وحلول ويب متقدمة يقدمها المطور مصطفى ياسر.',
    };
  }

  const title = `خدمة ${service.title} - مصطفى ياسر | جذع`;
  const description =
    stripHtml(service.description).slice(0, 160) ||
    `تعرف على تفاصيل ومميزات خدمة ${service.title} المقدمة من المطور مصطفى ياسر (جذع). حلول برمجية احترافية واستشارات تقنية.`;
  const image = getPublicImageUrl(service.mainImage, 'services', service.id);
  const canonicalUrl = absoluteUrl(`/service/${encodeURIComponent(service.slug || service.id)}`);

  return {
    title,
    description,
    authors: [{ name: 'مصطفى ياسر' }],
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title,
      description,
      url: canonicalUrl,
      siteName: 'جذع - حكاية تنمو | مصطفى ياسر',
      locale: 'ar_AR',
      type: 'website',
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

export default async function ServiceDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const service = await fetchDocBySlugOrId<PublicService>('services', params.id);
  const serviceUrl = service
    ? absoluteUrl(`/service/${encodeURIComponent(service.slug || service.id)}`)
    : absoluteUrl('/');

  const serviceJsonLd = service
    ? {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'Service',
            name: service.title,
            description: stripHtml(service.description).slice(0, 250),
            provider: {
              '@type': 'Person',
              name: 'مصطفى ياسر',
              url: absoluteUrl('/'),
            },
            url: serviceUrl,
            image: getPublicImageUrl(service.mainImage, 'services', service.id),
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
                name: 'الخدمات',
                item: absoluteUrl('/services'),
              },
              {
                '@type': 'ListItem',
                position: 3,
                name: service.title,
                item: serviceUrl,
              },
            ],
          },
        ],
      }
    : null;

  return (
    <>
      {serviceJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(serviceJsonLd) }}
        />
      )}
      <ServiceDetailClient initialService={service} paramId={params.id} />
    </>
  );
}
