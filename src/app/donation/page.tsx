'use strict';
'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { db, collection, getDocs, query, where } from '@/lib/firebase';
import SkeletonCards from '@/components/SkeletonCards';

export interface DonationMethod {
  id: string;
  title: string;
  icon: string;
  url: string;
  description?: string;
  active?: boolean;
}

export default function DonationPage() {
  const [donations, setDonations] = useState<DonationMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let isMounted = true;

    async function loadDonations() {
      try {
        const q = query(collection(db, 'donations'), where('active', '==', true));
        const snap = await getDocs(q);
        if (!isMounted) return;

        const items: DonationMethod[] = [];
        snap.forEach((doc) => {
          items.push({ id: doc.id, ...(doc.data() as Omit<DonationMethod, 'id'>) });
        });
        setDonations(items);
        setLoading(false);
      } catch (err) {
        console.error('Error loading donations:', err);
        if (isMounted) {
          setError(true);
          setLoading(false);
        }
      }
    }

    loadDonations();

    return () => {
      isMounted = false;
    };
  }, []);

  return (
    <div className="view active" style={{ paddingTop: '14px', minHeight: '78vh' }}>
      <div className="dn-shell">
        {/* Hero */}
        <section className="fb-hero">
          <div className="fb-pill-badge">
            <i className="fas fa-seedling" aria-hidden="true" />
            <span>مساهمتك تصنع فرقاً</span>
          </div>

          <h1 className="fb-hero-title">ادعم نمو جذع</h1>
          <p className="fb-hero-desc">
            دعمكم هو الوقود الذي يبقي هذه المشاريع والتطبيقات مفتوحة ومتجددة باستمرار، ويساعد في تطوير أدوات برمجية نافعة للجميع.
          </p>

          <Link
            href="/feedback"
            className="btn"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              borderRadius: '999px',
              padding: '11px 22px',
              background: 'rgba(140, 90, 53, 0.1)',
              color: 'var(--primary)',
              border: '1px solid rgba(140, 90, 53, 0.2)',
              boxShadow: 'none',
            }}
          >
            <i className="fas fa-comment-alt" aria-hidden="true" />
            <span>الشكاوى والاقتراحات</span>
          </Link>
        </section>

        {/* Donations List */}
        <section>
          {loading && <SkeletonCards count={3} />}

          {error && (
            <div className="fb-card" style={{ textAlign: 'center', marginBottom: '28px' }}>
              <div className="dn-icon-wrap" style={{ margin: '0 auto 16px' }}>
                <i className="fas fa-exclamation-triangle" aria-hidden="true" />
              </div>
              <h3 style={{ color: 'var(--primary)', marginBottom: '10px' }}>
                تعذر تحميل وسائل الدعم الآن
              </h3>
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>
                تحقق من اتصالك بالإنترنت ثم حاول مجدداً.
              </p>
            </div>
          )}

          {!loading && !error && donations.length === 0 && (
            <div className="fb-card" style={{ textAlign: 'center', marginBottom: '28px' }}>
              <div className="dn-icon-wrap" style={{ margin: '0 auto 16px' }}>
                <i className="fas fa-heart" aria-hidden="true" />
              </div>
              <h3 style={{ color: 'var(--primary)', marginBottom: '10px', fontSize: '1.4rem' }}>
                بانتظار دعمكم لتنمو الجذور وتزدهر
              </h3>
              <p style={{ color: 'var(--text-muted)', maxWidth: '500px', margin: '0 auto', lineHeight: '1.8' }}>
                لم أضف وسائل دعم نشطة بعد، لكن يسعدني تواصلكم واقتراحاتكم لوسيلة تناسبكم من الأسفل.
              </p>
            </div>
          )}

          {!loading && !error && donations.length > 0 && (
            <div className="dn-grid">
              {donations.map((item, idx) => {
                const isImg = item.icon && item.icon.startsWith('data:image');
                const isFaIcon = item.icon && (item.icon.includes('fa-') || item.icon.startsWith('fa'));

                return (
                  <a
                    key={item.id}
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="dn-card"
                    style={{ animationDelay: `${idx * 60}ms` }}
                  >
                    <div className="dn-icon-wrap">
                      {isImg ? (
                        <img
                          src={item.icon}
                          alt={item.title}
                          style={{ width: '40px', height: '40px', objectFit: 'contain' }}
                        />
                      ) : (
                        <i className={isFaIcon ? item.icon : 'fas fa-heart'} aria-hidden="true" />
                      )}
                    </div>

                    <h3 className="dn-card-title">{item.title}</h3>

                    {item.description && (
                      <p className="dn-card-desc">{item.description}</p>
                    )}

                    <span className="dn-card-cta">
                      <span>دعم عبر {item.title}</span>
                      <i className="fas fa-external-link-alt" style={{ fontSize: '0.82rem' }} aria-hidden="true" />
                    </span>
                  </a>
                );
              })}
            </div>
          )}

          {/* Suggestion Bar */}
          <div className="dn-suggest-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span
                style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: '12px',
                  background: 'rgba(140, 90, 53, 0.12)',
                  color: 'var(--primary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <i className="fas fa-lightbulb" aria-hidden="true" />
              </span>
              <span style={{ color: 'var(--text-main)', fontWeight: 600 }}>
                هل تفضل وسيلة دعم أخرى غير متوفرة؟
              </span>
            </div>

            <Link
              href="/client/suggest-donation"
              className="fb-support-btn"
              style={{ padding: '10px 22px', fontSize: '0.94rem' }}
            >
              <span>اقترحها من هنا</span>
              <i className="fas fa-arrow-left" aria-hidden="true" />
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
