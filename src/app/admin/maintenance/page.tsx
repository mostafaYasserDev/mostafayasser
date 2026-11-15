'use strict';
'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  db,
  collection,
  getDocs,
  doc,
  updateDoc,
  serverTimestamp,
} from '@/lib/firebase';
import { useAdminAuth } from '@/components/admin/AdminAuthProvider';
import AdminSidebar from '@/components/admin/AdminSidebar';
import { sanitizeSlug } from '@/lib/admin-utils';

type ContentCollection = 'articles' | 'projects' | 'services';

interface PendingDoc {
  collection: ContentCollection;
  id: string;
  title: string;
  missingStatus: boolean;
  missingSlug: boolean;
  invalidSlug: boolean;
  proposedSlug: string;
}

const COLLECTION_LABELS: Record<ContentCollection, string> = {
  articles: 'المقالات',
  projects: 'المشاريع',
  services: 'الخدمات',
};

export default function AdminMaintenancePage() {
  const { currentUser } = useAdminAuth();
  const [pending, setPending] = useState<PendingDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState<ContentCollection | 'all' | null>(null);
  const [message, setMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  const load = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    setMessage(null);

    try {
      const collections: ContentCollection[] = ['articles', 'projects', 'services'];
      const results = await Promise.all(
        collections.map((name) => getDocs(collection(db, name)))
      );

      const items: PendingDoc[] = [];
      results.forEach((snap, index) => {
        const name = collections[index];
        snap.forEach((item) => {
          const data = item.data();
          // Only legacy documents with no status are migrated. Real drafts
          // created in the admin must never be auto-published.
          const missingStatus = !data.status;
          if (!missingStatus) return;

          const rawSlug = typeof data.slug === 'string' ? data.slug : '';
          const missingSlug = !rawSlug;
          const invalidSlug =
            Boolean(rawSlug) && !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(rawSlug);
          const proposedSlug = missingSlug
            ? item.id
            : invalidSlug
              ? sanitizeSlug(rawSlug) || item.id
              : rawSlug;

          items.push({
            collection: name,
            id: item.id,
            title: String(data.title || item.id),
            missingStatus,
            missingSlug,
            invalidSlug,
            proposedSlug,
          });
        });
      });

      setPending(items);
    } catch (err) {
      console.error('Failed to inspect legacy documents:', err);
      setMessage({ text: 'تعذر قراءة المستندات. تحقق من صلاحياتك.', type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    load();
  }, [load]);

  const runMigration = async (target: ContentCollection | 'all') => {
    setRunning(target);
    setMessage(null);

    const docsToMigrate = pending.filter(
      (item) => target === 'all' || item.collection === target
    );

    let updated = 0;
    const failures: string[] = [];

    for (const item of docsToMigrate) {
      try {
        const payload: Record<string, unknown> = {
          status: 'published',
          updatedAt: serverTimestamp(),
        };
        // Some legacy documents have no slug or an underscore-only slug that
        // the current rules reject; the proposal keeps old links alive where
        // possible and falls back to the document ID.
        if (item.missingSlug || item.invalidSlug) payload.slug = item.proposedSlug;

        await updateDoc(doc(db, item.collection, item.id), payload);
        updated += 1;
      } catch (err) {
        console.error(`Migration failed for ${item.collection}/${item.id}:`, err);
        failures.push(`${COLLECTION_LABELS[item.collection]} / ${item.title}`);
      }
    }

    if (failures.length === 0) {
      setMessage({
        text: `تم ترحيل ${updated} مستنداً بنجاح. جميع المستندات الآن تحمل حالة "منشور".`,
        type: 'success',
      });
    } else {
      setMessage({
        text: `تم ترحيل ${updated} مستنداً، وفشل ${failures.length}: ${failures.join('، ')}`,
        type: 'error',
      });
    }

    setRunning(null);
    await load();
  };

  const counts = (['articles', 'projects', 'services'] as ContentCollection[]).map((name) => ({
    name,
    total: pending.filter((item) => item.collection === name).length,
  }));

  if (!currentUser) return null;

  return (
    <div className="admin-app-layout">
      <AdminSidebar />

      <main className="main-content">
        <h1 style={{ marginBottom: '24px', color: 'var(--admin-primary-dark)' }}>
          صيانة المحتوى
        </h1>

        <div
          className="card"
          style={{
            background: 'var(--admin-surface)',
            padding: '24px 28px',
            borderRadius: 'var(--admin-radius)',
            border: '1px solid var(--admin-border)',
            boxShadow: 'var(--admin-shadow)',
            marginBottom: '30px',
          }}
        >
          <h3 style={{ color: 'var(--admin-primary)', marginBottom: '10px' }}>
            ترحيل المستندات القديمة إلى نظام المسودات
          </h3>
          <p style={{ color: 'var(--admin-text-muted)', marginBottom: '16px' }}>
            القواعد الجديدة تعتبر أي مستند بلا حالة «مسودة» ولا تعرضه للزوار. اضغط على زر
            الترحيل ليصبح كل المحتوى الحالي «منشوراً»، مع إضافة رابط (slug) للمستندات التي
            تفتقده.
          </p>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '12px',
              marginBottom: '20px',
            }}
          >
            {counts.map(({ name, total }) => (
              <div
                key={name}
                style={{
                  padding: '14px 16px',
                  borderRadius: '10px',
                  background: 'var(--admin-bg)',
                  border: '1px solid var(--admin-border)',
                }}
              >
                <div style={{ fontSize: '0.85rem', color: 'var(--admin-text-muted)' }}>
                  {COLLECTION_LABELS[name]}
                </div>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--admin-primary-dark)' }}>
                  {total}
                </div>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            {(['articles', 'projects', 'services'] as ContentCollection[]).map((name) => (
              <button
                key={name}
                type="button"
                className="btn btn-outline"
                disabled={running !== null || !counts.find((item) => item.name === name)?.total}
                onClick={() => runMigration(name)}
              >
                {running === name ? 'جاري الترحيل...' : `ترحيل ${COLLECTION_LABELS[name]}`}
              </button>
            ))}
            <button
              type="button"
              className="btn"
              disabled={running !== null || pending.length === 0}
              onClick={() => runMigration('all')}
            >
              {running === 'all' ? 'جاري الترحيل...' : 'ترحيل الكل'}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={load}
              disabled={loading || running !== null}
            >
              {loading ? 'جاري الفحص...' : 'إعادة الفحص'}
            </button>
          </div>

          {message && (
            <div
              style={{
                marginTop: '16px',
                padding: '10px 14px',
                borderRadius: '8px',
                color: message.type === 'error' ? 'var(--danger)' : 'var(--success)',
                fontWeight: 'bold',
              }}
            >
              {message.text}
            </div>
          )}
        </div>

        <div
          className="card"
          style={{
            background: 'var(--admin-surface)',
            padding: '24px 28px',
            borderRadius: 'var(--admin-radius)',
            border: '1px solid var(--admin-border)',
            boxShadow: 'var(--admin-shadow)',
          }}
        >
          <h3 style={{ color: 'var(--admin-primary)', marginBottom: '16px' }}>
            المستندات بحاجة إلى ترحيل
          </h3>

          {loading ? (
            <p style={{ color: 'var(--admin-text-muted)' }}>جاري فحص المحتوى...</p>
          ) : pending.length === 0 ? (
            <p style={{ color: 'var(--success)', fontWeight: 'bold' }}>
              كل شيء محدّث. لا توجد مستندات تحتاج إلى ترحيل.
            </p>
          ) : (
            <div className="table-responsive" style={{ overflowX: 'auto' }}>
              <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'right', padding: '10px' }}>النوع</th>
                    <th style={{ textAlign: 'right', padding: '10px' }}>العنوان</th>
                    <th style={{ textAlign: 'right', padding: '10px' }}>ينقصه</th>
                    <th style={{ textAlign: 'right', padding: '10px' }}>رابط</th>
                  </tr>
                </thead>
                <tbody>
                  {pending.map((item) => (
                    <tr key={`${item.collection}-${item.id}`}>
                      <td style={{ padding: '10px' }}>{COLLECTION_LABELS[item.collection]}</td>
                      <td style={{ padding: '10px' }}>{item.title}</td>
                      <td style={{ padding: '10px' }}>
                        {[
                          item.missingStatus ? 'حالة النشر' : null,
                          item.missingSlug ? 'الرابط (slug)' : null,
                          item.invalidSlug ? `تصحيح الرابط إلى ${item.proposedSlug}` : null,
                        ]
                          .filter(Boolean)
                          .join(' + ')}
                      </td>
                      <td style={{ padding: '10px' }}>
                        <Link href={`/admin/${item.collection}`} style={{ color: 'var(--admin-primary)' }}>
                          فتح القسم
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
