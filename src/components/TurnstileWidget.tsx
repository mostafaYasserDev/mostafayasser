'use strict';
'use client';

import React, { useEffect, useRef } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
          theme?: 'light' | 'dark' | 'auto';
          language?: string;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';

const SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${SCRIPT_SRC}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Turnstile failed to load')));
      return;
    }

    const script = document.createElement('script');
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Turnstile failed to load'));
    document.head.appendChild(script);
  });

  return scriptPromise;
}

interface Props {
  onVerify: (token: string) => void;
  /** Increment this value to reset the widget after a failed submission. */
  resetKey?: number;
  className?: string;
}

/**
 * Cloudflare Turnstile widget (free, privacy-friendly CAPTCHA).
 *
 * When NEXT_PUBLIC_TURNSTILE_SITE_KEY is not configured the widget renders a
 * clear notice instead of silently letting the form post without a token: the
 * Worker would reject an empty token anyway.
 */
export default function TurnstileWidget({ onVerify, resetKey = 0, className }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onVerifyRef = useRef(onVerify);
  onVerifyRef.current = onVerify;

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !containerRef.current) return;
    let cancelled = false;

    loadScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        if (widgetIdRef.current) return;
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          theme: 'auto',
          language: 'ar',
          callback: (token: string) => onVerifyRef.current(token),
          'expired-callback': () => onVerifyRef.current(''),
          'error-callback': () => onVerifyRef.current(''),
        });
      })
      .catch((err) => {
        console.error(err);
        onVerifyRef.current('');
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Widget already gone.
        }
        widgetIdRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!resetKey || !widgetIdRef.current || !window.turnstile) return;
    try {
      window.turnstile.reset(widgetIdRef.current);
      onVerifyRef.current('');
    } catch {
      // Ignore reset failures.
    }
  }, [resetKey]);

  if (!TURNSTILE_SITE_KEY) {
    return (
      <div
        className={className}
        style={{
          padding: '10px 12px',
          borderRadius: '8px',
          background: 'rgba(140, 90, 53, 0.08)',
          border: '1px solid rgba(140, 90, 53, 0.25)',
          color: 'var(--text-secondary, #6D4C41)',
          fontSize: '0.9rem',
          lineHeight: 1.7,
        }}
      >
        النماذج الإلكترونية قيد التجهيز. يمكنك التواصل مباشرة عبر البريد الإلكتروني أو
        الهاتف في صفحة التواصل.
      </div>
    );
  }

  return <div ref={containerRef} className={className} />;
}
