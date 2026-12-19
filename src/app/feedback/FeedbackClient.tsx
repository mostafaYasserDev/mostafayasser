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

interface Props {
  projects: FeedbackProjectOption[];
}

export default function FeedbackClient({ projects }: Props) {
  const [selectedSlug, setSelectedSlug] = useState<string>('');
  const [customAppName, setCustomAppName] = useState('');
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
      setSelectedSlug(match.slug);
    } else {
      setSelectedSlug('other');
      setCustomAppName(appParam);
    }
  }, [projects]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const trimmedMsg = message.trim();
    if (trimmedMsg.length < 10) {
      setErrorMsg('يرجى كتابة تفاصيل واضحة (10 أحرف على الأقل).');
      return;
    }

    const matchedProject = projects.find((p) => p.slug === selectedSlug);
    const projectName =
      selectedSlug === 'other'
        ? customAppName.trim() || 'تطبيق / مشروع آخر'
        : matchedProject?.title || 'عام (كل المشاريع)';
    const projectSlug = selectedSlug === 'other' ? '' : selectedSlug;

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
          projectSlug,
          projectName,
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
    <div className="view active" style={{ paddingTop: '20px', minHeight: '75vh' }}>
      {/* Support / Donation Banner */}
      <section
        className="glass-panel"
        style={{
          padding: '32px 24px',
          borderRadius: '24px',
          marginBottom: '28px',
          textAlign: 'center',
          border: '1px solid var(--border-color)',
          background:
            'linear-gradient(135deg, rgba(140, 90, 53, 0.1) 0%, rgba(163, 177, 138, 0.14) 100%)',
        }}
      >
        <span className="trunk-badge" style={{ marginBottom: '12px', display: 'inline-block' }}>
          تطوير مستمر
        </span>
        <h1 style={{ fontSize: '2.1rem', color: 'var(--primary)', marginBottom: '12px' }}>
          الشكاوى والاقتراحات
        </h1>
        <p
          style={{
            color: 'var(--text-muted)',
            fontSize: '1.05rem',
            maxWidth: '640px',
            margin: '0 auto 22px',
            lineHeight: '1.8',
          }}
        >
          واجهت مشكلة في أحد تطبيقاتي أو لديك فكرة تجعل التجربة أفضل؟ صوتك يصلني مباشرة هنا ويساعدني في تحسين كل مشروع أنشره.
        </p>

        <Link
          href="/donation"
          className="btn"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '10px',
            padding: '13px 28px',
            fontSize: '1.05rem',
            borderRadius: '999px',
            background: 'linear-gradient(135deg, #8C5A35 0%, #6c4222 100%)',
            color: '#fff',
            boxShadow: '0 8px 24px rgba(140, 90, 53, 0.28)',
            fontWeight: 700,
          }}
        >
          <span>💖</span>
          <span>ادعم استمرار هذه المشاريع</span>
          <i className="fas fa-arrow-left" />
        </Link>
      </section>

      {/* Feedback Form Card */}
      <section style={{ maxWidth: '680px', margin: '0 auto 50px' }}>
        <div
          className="glass-panel"
          style={{
            padding: '34px 28px',
            borderRadius: '24px',
            border: '1px solid var(--border-color)',
          }}
        >
          {!isSubmitted ? (
            <form onSubmit={handleSubmit} className="contact-form">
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

              {/* Type Selector */}
              <div style={{ marginBottom: '22px' }}>
                <label style={{ display: 'block', marginBottom: '10px', fontWeight: 'bold' }}>
                  نوع الرسالة
                </label>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  {(
                    [
                      ['complaint', '🐛 شكوى / بلاغ عن مشكلة'],
                      ['suggestion', '💡 اقتراح ميزة أو تحسين'],
                      ['other', '💬 ملاحظة عامة'],
                    ] as [FeedbackType, string][]
                  ).map(([val, label]) => {
                    const active = feedbackType === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setFeedbackType(val)}
                        style={{
                          flex: '1 1 160px',
                          padding: '11px 14px',
                          borderRadius: '12px',
                          border: active
                            ? '2px solid var(--primary)'
                            : '1px solid var(--border-color)',
                          background: active ? 'rgba(140, 90, 53, 0.12)' : 'transparent',
                          color: active ? 'var(--primary)' : 'var(--text-main)',
                          fontWeight: active ? 700 : 500,
                          fontFamily: 'inherit',
                          fontSize: '0.95rem',
                          cursor: 'pointer',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Project / App Selector */}
              <div style={{ marginBottom: '20px' }}>
                <label htmlFor="fb-project" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                  التطبيق أو المشروع المعني
                </label>
                <select
                  id="fb-project"
                  value={selectedSlug}
                  onChange={(e) => setSelectedSlug(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '12px 14px',
                    borderRadius: '12px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-color)',
                    color: 'var(--text-main)',
                    fontFamily: 'inherit',
                    fontSize: '1rem',
                  }}
                >
                  <option value="">عام (كل التطبيقات والمشاريع)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.slug}>
                      {p.title}
                    </option>
                  ))}
                  <option value="other">تطبيق أو مشروع آخر...</option>
                </select>
              </div>

              {selectedSlug === 'other' && (
                <div style={{ marginBottom: '20px' }}>
                  <label htmlFor="fb-custom-app" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                    اسم التطبيق أو المشروع
                  </label>
                  <input
                    id="fb-custom-app"
                    type="text"
                    placeholder="اكتب اسم التطبيق أو المشروع..."
                    value={customAppName}
                    onChange={(e) => setCustomAppName(e.target.value)}
                    maxLength={140}
                  />
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', marginBottom: '20px' }}>
                <div>
                  <label htmlFor="fb-name" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                    الاسم (اختياري)
                  </label>
                  <input
                    id="fb-name"
                    type="text"
                    placeholder="اسمك أو لقبك"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={100}
                  />
                </div>
                <div>
                  <label htmlFor="fb-contact" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                    وسيلة تواصل للرد (اختياري)
                  </label>
                  <input
                    id="fb-contact"
                    type="text"
                    placeholder="بريد إلكتروني أو حساب تليجرام"
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    maxLength={160}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label htmlFor="fb-message" style={{ display: 'block', marginBottom: '8px', fontWeight: 'bold' }}>
                  التفاصيل <span style={{ color: 'var(--danger)' }}>*</span>
                </label>
                <textarea
                  id="fb-message"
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
                    borderRadius: '10px',
                    marginBottom: '18px',
                    fontSize: '0.95rem',
                    fontWeight: 'bold',
                  }}
                >
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                className="btn"
                disabled={isSubmitting}
                style={{ width: '100%', padding: '14px', fontSize: '1.05rem' }}
              >
                {isSubmitting ? 'جاري الإرسال...' : 'إرسال الشكوى / الاقتراح'}
              </button>
            </form>
          ) : (
            <div style={{ textAlign: 'center', padding: '24px 10px' }}>
              <div style={{ fontSize: '3.5rem', marginBottom: '14px' }}>🌿</div>
              <h2 style={{ color: 'var(--primary)', marginBottom: '10px' }}>
                وصلت رسالتك بنجاح!
              </h2>
              <p style={{ color: 'var(--text-muted)', lineHeight: '1.8', marginBottom: '26px' }}>
                شكراً لمشاركتك! وصلتني الملاحظة وسأراجعها للعمل عليها في التحديثات القادمة.
              </p>
              <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
                <Link href="/donation" className="btn">
                  💖 ادعم استمرار المشاريع
                </Link>
                <button
                  type="button"
                  onClick={resetForm}
                  className="btn"
                  style={{ background: 'var(--text-muted)' }}
                >
                  إرسال رسالة أخرى
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
