import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const ADMIN_EMAIL = 'hosnenapeh4@gmail.com';

export function isAdminUser(user: User | null): boolean {
  return Boolean(
    user &&
      user.email &&
      user.email.toLowerCase() === ADMIN_EMAIL &&
      user.emailVerified
  );
}

const app = initializeApp(firebaseConfig);
function createFirestoreDb() {
  try {
    return initializeFirestore(
      app,
      { experimentalForceLongPolling: true },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}
export const db = createFirestoreDb();
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

const QUOTA_STORAGE_KEY = `tp_fs_quota_exhausted_${firebaseConfig.projectId}_${firebaseConfig.firestoreDatabaseId}`;
const QUOTA_LOCKOUT_TTL_MS = 20 * 60 * 1000;

function readStoredQuotaExhaustedAtMs(): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = localStorage.getItem(QUOTA_STORAGE_KEY);
    const parsed = raw ? Number(raw) : 0;
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    if (Date.now() - parsed >= QUOTA_LOCKOUT_TTL_MS) {
      localStorage.removeItem(QUOTA_STORAGE_KEY);
      return 0;
    }
    return parsed;
  } catch {
    return 0;
  }
}

let writeQuotaExhaustedAtMs = readStoredQuotaExhaustedAtMs();
const quotaListeners = new Set<(exhausted: boolean) => void>();

export const FIRESTORE_CONSOLE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;
export const FIRESTORE_PRICING_URL = 'https://firebase.google.com/pricing#cloud-firestore';

export function getQuotaErrorMessage(isEn: boolean): string {
  return isEn
    ? 'Daily free database write quota exceeded (40k write units/day). Quotas reset daily after midnight Pacific time.'
    : 'تم استهلاك الحد اليومي المجاني للكتابة في قاعدة البيانات (40 ألف وحدة كتابة يومياً). تتجدد الحصة تلقائياً بعد منتصف الليل بتوقيت المحيط الهادئ.';
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code || '');
  const msg =
    err instanceof Error
      ? err.message
      : String((err as { message?: unknown }).message || err);
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('Quota exceeded') ||
    msg.includes('Quota limit exceeded')
  );
}

export function markFirestoreQuotaExhausted(err?: unknown): boolean {
  if (!err || isQuotaExceededError(err)) {
    const wasExhausted = isFirestoreWriteQuotaExhausted();
    writeQuotaExhaustedAtMs = Date.now();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(QUOTA_STORAGE_KEY, String(writeQuotaExhaustedAtMs));
      }
    } catch {
      // Ignore storage failures
    }
    if (!wasExhausted) {
      quotaListeners.forEach((cb) => {
        try {
          cb(true);
        } catch {
          // Ignore listener failure
        }
      });
    }
    return true;
  }
  return false;
}

export function resetFirestoreQuotaFlag(): void {
  writeQuotaExhaustedAtMs = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(QUOTA_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures
  }
  quotaListeners.forEach((cb) => {
    try {
      cb(false);
    } catch {
      // Ignore listener failure
    }
  });
}

export function isFirestoreWriteQuotaExhausted(): boolean {
  return (
    writeQuotaExhaustedAtMs > 0 &&
    Date.now() - writeQuotaExhaustedAtMs < QUOTA_LOCKOUT_TTL_MS
  );
}

export function subscribeFirestoreQuotaState(
  cb: (exhausted: boolean) => void
): () => void {
  quotaListeners.add(cb);
  cb(isFirestoreWriteQuotaExhausted());
  return () => {
    quotaListeners.delete(cb);
  };
}

export async function raceWriteWithTimeout<T>(
  promise: Promise<T>,
  ms = 6000,
  timeoutMessage = 'انتهت مهلة الاتصال بقاعدة البيانات. تحقق من الشبكة أو الحصة اليومية وحاول مرة أخرى.'
): Promise<T> {
  let timerId: number | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, ms);
  });

  promise.catch((err) => {
    markFirestoreQuotaExhausted(err);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      window.clearTimeout(timerId);
    }
  }
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  markFirestoreQuotaExhausted(error);
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
}

export function logFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return errInfo;
}

