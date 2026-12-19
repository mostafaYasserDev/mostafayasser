'use strict';
'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  auth,
  onAuthStateChanged,
  db,
  collection,
  deleteDoc,
  updateDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  User,
} from '@/lib/firebase';
import { toDate } from '@/lib/content';
import { translateFirebaseError } from '@/lib/admin-utils';
import AdminSidebar from '@/components/admin/AdminSidebar';

export interface AdminMessage {
  id: string;
  name: string;
  email: string;
  message: string;
  date?: string;
  createdAt?: unknown;
  read?: boolean;
}

export interface AdminFeedback {
  id: string;
  type?: 'complaint' | 'suggestion' | 'other';
  projectName?: string;
  projectSlug?: string;
  name?: string;
  contact?: string;
  message: string;
  status?: 'open' | 'resolved';
  createdAt?: unknown;
}

export default function AdminMessagesPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState<'messages' | 'feedback'>('messages');

  const [messages, setMessages] = useState<AdminMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(true);

  const [feedbackList, setFeedbackList] = useState<AdminFeedback[]>([]);
  const [loadingFeedback, setLoadingFeedback] = useState(true);

  // Selected message / feedback for modal
  const [selectedMessage, setSelectedMessage] = useState<AdminMessage | null>(null);
  const [selectedFeedback, setSelectedFeedback] = useState<AdminFeedback | null>(null);

  // Auth check
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (!user) {
        router.push('/admin/login');
      } else {
        setCurrentUser(user);
      }
      setCheckingAuth(false);
    });

    return () => unsubscribe();
  }, [router]);

  // Realtime messages listener
  useEffect(() => {
    if (!currentUser) return;

    const q = query(collection(db, 'messages'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const items: AdminMessage[] = [];
        snapshot.forEach((docSnap) => {
          items.push({
            id: docSnap.id,
            ...(docSnap.data() as Omit<AdminMessage, 'id'>),
          });
        });

        // Sort by date / createdAt descending
        items.sort((a, b) => {
          const timeA = a.date ? new Date(a.date).getTime() : toDate(a.createdAt);
          const timeB = b.date ? new Date(b.date).getTime() : toDate(b.createdAt);
          return (Number.isNaN(timeB) ? 0 : timeB) - (Number.isNaN(timeA) ? 0 : timeA);
        });

        setMessages(items);
        setLoadingMessages(false);
      },
      (error) => {
        console.error('Error fetching messages:', error);
        setLoadingMessages(false);
      }
    );

    return () => unsubscribe();
  }, [currentUser]);

  // Realtime feedback listener
  useEffect(() => {
    if (!currentUser) return;

    const q = query(collection(db, 'feedback'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const items: AdminFeedback[] = [];
        snapshot.forEach((docSnap) => {
          items.push({
            id: docSnap.id,
            ...(docSnap.data() as Omit<AdminFeedback, 'id'>),
          });
        });

        items.sort((a, b) => toDate(b.createdAt) - toDate(a.createdAt));
        setFeedbackList(items);
        setLoadingFeedback(false);
      },
      (error) => {
        console.error('Error fetching feedback:', error);
        setLoadingFeedback(false);
      }
    );

    return () => unsubscribe();
  }, [currentUser]);

  // Format Date Helper
  const formatDate = (dateVal?: string | unknown) => {
    if (!dateVal) return '—';
    try {
      const d = new Date(typeof dateVal === 'string' ? dateVal : toDate(dateVal));
      if (isNaN(d.getTime())) return String(dateVal);
      return (
        d.toLocaleDateString('ar-EG', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }) +
        ' ' +
        d.toLocaleTimeString('ar-EG', {
          hour: '2-digit',
          minute: '2-digit',
        })
      );
    } catch {
      return String(dateVal);
    }
  };

  // Delete message handler
  const handleDelete = async (id: string) => {
    if (window.confirm('هل أنت متأكد من حذف هذه الرسالة نهائياً؟')) {
      try {
        await deleteDoc(doc(db, 'messages', id));
        if (selectedMessage?.id === id) {
          setSelectedMessage(null);
        }
      } catch (err: any) {
        alert(translateFirebaseError(err));
      }
    }
  };

  const handleToggleFeedbackStatus = async (fb: AdminFeedback) => {
    try {
      const nextStatus = fb.status === 'resolved' ? 'open' : 'resolved';
      await updateDoc(doc(db, 'feedback', fb.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      if (selectedFeedback?.id === fb.id) {
        setSelectedFeedback({ ...fb, status: nextStatus });
      }
    } catch (err: any) {
      alert(translateFirebaseError(err));
    }
  };

  const handleDeleteFeedback = async (id: string) => {
    if (window.confirm('هل أنت متأكد من حذف هذه الشكوى/الاقتراح نهائياً؟')) {
      try {
        await deleteDoc(doc(db, 'feedback', id));
        if (selectedFeedback?.id === id) {
          setSelectedFeedback(null);
        }
      } catch (err: any) {
        alert(translateFirebaseError(err));
      }
    }
  };

  if (checkingAuth) {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          height: '100vh',
          fontSize: '1.2rem',
          color: 'var(--admin-primary)',
          fontWeight: 'bold',
        }}
      >
        جاري التحقق من الصلاحيات...
      </div>
    );
  }

  if (!currentUser) return null;

  return (
    <div className="admin-app-layout">
      <AdminSidebar />

      <main className="main-content">
        <h1 style={{ marginBottom: '20px', color: 'var(--admin-primary-dark)' }}>
          صندوق الوارد والشكاوى والاقتراحات
        </h1>

        <div style={{ display: 'flex', gap: '10px', marginBottom: '20px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            onClick={() => setActiveTab('messages')}
            style={{
              background: activeTab === 'messages' ? 'var(--admin-primary)' : 'var(--admin-surface)',
              color: activeTab === 'messages' ? '#fff' : 'var(--admin-text)',
              border: '1px solid var(--admin-border)',
            }}
          >
            📩 رسائل التواصل ({messages.length})
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setActiveTab('feedback')}
            style={{
              background: activeTab === 'feedback' ? 'var(--admin-primary)' : 'var(--admin-surface)',
              color: activeTab === 'feedback' ? '#fff' : 'var(--admin-text)',
              border: '1px solid var(--admin-border)',
            }}
          >
            🐛 الشكاوى والاقتراحات ({feedbackList.length})
          </button>
        </div>

        {activeTab === 'messages' && (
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
            <h3 style={{ color: 'var(--admin-primary)', margin: 0 }}>
              الرسائل المستلمة ({messages.length})
            </h3>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>المرسل</th>
                  <th>البريد الإلكتروني</th>
                  <th>التاريخ</th>
                  <th>الرسالة</th>
                  <th style={{ width: '100px' }}>إجراءات</th>
                </tr>
              </thead>
              <tbody id="messages-list">
                {loadingMessages && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '20px' }}>
                      جاري تحميل الرسائل...
                    </td>
                  </tr>
                )}

                {!loadingMessages && messages.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '20px' }}>
                      لا توجد رسائل جديدة.
                    </td>
                  </tr>
                )}

                {!loadingMessages &&
                  messages.map((msg) => {
                    const isLong = msg.message.length > 75;
                    const previewText = isLong
                      ? msg.message.slice(0, 75).trim() + '…'
                      : msg.message;

                    return (
                      <tr key={msg.id}>
                        <td>
                          <strong>{msg.name || '—'}</strong>
                        </td>
                        <td>
                          <a
                            href={`mailto:${msg.email}`}
                            dir="ltr"
                            style={{ color: 'var(--admin-primary)', textDecoration: 'none', fontWeight: 'bold' }}
                          >
                            {msg.email}
                          </a>
                        </td>
                        <td>
                          <span dir="ltr" style={{ fontSize: '0.88rem' }}>
                            {formatDate(msg.date || msg.createdAt)}
                          </span>
                        </td>
                        <td className="table-text-cell">
                          <p className="table-text-preview" style={{ margin: 0 }}>
                            {previewText}
                          </p>
                          {isLong && (
                            <button
                              type="button"
                              className="btn btn-sm btn-view-text"
                              style={{ marginTop: '5px', padding: '2px 8px', fontSize: '0.8rem' }}
                              onClick={() => setSelectedMessage(msg)}
                            >
                              عرض كاملة
                            </button>
                          )}
                        </td>
                        <td>
                          <div className="table-actions">
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDelete(msg.id)}
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
        )}

        {activeTab === 'feedback' && (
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
            <h3 style={{ color: 'var(--admin-primary)', margin: 0 }}>
              الشكاوى والاقتراحات المستلمة ({feedbackList.length})
            </h3>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>النوع</th>
                  <th>التطبيق / المشروع</th>
                  <th>المرسل</th>
                  <th>الحالة</th>
                  <th>التفاصيل</th>
                  <th style={{ width: '160px' }}>إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {loadingFeedback && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: '20px' }}>
                      جاري التحميل...
                    </td>
                  </tr>
                )}

                {!loadingFeedback && feedbackList.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ textAlign: 'center', padding: '20px' }}>
                      لا توجد شكاوى أو اقتراحات بعد.
                    </td>
                  </tr>
                )}

                {!loadingFeedback &&
                  feedbackList.map((fb) => {
                    const typeBadge =
                      fb.type === 'complaint' ? '🐛 شكوى' : fb.type === 'suggestion' ? '💡 اقتراح' : '💬 ملاحظة';
                    const isLong = fb.message.length > 65;
                    const preview = isLong ? fb.message.slice(0, 65).trim() + '…' : fb.message;
                    const isResolved = fb.status === 'resolved';

                    return (
                      <tr key={fb.id}>
                        <td>{typeBadge}</td>
                        <td><strong>{fb.projectName || 'عام'}</strong></td>
                        <td>
                          <div>{fb.name || 'مستخدم'}</div>
                          {fb.contact && (
                            <div style={{ fontSize: '0.82rem', color: 'var(--admin-text-muted)' }} dir="ltr">
                              {fb.contact}
                            </div>
                          )}
                        </td>
                        <td>
                          <span style={{ fontWeight: 'bold', color: isResolved ? 'var(--success, #2e7d32)' : 'var(--admin-primary)' }}>
                            {isResolved ? '✅ تم الحل' : '⏳ مفتوحة'}
                          </span>
                        </td>
                        <td className="table-text-cell">
                          <p className="table-text-preview" style={{ margin: 0 }}>{preview}</p>
                          {isLong && (
                            <button
                              type="button"
                              className="btn btn-sm btn-view-text"
                              style={{ marginTop: '5px', padding: '2px 8px', fontSize: '0.8rem' }}
                              onClick={() => setSelectedFeedback(fb)}
                            >
                              عرض كاملة
                            </button>
                          )}
                        </td>
                        <td>
                          <div className="table-actions" style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => handleToggleFeedbackStatus(fb)}
                            >
                              {isResolved ? 'إعادة فتح' : 'تم الحل'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              onClick={() => handleDeleteFeedback(fb.id)}
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
        )}
      </main>

      {/* ===== FULL MESSAGE MODAL ===== */}
      {selectedMessage && (
        <div
          className="admin-modal-overlay"
          style={{
            display: 'flex',
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 9999,
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onClick={() => setSelectedMessage(null)}
        >
          <div
            className="admin-modal"
            role="dialog"
            aria-modal="true"
            style={{
              background: 'var(--admin-surface)',
              borderRadius: '16px',
              padding: '30px',
              maxWidth: '560px',
              width: '90%',
              boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
            }}
            onClick={(e) => e.stopPropagation()}
            dir="rtl"
          >
            <div
              className="admin-modal-header"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '15px',
                borderBottom: '1px solid var(--admin-border)',
                paddingBottom: '10px',
              }}
            >
              <h3 style={{ margin: 0, color: 'var(--admin-primary)' }}>
                تفاصيل الرسالة
              </h3>
              <button
                type="button"
                className="admin-modal-close"
                onClick={() => setSelectedMessage(null)}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '1.5rem',
                  cursor: 'pointer',
                  color: 'var(--admin-text-muted)',
                }}
              >
                ×
              </button>
            </div>

            <div
              className="admin-modal-meta"
              style={{
                background: 'var(--admin-bg)',
                padding: '12px 16px',
                borderRadius: '8px',
                marginBottom: '15px',
                fontSize: '0.95rem',
              }}
            >
              <p style={{ margin: '0 0 6px' }}>
                <strong>المرسل:</strong> {selectedMessage.name}
              </p>
              <p style={{ margin: '0 0 6px' }}>
                <strong>البريد:</strong>{' '}
                <a
                  href={`mailto:${selectedMessage.email}`}
                  dir="ltr"
                  style={{ color: 'var(--admin-primary)', fontWeight: 'bold' }}
                >
                  {selectedMessage.email}
                </a>
              </p>
              <p style={{ margin: 0 }}>
                <strong>التاريخ:</strong>{' '}
                <span dir="ltr">
                  {formatDate(selectedMessage.date || selectedMessage.createdAt)}
                </span>
              </p>
            </div>

            <div
              className="admin-modal-body"
              style={{
                fontSize: '1.05rem',
                lineHeight: '1.8',
                color: 'var(--admin-text)',
                whiteSpace: 'pre-wrap',
                margin: '15px 0 25px',
                background: 'var(--admin-surface)',
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid var(--admin-border)',
              }}
            >
              {selectedMessage.message}
            </div>

            <div
              className="admin-modal-footer"
              style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}
            >
              <a
                href={`mailto:${selectedMessage.email}?subject=${encodeURIComponent(
                  'رد بخصوص استفسارك - جذع'
                )}`}
                className="btn btn-sm"
                style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <i className="fas fa-reply" /> الرد عبر البريد
              </a>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => setSelectedMessage(null)}
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedFeedback && (
        <div
          className="admin-modal-overlay"
          style={{
            display: 'flex',
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.5)',
            zIndex: 9999,
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onClick={() => setSelectedFeedback(null)}
        >
          <div
            className="admin-modal"
            role="dialog"
            aria-modal="true"
            style={{
              background: 'var(--admin-surface)',
              borderRadius: '16px',
              padding: '30px',
              maxWidth: '560px',
              width: '90%',
              boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
            }}
            onClick={(e) => e.stopPropagation()}
            dir="rtl"
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', borderBottom: '1px solid var(--admin-border)', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, color: 'var(--admin-primary)' }}>
                {selectedFeedback.type === 'complaint' ? '🐛 تفاصيل الشكوى' : selectedFeedback.type === 'suggestion' ? '💡 تفاصيل الاقتراح' : '💬 تفاصيل الملاحظة'}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedFeedback(null)}
                style={{ background: 'none', border: 'none', fontSize: '1.5rem', cursor: 'pointer', color: 'var(--admin-text-muted)' }}
              >
                ×
              </button>
            </div>
            <div style={{ background: 'var(--admin-bg)', padding: '12px 16px', borderRadius: '8px', marginBottom: '15px', fontSize: '0.95rem' }}>
              <p style={{ margin: '0 0 6px' }}><strong>التطبيق / المشروع:</strong> {selectedFeedback.projectName || 'عام'}</p>
              <p style={{ margin: '0 0 6px' }}><strong>المرسل:</strong> {selectedFeedback.name || 'مستخدم'}</p>
              {selectedFeedback.contact && <p style={{ margin: '0 0 6px' }}><strong>التواصل:</strong> <span dir="ltr">{selectedFeedback.contact}</span></p>}
              <p style={{ margin: 0 }}><strong>التاريخ:</strong> <span dir="ltr">{formatDate(selectedFeedback.createdAt)}</span></p>
            </div>
            <div style={{ fontSize: '1.05rem', lineHeight: '1.8', whiteSpace: 'pre-wrap', margin: '15px 0 25px', padding: '12px', borderRadius: '8px', border: '1px solid var(--admin-border)' }}>
              {selectedFeedback.message}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button type="button" className="btn btn-sm" onClick={() => handleToggleFeedbackStatus(selectedFeedback)}>
                {selectedFeedback.status === 'resolved' ? 'إعادة فتح' : '✅ تم الحل'}
              </button>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => setSelectedFeedback(null)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
