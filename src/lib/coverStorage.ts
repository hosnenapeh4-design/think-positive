import { useEffect, useState } from 'react';
import {
  Bytes,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  isAdminUser,
  isFirestoreWriteQuotaExhausted,
  isQuotaExceededError,
  markFirestoreQuotaExhausted,
} from './firebase';
import { loadBookPdfBytes, openPdfLoadingTask } from './pdfStorage';

const SAFE_COVER_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const MAX_UPLOAD_COVER_BYTES = 5 * 1024 * 1024;
const MAX_FIRESTORE_COVER_BYTES = 780 * 1024; // Safe under 850 KB rule cap & 1 MB doc cap
const COVER_DB_NAME = 'think_positive_cover_store';
const COVER_STORE_NAME = 'covers';

const coverObjectUrlCache = new Map<string, string>();
const inFlightCoverLoads = new Map<string, Promise<string | null>>();

export function getCoverImageUrl(coverImageId?: string): string | null {
  if (!coverImageId || !SAFE_COVER_ID_RE.test(coverImageId)) {
    return null;
  }
  return (
    coverObjectUrlCache.get(coverImageId) ||
    `/api/covers/${encodeURIComponent(coverImageId)}`
  );
}

function openCoverDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(COVER_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(COVER_STORE_NAME)) {
        idb.createObjectStore(COVER_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function cacheCoverLocally(coverId: string, blob: Blob): Promise<void> {
  try {
    const idb = await openCoverDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(COVER_STORE_NAME, 'readwrite');
      tx.objectStore(COVER_STORE_NAME).put(blob, coverId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
  } catch {
    // Best-effort local cache
  }
}

async function getLocalCachedCover(coverId: string): Promise<Blob | null> {
  try {
    const idb = await openCoverDb();
    const result = await new Promise<Blob | null>((resolve, reject) => {
      const tx = idb.transaction(COVER_STORE_NAME, 'readonly');
      const req = tx.objectStore(COVER_STORE_NAME).get(coverId);
      req.onsuccess = () =>
        resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => reject(req.error);
    });
    idb.close();
    return result;
  } catch {
    return null;
  }
}

async function removeLocalCachedCover(coverId: string): Promise<void> {
  try {
    const idb = await openCoverDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(COVER_STORE_NAME, 'readwrite');
      tx.objectStore(COVER_STORE_NAME).delete(coverId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
  } catch {
    // Ignore local cleanup errors
  }
}

async function compressCoverBlobIfNeeded(blob: Blob): Promise<Blob> {
  if (
    blob.size <= MAX_FIRESTORE_COVER_BYTES &&
    (blob.type === 'image/jpeg' ||
      blob.type === 'image/png' ||
      blob.type === 'image/webp')
  ) {
    return blob;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة صورة الغلاف.'));
      el.src = objectUrl;
    });

    const maxDim = 800;
    const scale = Math.min(
      1,
      maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
    );
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    let quality = 0.82;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const compressed = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((res) => resolve(res), 'image/jpeg', quality);
      });
      if (compressed && compressed.size <= MAX_FIRESTORE_COVER_BYTES) {
        return compressed;
      }
      quality -= 0.14;
    }
    return blob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function persistCoverBlobToFirestore(
  coverId: string,
  blob: Blob
): Promise<void> {
  const user = auth.currentUser;
  if (!isAdminUser(user) || !user) return;
  if (!SAFE_COVER_ID_RE.test(coverId)) return;
  if (isFirestoreWriteQuotaExhausted()) return;

  const assetRef = doc(db, 'coverAssets', coverId);
  const existing = await getDoc(assetRef).catch(() => null);
  if (existing && existing.exists()) return;

  const prepared = await compressCoverBlobIfNeeded(blob);
  const buffer = await prepared.arrayBuffer();
  if (buffer.byteLength < 16 || buffer.byteLength > 840_000) {
    throw new Error('حجم صورة الغلاف كبير جداً بعد الضغط.');
  }

  const mimeType =
    prepared.type === 'image/png' || prepared.type === 'image/webp'
      ? prepared.type
      : 'image/jpeg';

  try {
    await setDoc(assetRef, {
      coverId,
      mimeType,
      data: Bytes.fromUint8Array(new Uint8Array(buffer)),
      ownerId: user.uid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markFirestoreQuotaExhausted(err);
    }
    throw err;
  }
}

export async function renderPdfBufferPageOneAsCoverBlob(
  buffer: ArrayBuffer
): Promise<Blob> {
  const loadingTask = openPdfLoadingTask(buffer);
  try {
    const pdfDoc = await loadingTask.promise;
    const page = await pdfDoc.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 720;
    const scale = targetWidth / Math.max(1, baseViewport.width);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('تعذر تهيئة أداة استخراج الغلاف.');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    });
    await renderTask.promise;

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', 0.85);
    });
    if (!blob) {
      throw new Error('تعذر تحويل صفحة الغلاف إلى صورة.');
    }
    return blob;
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

export async function extractCoverBlobFromPdfId(pdfId: string): Promise<Blob> {
  const buffer = await loadBookPdfBytes(pdfId);
  return renderPdfBufferPageOneAsCoverBlob(buffer);
}

