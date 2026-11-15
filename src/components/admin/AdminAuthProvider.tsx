'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { auth, onAuthStateChanged, signOut, User } from '@/lib/firebase';
import { isAdminEmail } from '@/lib/admin-config';

interface AdminAuthContextValue {
  currentUser: User | null;
  checkingAuth: boolean;
  handleLogout: () => Promise<void>;
}

const AdminAuthContext = createContext<AdminAuthContextValue>({
  currentUser: null,
  checkingAuth: true,
  handleLogout: async () => {},
});

export function useAdminAuth() {
  return useContext(AdminAuthContext);
}

export default function AdminAuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const isLoginPage =
      pathname === '/admin/login' || pathname.startsWith('/admin/login/');

    const markDenied = () => {
      try {
        sessionStorage.setItem('jidhe:admin-denied', '1');
      } catch {
        // Ignore storage failures (private mode, quota, etc.).
      }
      try {
        window.dispatchEvent(new Event('jidhe:admin-denied'));
      } catch {
        // Ignore environments without window.
      }
    };

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (cancelled) return;

      if (!user) {
        setCurrentUser(null);
        setCheckingAuth(false);
        if (!isLoginPage) router.replace('/admin/login');
        return;
      }

      try {
        const tokenResult = await user.getIdTokenResult();
        if (cancelled) return;

        const hasAdminClaim = tokenResult.claims.admin === true;
        if (!hasAdminClaim && !isAdminEmail(user.email)) {
          markDenied();
          await signOut(auth);
          if (cancelled) return;
          setCurrentUser(null);
          setCheckingAuth(false);
          router.replace('/admin/login?denied=1');
          return;
        }

        setCurrentUser(user);
        setCheckingAuth(false);
      } catch (err) {
        console.error('Admin authorization check failed:', err);
        markDenied();
        await signOut(auth).catch(() => {});
        if (cancelled) return;
        setCurrentUser(null);
        setCheckingAuth(false);
        router.replace('/admin/login?denied=1');
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [router, pathname]);

  const handleLogout = useCallback(async () => {
    try {
      await signOut(auth);
      router.push('/admin/login');
    } catch (err) {
      console.error('Logout error:', err);
    }
  }, [router]);

  if (checkingAuth) {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          height: '100vh',
          width: '100vw',
          fontSize: '1.2rem',
          color: 'var(--admin-primary)',
          fontWeight: 'bold',
        }}
      >
        جاري التحقق من الصلاحيات...
      </div>
    );
  }

  if (!currentUser && !pathname.endsWith('/login')) {
    return null;
  }

  return (
    <AdminAuthContext.Provider value={{ currentUser, checkingAuth, handleLogout }}>
      {children}
    </AdminAuthContext.Provider>
  );
}

