import React from 'react';
import { fetchPublishedDocs, sortByDateDesc } from '@/lib/content';
import type { ArticleData } from '@/components/ArticlesSection';
import ArticlesListClient from './ArticlesListClient';

export default async function AllArticlesPage() {
  const raw = await fetchPublishedDocs('articles');
  const articles = sortByDateDesc(raw as unknown as ArticleData[], 'publishDate');

  return <ArticlesListClient initialArticles={articles} />;
}
