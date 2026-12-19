'use strict';
'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import TurnstileWidget, { TURNSTILE_SITE_KEY } from '@/components/TurnstileWidget';

export interface FeedbackProjectOption {
  id: string;
  slug: string;
  title: string;
}

type FeedbackType = 'complaint' | 'suggestion' | 'other';

const FEEDBACK_TYPES: { id: FeedbackType; label: string; icon: string }[] = [
  { id: 'complaint', label: 'شكوى / مشكلة', icon: 'fas fa-bug' },
  { id: 'suggestion', label: 'اقتراح ميزة', icon: 'fas fa-lightbulb' },
  { id: 'other', label: 'ملاحظة عامة', icon: 'fas fa-comment-dots' },
];

interface Props {
  projects: FeedbackProjectOption[];
}

export default function FeedbackClient({ projects }: Props) {
  const [appName, setAppName] = useState('');
  const [appSlug, setAppSlug] = useState('');
  const [feedbackType, setFeedbackType] = useState<FeedbackType>('suggestion');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [message, setMessage] = useState('');
  const [hp, setHp] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const appParam = new URLSearchParams(window.location.search).get('app')?.trim();
    if (!appParam) return;
    const match = projects.find((p) => p.slug === appParam || p.id === appParam);
    if (match) {
      setAppName(match.title);
      setAppSlug(match.slug);
    } else {
      setAppName(appParam);
    }
  }, [projects]);

  const activeTypeIndex = Math.max(
    0,
    FEEDBACK_TYPES.findIndex((t) => t.id === feedbackType)
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const trimmedMsg = message.trim();
    if (trimmedMsg.length < 10) {
      setErrorMsg('يرجى كتابة تفاصيل واضحة (10 أحرف على الأقل).');
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setErrorMsg('يرجى إكمال التحقق الأمني أولاً.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/forms/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: feedbackType,
          projectSlug: appSlug,
          projectName: appName.trim() || 'عام (كل المشاريع)',
          name: name.trim() || 'مستخدم',
          contact: contact.trim(),
          message: trimmedMsg,
          website: hp,
          turnstileToken,
        }),
      });

      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        setTurnstileToken('');
        setTurnstileReset((v) => v + 1);
        setErrorMsg(result.error || 'تعذر إرسال الرسالة. حاول لاحقاً.');
        return;
      }

      setIsSubmitted(true);
    } catch (err) {
      console.error('Feedback submit error:', err);
      setTurnstileToken('');
      setTurnstileReset((v) => v + 1);
      setErrorMsg('تعذر إرسال الرسالة. حاول لاحقاً.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const resetForm = () => {
    setIsSubmitted(false);
    setMessage('');
    setErrorMsg('');
    setTurnstileToken('');
    setTurnstileReset((v) => v + 1);
  };

  return (
    <div className="view active" style={{ paddingTop: '14px', minHeight: '78vh' }}>
      <div className="fb-shell">
        {/* Hero + Support CTA */}
        <section className="fb-hero">
          <div className="fb-pill-badge">
            <span className="fb-pill-dot" aria-hidden="true" />
            <span>تصلني مباشرة على تليجرام</span>
          </div>

          <h1 className="fb-hero-title">الشكاوى والاقتراحات</h1>
          <p className="fb-hero-desc">
            واجهت مشكلة في أحد تطبيقاتي أو لديك فكرة تجعل التجربة أجمل؟ اكتبها هنا وسأعمل عليها في التحديثات القادمة.
          </p>

          <Link href="/donation" className="fb-support-btn">
            <i className="fas fa-heart" aria-hidden="true" />
            <span>ادعم استمرار هذه المشاريع</span>
            <i className="fas fa-arrow-left" aria-hidden="true" />
          </Link>
        </section>

        {/* Glass Form Card */}
        <section className="fb-card">
          {!isSubmitted ? (
            <form onSubmit={handleSubmit}>
              <div
                style={{ display: 'none', opacity: 0, position: 'absolute', left: '-9999px' }}
                aria-hidden="true"
              >
                <input
                  type="text"
                  name="company_website_url"
                  value={hp}
                  onChange={(e) => setHp(e.target.value)}
                  tabIndex={-1}
                  autoComplete="off"
                />
              </div>

              {/* Sliding iOS Segmented Control */}
              <div className="fb-field-group">
                <label className="fb-label">نوع الرسالة</label>
                <div className="fb-segmented" role="tablist" aria-label="نوع الرسالة">
                  <div
                    className="fb-segmented-thumb"
                    style={{ transform: `translateX(-${activeTypeIndex * 100}%)` }}
                    aria-hidden="true"
                  />
                  {FEEDBACK_TYPES.map((item) => {
                    const active = feedbackType === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`fb-segmented-btn ${active ? 'active' : ''}`}
                        onClick={() => setFeedbackType(item.id)}
                        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px' }}
                      >
                        <i className={item.icon} aria-hidden="true" style={{ fontSize: '0.88rem' }} />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Free-text App / Project Field */}
              <div className="fb-field-group">
                <label htmlFor="fb-project" className="fb-label">
                  التطبيق أو المشروع المعني
                </label>
                <input
                  id="fb-project"
                  type="text"
                  className="fb-input"
                  placeholder="مثال: تطبيق الرباط، منصة وتين، أو أي مشروع آخر..."
                  value={appName}
                  onChange={(e) => {
                    setAppName(e.target.value);
                    setAppSlug('');
                  }}
                  maxLength={140}
                />
              </div>

              <div className="fb-grid-2 fb-field-group">
                <div>
                  <label htmlFor="fb-name" className="fb-label">
                    الاسم (اختياري)
                  </label>
                  <input
                    id="fb-name"
                    type="text"
                    className="fb-input"
                    placeholder="اسمك أو لقبك"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={100}
                  />
                </div>
                <div>
                  <label htmlFor="fb-contact" className="fb-label">
                    وسيلة تواصل للرد (اختياري)
                  </label>
                  <input
                    id="fb-contact"
                    type="text"
                    className="fb-input"
                    placeholder="بريد إلكتروني أو حساب تليجرام"
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    maxLength={160}
                  />
                </div>
              </div>

              <div className="fb-field-group">
                <label htmlFor="fb-message" className="fb-label">
                  التفاصيل <span style={{ color: 'var(--danger)' }}>*</span>
                </label>
                <textarea
                  id="fb-message"
                  className="fb-textarea"
                  rows={5}
                  required
                  placeholder={
                    feedbackType === 'complaint'
                      ? 'اشرح المشكلة التي واجهتك والخطوات التي أدت إليها...'
                      : 'شاركني فكرتك أو الاقتراح الذي تود رؤيته في التحديث القادم...'
                  }
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={4000}
                  style={{ resize: 'vertical' }}
                />
              </div>

              <TurnstileWidget
                onVerify={setTurnstileToken}
                resetKey={turnstileReset}
              />

              {errorMsg && (
                <div
                  style={{
                    background: 'rgba(220, 53, 69, 0.1)',
                    color: 'var(--danger)',
                    padding: '12px 16px',
                    borderRadius: '14px',
                    marginBottom: '18px',
                    fontSize: '0.95rem',
                    fontWeight: 'bold',
                  }}
                >
                  {errorMsg}
                </div>
              )}

              <button type="submit" className="fb-submit-btn" disabled={isSubmitting}>
                {isSubmitting ? 'جاري الإرسال...' : 'إرسال الآن'}
              </button>
            </form>
          ) : (
            <div style={{ textAlign: 'center', padding: '24px 10px' }}>
              <div className="fb-success-icon" style={{ color: 'var(--primary)' }}>
                <i className="fas fa-check-circle" aria-hidden="true" />
              </div>
              <h2 style={{ color: 'var(--primary)', margin: '12px 0 10px', fontWeight: 800 }}>
                وصلت رسالتك بنجاح!
              </h2>
              <p style={{ color: 'var(--text-muted)', lineHeight: '1.8', marginBottom: '26px' }}>
                شكراً لمشاركتك! وصلتني الملاحظة مباشرة وسأراجعها للعمل عليها في التحديثات القادمة.
              </p>
              <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
                <Link href="/donation" className="fb-support-btn">
                  <i className="fas fa-heart" aria-hidden="true" />
                  <span>ادعم استمرار المشاريع</span>
                </Link>
                <button
                  type="button"
                  onClick={resetForm}
                  className="btn"
                  style={{ background: 'var(--text-muted)', borderRadius: '999px', padding: '13px 24px' }}
                >
                  إرسال رسالة أخرى
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
