'use strict';
'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { fetchPublishedDocs, sortByDateDesc } from '@/lib/content';
import { getCachedData, setCachedData } from '@/lib/public-cache';
import SkeletonCards from './SkeletonCards';
import EmptyState from './EmptyState';
import { stripHtml } from '@/lib/text';

export interface ArticleData {
  id: string;
  title: string;
  slug?: string;
  shortDescription?: string;
  coverImage?: string;
  thumbnail?: string;
  publishDate?: string;
  featured?: boolean;
}

interface Props {
  initialArticles?: ArticleData[];
}

export default function ArticlesSection({ initialArticles }: Props = {}) {
  const sectionRef = useRef<HTMLElement>(null);
  const [articles, setArticles] = useState<ArticleData[]>(initialArticles || []);
  const [loading, setLoading] = useState(!initialArticles);
  const [error, setError] = useState(false);
  const hasLoadedRef = useRef(Boolean(initialArticles));

  useEffect(() => {
    // The build already rendered the latest articles into the static HTML;
    // only fetch in the browser when no server data was provided.
    if (initialArticles) return;

    // 1. Try cache
    const cached = getCachedData<ArticleData[]>('latest_articles');
    if (cached) {
      setArticles(cached);
      setLoading(false);
      hasLoadedRef.current = true;
    }

    const loadArticles = async () => {
      if (hasLoadedRef.current) return;
      hasLoadedRef.current = true;

      try {
        setLoading(true);
        setError(false);
        const items = await fetchPublishedDocs<ArticleData>('articles');

        // Ensure descending order and keep the latest three.
        const latestThree = sortByDateDesc(items, 'publishDate').slice(0, 3);
        setArticles(latestThree);
        setCachedData('latest_articles', latestThree);
      } catch (err) {
        console.error('Error fetching latest articles:', err);
        setError(true);
      } finally {
        setLoading(false);
      }
    };

    if (hasLoadedRef.current) return;

    if (typeof window !== 'undefined' && 'IntersectionObserver' in window && sectionRef.current) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer.disconnect();
            loadArticles();
          }
        },
        { rootMargin: '300px' }
      );

      observer.observe(sectionRef.current);
      return () => observer.disconnect();
    } else {
      loadArticles();
    }
  }, []);

  return (
    <section ref={sectionRef} id="articles" data-aos="fade-up">
      <div className="section-header">
        <h2 className="section-title">أحدث المقالات</h2>
        <Link href="/articles" className="view-all-link" aria-label="عرض كل المقالات">
          عرض الكل <i className="fas fa-arrow-left" />
        </Link>
      </div>

      <div className="grid" id="articles-grid">
        {loading && <SkeletonCards count={3} />}

        {error && (
          <div className="error-state" style={{ gridColumn: '1 / -1' }}>
            <p>تعذر تحميل المقالات. يرجى المحاولة لاحقاً.</p>
          </div>
        )}

        {!loading && !error && articles.length === 0 && (
          <EmptyState type="articles" />
        )}

        {!loading &&
          !error &&
          articles.map((a) => {
            const targetSlug = a.slug || a.id;
            return (
              <div key={a.id} className="card content-in">
                {(a.thumbnail || a.coverImage) && (
                  <div className="card-img-wrapper">
                    <img
                      src={a.thumbnail || a.coverImage}
                      alt={`غلاف مقال ${a.title} - مدونة مصطفى ياسر (جذع)`}
                      className="card-img"
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                )}
                <div className="card-content">
                  <h3 className="card-title">{a.title}</h3>
                  <p className="card-desc">{stripHtml(a.shortDescription)}</p>
                  <Link href={`/article/${targetSlug}`} className="btn">
                    اقرأ المزيد
                  </Link>
                </div>
              </div>
            );
          })}
      </div>
    </section>
  );
}
