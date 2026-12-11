'use strict';
'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import EmptyState from '@/components/EmptyState';
import { ArticleData } from '@/components/ArticlesSection';
import { stripHtml } from '@/lib/text';

const PAGE_SIZE = 6;

interface Props {
  initialArticles: ArticleData[];
}

export default function ArticlesListClient({ initialArticles }: Props) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const displayedArticles = initialArticles.slice(0, visibleCount);
  const hasMore = visibleCount < initialArticles.length;

  return (
    <div className="view active" style={{ paddingTop: '20px', minHeight: '60vh' }}>
      <section>
        <div className="section-header">
          <h1 className="section-title">المقالات</h1>
        </div>

        <div className="grid" id="all-articles-grid">
          {initialArticles.length === 0 && <EmptyState type="articles" />}

          {displayedArticles.map((a) => {
            const targetSlug = a.slug || a.id;
            return (
              <div key={a.id} className="card content-in">
                {a.coverImage && (
                  <div className="card-img-wrapper">
                    <img
                      src={a.coverImage}
                      alt={`غلاف مقال ${a.title} - مدونة مصطفى ياسر (جذع)`}
                      className="card-img"
                      loading="lazy"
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

        {hasMore && (
          <div style={{ textAlign: 'center', marginTop: '40px' }}>
            <button
              id="load-more-btn"
              className="btn"
              onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
              type="button"
            >
              عرض المزيد
            </button>
          </div>
        )}

        {!hasMore && initialArticles.length > PAGE_SIZE && (
          <div
            style={{
              textAlign: 'center',
              marginTop: '40px',
              padding: '16px 20px',
              color: 'var(--text-muted)',
              fontSize: '1rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            <span>📜</span>
            <span>أفكار وتدوينات جديدة قيد التجهيز والكتابة... قريباً</span>
          </div>
        )}
      </section>
    </div>
  );
}
