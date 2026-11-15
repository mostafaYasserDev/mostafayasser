/**
 * Shared admin identity configuration.
 *
 * The Firestore/Storage rules currently authorize a single email address. Until the
 * migration to Firebase custom claims (Phase 1), the client uses the same address as
 * a fallback so the real admin can still sign in.
 *
 * This value is not a secret: it is already present in public security rules and in
 * the generated client bundle. It is configurable through NEXT_PUBLIC_ADMIN_EMAIL so
 * the address can change without editing source files.
 */
const DEFAULT_ADMIN_EMAIL = 'moustafa0yasser123@gmail.com';

export const ADMIN_EMAIL = (process.env.NEXT_PUBLIC_ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL)
  .trim()
  .toLowerCase();

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return email.trim().toLowerCase() === ADMIN_EMAIL;
}

/**
 * Changing the Firebase Auth email while the security rules still authorize the old
 * address would lock the account out of Firestore/Storage. Keep it disabled until the
 * custom-claims migration is deployed.
 */
export const ALLOW_ADMIN_EMAIL_CHANGE = false;
