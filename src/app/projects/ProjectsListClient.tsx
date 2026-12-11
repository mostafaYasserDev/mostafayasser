'use strict';
'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import EmptyState from '@/components/EmptyState';
import { ProjectData } from '@/components/ProjectsSection';
import { stripHtml } from '@/lib/text';

const PAGE_SIZE = 6;

interface Props {
  initialProjects: ProjectData[];
}

export default function ProjectsListClient({ initialProjects }: Props) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const displayedProjects = initialProjects.slice(0, visibleCount);
  const hasMore = visibleCount < initialProjects.length;

  return (
    <div className="view active" style={{ paddingTop: '20px', minHeight: '60vh' }}>
      <section>
        <div className="section-header">
          <h1 className="section-title">جميع المشاريع</h1>
        </div>

        <div className="grid" id="all-projects-grid">
          {initialProjects.length === 0 && <EmptyState type="projects" />}

          {displayedProjects.map((p) => {
            const targetSlug = p.slug || p.id;
            return (
              <div key={p.id} className="card content-in">
                {p.mainImage && (
                  <div className="card-img-wrapper">
                    <img
                      src={p.mainImage}
                      alt={`صورة مشروع ${p.title} - أعمال مصطفى ياسر (جذع)`}
                      className="card-img"
                      loading="lazy"
                    />
                  </div>
                )}
                <div className="card-content">
                  <h3 className="card-title">{p.title}</h3>
                  <p className="card-desc">{stripHtml(p.shortDescription)}</p>
                  <Link href={`/project/${targetSlug}`} className="btn">
                    عرض المشروع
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

        {!hasMore && initialProjects.length > PAGE_SIZE && (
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
            <span>🌱</span>
            <span>أغصان وأفكار جديدة تثمر في الجذع قريباً...</span>
          </div>
        )}
      </section>
    </div>
  );
}
