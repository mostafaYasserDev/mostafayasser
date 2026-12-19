import React from 'react';
import type { Metadata } from 'next';
import { fetchPublishedDocs, sortByDateDesc } from '@/lib/content';
import { absoluteUrl } from '@/lib/site';
import FeedbackClient, { FeedbackProjectOption } from './FeedbackClient';

export const metadata: Metadata = {
  title: 'الشكاوى والاقتراحات | جذع - مصطفى ياسر',
  description:
    'أرسل شكواك أو اقتراحك لتطوير التطبيقات والمشاريع المنشورة، أو ساهم في دعم استمراريتها.',
  alternates: {
    canonical: absoluteUrl('/feedback'),
  },
};

export default async function FeedbackPage() {
  const rawProjects = await fetchPublishedDocs('projects');
  const sorted = sortByDateDesc(rawProjects, 'createdAt');
  const projects: FeedbackProjectOption[] = sorted.map((p) => ({
    id: p.id,
    slug: String(p.slug || p.id),
    title: String(p.title || 'مشروع'),
  }));

  return <FeedbackClient projects={projects} />;
}
