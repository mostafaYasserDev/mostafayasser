'use strict';
'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import EmptyState from '@/components/EmptyState';
import { ServiceData } from '@/components/ServicesSection';
import { stripHtml } from '@/lib/text';

const PAGE_SIZE = 6;

interface Props {
  initialServices: ServiceData[];
}

export default function ServicesListClient({ initialServices }: Props) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const displayedServices = initialServices.slice(0, visibleCount);
  const hasMore = visibleCount < initialServices.length;

  return (
    <div className="view active" style={{ paddingTop: '20px', minHeight: '60vh' }}>
      <section>
        <div className="section-header">
          <h1 className="section-title">جميع الخدمات</h1>
        </div>

        <div className="grid" id="all-services-grid">
          {initialServices.length === 0 && <EmptyState type="services" />}

          {displayedServices.map((s) => {
            const targetSlug = s.slug || s.id;
            return (
              <div key={s.id} className="card content-in">
                {s.mainImage && (
                  <div className="card-img-wrapper">
                    <img
                      src={s.mainImage}
                      alt={`صورة خدمة ${s.title} - خدمات مصطفى ياسر (جذع)`}
                      className="card-img"
                      loading="lazy"
                    />
                  </div>
                )}
                <div className="card-content">
                  <h3 className="card-title">{s.title}</h3>
                  <p className="card-desc">{stripHtml(s.description)}</p>
                  <Link href={`/service/${targetSlug}`} className="btn">
                    تفاصيل الخدمة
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

        {!hasMore && initialServices.length > PAGE_SIZE && (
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
            <span>🌿</span>
            <span>خدمات وحلول تقنية تتطور وتنمو باستمرار</span>
          </div>
        )}
      </section>
    </div>
  );
}