export function formatFirestoreUiError(
  error: unknown,
  isEn: boolean,
  fallbackMsg: string
): string {
  if (isQuotaExceededError(error)) {
    return getQuotaErrorMessage(isEn);
  }
  const code =
    error && typeof error === 'object'
      ? String((error as { code?: unknown }).code || '')
      : '';
  let rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : String((error as { message?: unknown })?.message || '');

  if (rawMessage.trim().startsWith('{"error":')) {
    try {
      const parsed = JSON.parse(rawMessage) as { error?: unknown };
      if (typeof parsed.error === 'string') {
        rawMessage = parsed.error;
      }
    } catch {
      // Keep original message if JSON parse fails
    }
  }

  const lower = `${code} ${rawMessage}`.toLowerCase();
  if (
    lower.includes('resource-exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('quota limit exceeded')
  ) {
    return getQuotaErrorMessage(isEn);
  }
  if (
    code === 'permission-denied' ||
    lower.includes('permission-denied') ||
    lower.includes('insufficient permissions')
  ) {
    return isEn
      ? 'You do not have permission for this action, or your session needs to be refreshed.'
      : 'ليست لديك صلاحية لهذا الإجراء حالياً، أو يلزم إعادة تسجيل الدخول.';
  }
  if (
    code === 'not-found' ||
    lower.includes('no document to update') ||
    lower.includes('not-found')
  ) {
    return isEn
      ? 'The requested record could not be found or was already removed.'
      : 'تعذر العثور على السجل المطلوب أو تم حذفه بالفعل.';
  }
  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    lower.includes('client is offline') ||
    lower.includes('network') ||
    lower.includes('failed to fetch')
  ) {
    return isEn
      ? 'Temporary connection issue with the database. Please check your connection and try again.'
      : 'مشكلة مؤقتة في الاتصال بقاعدة البيانات. تحقق من الشبكة وحاول مرة أخرى.';
  }
  if (
    rawMessage &&
    !rawMessage.startsWith('FirebaseError:') &&
    !rawMessage.trim().startsWith('{')
  ) {
    return rawMessage;
  }
  return fallbackMsg;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = logFirestoreError(error, operationType, path);
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnectionDetailed(
  isEn = false
): Promise<{ ok: boolean; isQuota?: boolean; message?: string }> {
  try {
    await raceWriteWithTimeout(
      getDocFromServer(doc(db, 'test', 'connection')),
      5500,
      isEn
        ? 'Database connection check timed out. Please check your network and try again.'
        : 'انتهت مهلة فحص الاتصال بقاعدة البيانات. تحقق من الشبكة وحاول مرة أخرى.'
    );
    resetFirestoreQuotaFlag();
    return { ok: true };
  } catch (error) {
    if (isQuotaExceededError(error)) {
      markFirestoreQuotaExhausted(error);
      return {
        ok: false,
        isQuota: true,
        message: getQuotaErrorMessage(isEn),
      };
    }
    const code =
      error && typeof error === 'object'
        ? String((error as { code?: unknown }).code || '')
        : '';
    const msg =
      error instanceof Error
        ? error.message
        : String((error as { message?: unknown })?.message || '');
    const lower = `${code} ${msg}`.toLowerCase();
    if (
      code === 'unavailable' ||
      code === 'deadline-exceeded' ||
      lower.includes('client is offline') ||
      lower.includes('failed to fetch') ||
      lower.includes('network') ||
      lower.includes('timed out') ||
      lower.includes('انتهت مهلة')
    ) {
      return {
        ok: false,
        isQuota: false,
        message: formatFirestoreUiError(
          error,
          isEn,
          isEn
            ? 'Could not reach the database. Please check your connection and try again.'
            : 'تعذر الوصول إلى قاعدة البيانات. تحقق من الاتصال وحاول مرة أخرى.'
        ),
      };
    }
    // permission-denied or not-found proves the Firestore backend responded normally.
    return { ok: true };
  }
}

export async function testConnection(): Promise<boolean> {
  const result = await testConnectionDetailed(false);
  if (!result.ok && !result.isQuota) {
    console.error('Database connectivity check failed:', result.message);
  }
  return result.ok;
}

export async function retryFirestoreConnection(
  isEn = false
): Promise<{ ok: boolean; isQuota?: boolean; message?: string }> {
  resetFirestoreQuotaFlag();
  try {
    await enableNetwork(db);
  } catch {
    // Ignore enableNetwork failures if already enabled or blocked
  }
  if (auth.currentUser) {
    try {
      await auth.currentUser.getIdToken(true);
    } catch {
      // Ignore token refresh errors; Firestore test will report connectivity or auth status
    }
  }
  return testConnectionDetailed(isEn);
}

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signOutUser() {
  return signOut(auth);
}

export function generateSafeDocId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'doc';
  const rand = Math.random().toString(36).slice(2, 10);
  return `${cleanPrefix}_${Date.now()}_${rand}`;
}