export async function normalizeImageFileToCoverBlob(file: File): Promise<Blob> {
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
  if (!allowedTypes.includes(file.type)) {
    throw new Error('يرجى اختيار صورة بصيغة JPG أو PNG أو WebP.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر قراءة ملف الصورة المختار.'));
      el.src = objectUrl;
    });

    const maxDim = 920;
    const scale = Math.min(
      1,
      maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
    );
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('تعذر معالجة صورة الغلاف.');
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', 0.85);
    });
    if (!blob) {
      throw new Error('تعذر ضغط صورة الغلاف.');
    }
    return compressCoverBlobIfNeeded(blob);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function uploadCoverBlob(blob: Blob): Promise<string> {
  if (blob.size === 0 || blob.size > MAX_UPLOAD_COVER_BYTES) {
    throw new Error('حجم صورة الغلاف غير صالح (الحد الأقصى 5 ميجابايت).');
  }
  if (!isAdminUser(auth.currentUser)) {
    throw new Error('يجب تسجيل الدخول بحساب المشرف لرفع الصور.');
  }

  const prepared = await compressCoverBlobIfNeeded(blob);
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  const coverId = `cov_${Date.now()}_${randomPart}`;

  await persistCoverBlobToFirestore(coverId, prepared);
  await cacheCoverLocally(coverId, prepared);
  const objectUrl = URL.createObjectURL(prepared);
  coverObjectUrlCache.set(coverId, objectUrl);

  return coverId;
}

export async function resolveCoverImageSrc(
  coverImageId?: string
): Promise<string | null> {
  if (!coverImageId || !SAFE_COVER_ID_RE.test(coverImageId)) {
    return null;
  }

  const cachedUrl = coverObjectUrlCache.get(coverImageId);
  if (cachedUrl) return cachedUrl;

  const existingPromise = inFlightCoverLoads.get(coverImageId);
  if (existingPromise) return existingPromise;

  const loader = (async (): Promise<string | null> => {
    // 1. IndexedDB local cache
    const localBlob = await getLocalCachedCover(coverImageId);
    if (localBlob) {
      const url = URL.createObjectURL(localBlob);
      coverObjectUrlCache.set(coverImageId, url);
      return url;
    }

    // 2. Persistent Firestore coverAssets collection
    try {
      const snap = await getDoc(doc(db, 'coverAssets', coverImageId));
      if (snap.exists()) {
        const payload = snap.data() as { mimeType?: string; data?: Bytes };
        if (payload.data instanceof Bytes) {
          const blob = new Blob([payload.data.toUint8Array().slice()], {
            type: payload.mimeType || 'image/jpeg',
          });
          await cacheCoverLocally(coverImageId, blob);
          const url = URL.createObjectURL(blob);
          coverObjectUrlCache.set(coverImageId, url);
          return url;
        }
      }
    } catch {
      // Fall through to legacy server route
    }

    // 3. Legacy server route fallback
    try {
      const res = await fetch(
        `/api/covers/${encodeURIComponent(coverImageId)}`
      );
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size >= 16) {
          await cacheCoverLocally(coverImageId, blob);
          const url = URL.createObjectURL(blob);
          coverObjectUrlCache.set(coverImageId, url);
          return url;
        }
      }
    } catch {
      // Ignore network errors
    }

    return null;
  })();

  inFlightCoverLoads.set(coverImageId, loader);
  try {
    return await loader;
  } finally {
    inFlightCoverLoads.delete(coverImageId);
  }
}

export function useCoverImageSrc(coverImageId?: string): {
  src: string | null;
  loading: boolean;
} {
  const validId =
    coverImageId && SAFE_COVER_ID_RE.test(coverImageId)
      ? coverImageId
      : undefined;

  const [src, setSrc] = useState<string | null>(() =>
    validId ? coverObjectUrlCache.get(validId) || null : null
  );
  const [loading, setLoading] = useState<boolean>(() =>
    Boolean(validId && !coverObjectUrlCache.get(validId))
  );

  useEffect(() => {
    if (!validId) {
      setSrc(null);
      setLoading(false);
      return;
    }
    const immediate = coverObjectUrlCache.get(validId);
    if (immediate) {
      setSrc(immediate);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    resolveCoverImageSrc(validId).then((resolved) => {
      if (!cancelled) {
        setSrc(resolved);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [validId]);

  return { src, loading };
}

export async function deleteBookCover(coverImageId?: string): Promise<void> {
  if (!coverImageId || !SAFE_COVER_ID_RE.test(coverImageId)) return;
  const cachedUrl = coverObjectUrlCache.get(coverImageId);
  if (cachedUrl) {
    URL.revokeObjectURL(cachedUrl);
    coverObjectUrlCache.delete(coverImageId);
  }
  await removeLocalCachedCover(coverImageId);

  if (isAdminUser(auth.currentUser) && !isFirestoreWriteQuotaExhausted()) {
    await deleteDoc(doc(db, 'coverAssets', coverImageId)).catch(
      () => undefined
    );
  }

  const token = await auth.currentUser?.getIdToken().catch(() => null);
  if (!token) return;
  await fetch(`/api/covers/${encodeURIComponent(coverImageId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  }).catch(() => undefined);
}
