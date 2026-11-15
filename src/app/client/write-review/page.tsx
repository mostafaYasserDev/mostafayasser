'use strict';
'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import TurnstileWidget, { TURNSTILE_SITE_KEY } from '@/components/TurnstileWidget';

export default function WriteReviewPage() {
  const [clientName, setClientName] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [reviewText, setReviewText] = useState('');
  const [hp, setHp] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    // Honeypot check for bots
    if (hp) {
      setIsSubmitted(true);
      return;
    }

    const trimmedName = clientName.trim();
    const trimmedReview = reviewText.trim();

    if (!trimmedName || !trimmedReview) {
      setErrorMsg('يرجى ملء جميع الحقول المطلوبة.');
      return;
    }

    if (trimmedName.length < 2 || trimmedReview.length < 10) {
      setErrorMsg('الاسم يجب أن لا يقل عن حرفين، والرأي لا يقل عن 10 أحرف.');
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setErrorMsg('يرجى إكمال التحقق الأمني أولاً.');
      return;
    }

    setIsSubmitting(true);

    try {
      const res = await fetch('/api/forms/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientName: trimmedName,
          serviceName: serviceName.trim(),
          reviewText: trimmedReview,
          website: hp,
          turnstileToken,
        }),
      });

      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTurnstileToken('');
        setTurnstileReset((value) => value + 1);
        setErrorMsg(result.error || 'حدث خطأ أثناء إرسال الرأي. يرجى المحاولة لاحقاً.');
        return;
      }

      setIsSubmitted(true);
    } catch (err) {
      console.error('Error submitting review:', err);
      setTurnstileToken('');
      setTurnstileReset((value) => value + 1);
      setErrorMsg('حدث خطأ أثناء إرسال الرأي. يرجى المحاولة لاحقاً.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: '80vh',
        padding: '40px 20px',
      }}
    >
      <div
        className="glass-panel"
        style={{
          background: 'var(--card-bg)',
          padding: '40px',
          borderRadius: '24px',
          boxShadow: '0 15px 40px rgba(0,0,0,0.08)',
          width: '100%',
          maxWidth: '580px',
          border: '1px solid var(--border-color)',
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: '20px' }}>
          <span style={{ fontSize: '1.8rem', fontWeight: 'bold', color: 'var(--primary)' }}>
            جذع <span style={{ color: 'var(--accent-dark)' }}>.</span>
          </span>
        </div>

        {!isSubmitted ? (
          <div>
            <h2
              className="section-title"
              style={{ fontSize: '1.8rem', textAlign: 'center', display: 'block', marginBottom: '12px' }}
            >
              شاركنا رأيك
            </h2>
            <p style={{ textAlign: 'center', color: 'var(--text-muted)', marginBottom: '30px', lineHeight: '1.8' }}>
              يسعدني سماع تجربتك. شاركني رأيك بحرية — سيُراجع قبل النشر في الموقع.
            </p>

            <form onSubmit={handleSubmit}>
              {/* Anti-spam invisible honeypot */}
              <div style={{ display: 'none', opacity: 0, position: 'absolute', left: '-9999px' }} aria-hidden="true">
                <input
                  type="text"
                  name="company_website_url"
                  value={hp}
                  onChange={(e) => setHp(e.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                />
              </div>

              <div className="form-group" style={{ marginBottom: '18px' }}>
                <label htmlFor="client-name" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                  اسمك أو اسم شركتك
                </label>
                <input
                  type="text"
                  id="client-name"
                  placeholder="مثال: أحمد محمد / شركة النور"
                  required
                  maxLength={100}
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--card-bg)',
                    color: 'var(--text-main)',
                  }}
                />
              </div>

              <div className="form-group" style={{ marginBottom: '18px' }}>
                <label htmlFor="service-name" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                  الخدمة التي قدمتها لك (اختياري)
                </label>
                <input
                  type="text"
                  id="service-name"
                  placeholder="مثال: تصميم موقع، تطوير تطبيق..."
                  maxLength={120}
                  value={serviceName}
                  onChange={(e) => setServiceName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--card-bg)',
                    color: 'var(--text-main)',
                  }}
                />
              </div>

              <div className="form-group" style={{ marginBottom: '22px' }}>
                <label htmlFor="review-text" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                  رأيك وتجربتك
                </label>
                <textarea
                  id="review-text"
                  rows={5}
                  placeholder="اكتب رأيك هنا..."
                  required
                  maxLength={2000}
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--card-bg)',
                    color: 'var(--text-main)',
                    resize: 'vertical',
                  }}
                />
              </div>

              <TurnstileWidget
                onVerify={setTurnstileToken}
                resetKey={turnstileReset}
                className="form-group"
              />

              <button
                type="submit"
                className="btn"
                disabled={isSubmitting}
                style={{ width: '100%', padding: '14px', fontSize: '1.05rem' }}
              >
                {isSubmitting ? 'جاري الإرسال...' : 'إرسال الرأي'}
              </button>

              {errorMsg && (
                <div
                  style={{
                    marginTop: '15px',
                    color: 'var(--danger)',
                    textAlign: 'center',
                    fontWeight: 'bold',
                  }}
                >
                  {errorMsg}
                </div>
              )}
            </form>
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '20px 0' }}>
            <div style={{ fontSize: '4rem', marginBottom: '15px' }}>🌿</div>
            <h2 className="section-title" style={{ display: 'block', textAlign: 'center', marginBottom: '10px' }}>
              شكراً لمشاركتك!
            </h2>
            <p style={{ color: 'var(--text-muted)', lineHeight: '1.9', marginBottom: '25px' }}>
              يسعدني جداً أنك شاركت تجربتك معي. سأراجع رأيك وأعرضه في الموقع قريباً بإذن الله.
            </p>
            <Link href="/" className="btn">
              العودة للرئيسية
            </Link>
          </div>
        )}

        {!isSubmitted && (
          <div style={{ textAlign: 'center', marginTop: '25px' }}>
            <Link
              href="/"
              style={{ color: 'var(--primary)', textDecoration: 'none', fontWeight: 'bold' }}
            >
              ← العودة للرئيسية
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
