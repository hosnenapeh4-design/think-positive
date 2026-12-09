import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Bytes,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  isAdminUser,
  isFirestoreWriteQuotaExhausted,
  isQuotaExceededError,
  markFirestoreQuotaExhausted,
} from './firebase';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export { pdfjsLib };

const DB_NAME = 'think_positive_pdf_store';
const STORE_NAME = 'pdfs';
const MAX_PDF_BYTES = 100 * 1024 * 1024; // 100 MB
const FIRESTORE_PDF_CHUNK_BYTES = 700 * 1024; // 700 KB binary chunks (< 850 KB rule cap & 1 MB doc cap)
const SAFE_PDF_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

const inFlightPdfLoads = new Map<string, Promise<ArrayBuffer>>();

export function openPdfLoadingTask(buffer: ArrayBuffer) {
  return pdfjsLib.getDocument({
    data: new Uint8Array(buffer.slice(0)),
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
  });
}

function openPdfDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(STORE_NAME)) {
        idb.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function cachePdfLocally(pdfId: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const idb = await openPdfDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(bytes, pdfId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
  } catch {
    // IndexedDB caching is a best-effort resilience layer
  }
}

async function getLocalCachedPdf(pdfId: string): Promise<ArrayBuffer | null> {
  try {
    const idb = await openPdfDb();
    const result = await new Promise<ArrayBuffer | null>((resolve, reject) => {
      const tx = idb.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(pdfId);
      req.onsuccess = () =>
        resolve(req.result instanceof ArrayBuffer ? req.result : null);
      req.onerror = () => reject(req.error);
    });
    idb.close();
    return result;
  } catch {
    return null;
  }
}

async function removeLocalCachedPdf(pdfId: string): Promise<void> {
  try {
    const idb = await openPdfDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(pdfId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
  } catch {
    // Ignore local cleanup errors
  }
}

export async function persistPdfBufferToFirestore(
  pdfId: string,
  fileName: string,
  buffer: ArrayBuffer,
  onProgress?: (percent: number) => void
): Promise<void> {
  const user = auth.currentUser;
  if (!isAdminUser(user) || !user) {
    throw new Error('يجب تسجيل الدخول بحساب المشرف لحفظ الكتاب.');
  }
  if (!SAFE_PDF_ID_RE.test(pdfId)) {
    throw new Error('معرّف ملف PDF غير صالح.');
  }

  const totalBytes = buffer.byteLength;
  if (totalBytes <= 0 || totalBytes > MAX_PDF_BYTES) {
    throw new Error('حجم ملف PDF غير صالح.');
  }

  const metaRef = doc(db, 'pdfFiles', pdfId);
  const existingMeta = await getDoc(metaRef).catch(() => null);
  if (existingMeta && existingMeta.exists()) {
    onProgress?.(100);
    return;
  }

  if (isFirestoreWriteQuotaExhausted()) {
    throw new Error(
      'تم استهلاك الحصة اليومية للكتابة في قاعدة البيانات السحابية، تتجدد الحصة يومياً بعد منتصف الليل بتوقيت المحيط الهادئ.'
    );
  }

  const chunkCount = Math.max(
    1,
    Math.ceil(totalBytes / FIRESTORE_PDF_CHUNK_BYTES)
  );
  if (chunkCount > 200) {
    throw new Error('حجم ملف PDF يتجاوز الحد المسموح به للتخزين السحابي.');
  }

  try {
    await setDoc(metaRef, {
      pdfId,
      fileName: fileName.slice(0, 240),
      sizeBytes: totalBytes,
      chunkCount,
      ownerId: user.uid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markFirestoreQuotaExhausted(err);
      throw new Error(
        'تم استهلاك الحصة اليومية للكتابة في قاعدة البيانات السحابية، تتجدد الحصة يومياً بعد منتصف الليل بتوقيت المحيط الهادئ.'
      );
    }
    throw err;
  }

  const view = new Uint8Array(buffer);
  const CONCURRENCY = 4;
  let completedChunks = 0;

  for (let startIdx = 0; startIdx < chunkCount; startIdx += CONCURRENCY) {
    if (isFirestoreWriteQuotaExhausted()) {
      throw new Error(
        'تم إيقاف الرفع لتجاوز الحصة اليومية للكتابة في قاعدة البيانات.'
      );
    }
    const batchIndexes: number[] = [];
    for (
      let idx = startIdx;
      idx < Math.min(chunkCount, startIdx + CONCURRENCY);
      idx += 1
    ) {
      batchIndexes.push(idx);
    }

    await Promise.all(
      batchIndexes.map(async (chunkIndex) => {
        const byteStart = chunkIndex * FIRESTORE_PDF_CHUNK_BYTES;
        const byteEnd = Math.min(
          byteStart + FIRESTORE_PDF_CHUNK_BYTES,
          totalBytes
        );
        const slice = view.subarray(byteStart, byteEnd);
        try {
          await setDoc(
            doc(db, 'pdfFiles', pdfId, 'chunks', String(chunkIndex)),
            {
              pdfId,
              chunkIndex,
              data: Bytes.fromUint8Array(slice),
              ownerId: user.uid,
            }
          );
        } catch (err) {
          if (isQuotaExceededError(err)) {
            markFirestoreQuotaExhausted(err);
          }
          throw err;
        }
        completedChunks += 1;
        const progressPct = 10 + Math.round((completedChunks / chunkCount) * 88);
        onProgress?.(Math.min(98, progressPct));
      })
    );
  }
}

export interface UploadedPdfResult {
  pdfId: string;
  pdfFileName: string;
  pdfSizeBytes: number;
  totalPages: number;
}

export async function uploadBookPdf(
  file: File,
  onProgress?: (percent: number) => void
): Promise<UploadedPdfResult> {
  if (file.size === 0) {
    throw new Error('ملف PDF المحدد فارغ.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('حجم ملف PDF يتجاوز الحد الأقصى المسموح به (100 ميجابايت).');
  }
  if (!isAdminUser(auth.currentUser)) {
    throw new Error('يجب تسجيل الدخول بحساب المشرف لرفع الكتب.');
  }

  const buffer = await file.arrayBuffer();
  const headerBytes = new Uint8Array(buffer.slice(0, 5));
  const headerStr = String.fromCharCode(...headerBytes);
  if (headerStr !== '%PDF-') {
    throw new Error('الملف المختار ليس ملف PDF صالحاً.');
  }

  onProgress?.(5);

  let totalPages = 0;
  try {
    const loadingTask = openPdfLoadingTask(buffer);
    const pdfDoc = await loadingTask.promise;
    totalPages = pdfDoc.numPages;
    await loadingTask.destroy();
  } catch {
    totalPages = 0;
  }

  onProgress?.(10);

  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  const pdfId = `pdf_${Date.now()}_${randomPart}`;

  await persistPdfBufferToFirestore(pdfId, file.name, buffer, onProgress);
  await cachePdfLocally(pdfId, buffer);
  onProgress?.(100);

  return {
    pdfId,
    pdfFileName: file.name.slice(0, 240),
    pdfSizeBytes: buffer.byteLength || file.size,
    totalPages,
  };
}

async function fetchPdfBytesFromFirestore(
  pdfId: string
): Promise<ArrayBuffer | null> {
  if (!SAFE_PDF_ID_RE.test(pdfId)) return null;
  const metaSnap = await getDoc(doc(db, 'pdfFiles', pdfId));
  if (!metaSnap.exists()) {
    return null;
  }
  const meta = metaSnap.data() as {
    chunkCount?: number;
    sizeBytes?: number;
  };
  const chunkCount = Math.max(0, Number(meta.chunkCount || 0));
  if (chunkCount <= 0) return null;

  const chunkParts: Uint8Array[] = new Array(chunkCount);
  const CONCURRENCY = 6;
  let totalBytes = 0;

  for (let startIdx = 0; startIdx < chunkCount; startIdx += CONCURRENCY) {
    const endIdx = Math.min(chunkCount, startIdx + CONCURRENCY);
    const batchPromises: Promise<void>[] = [];
    for (let idx = startIdx; idx < endIdx; idx += 1) {
      batchPromises.push(
        getDoc(doc(db, 'pdfFiles', pdfId, 'chunks', String(idx))).then(
          (snap) => {
            if (!snap.exists()) {
              throw new Error('أحد أجزاء ملف الكتاب مفقود في السحابة.');
            }
            const chunkData = snap.data() as { data?: Bytes };
            if (!(chunkData.data instanceof Bytes)) {
              throw new Error('تنسيق جزء ملف PDF غير صالح.');
            }
            const u8 = chunkData.data.toUint8Array();
            chunkParts[idx] = u8;
            totalBytes += u8.byteLength;
          }
        )
      );
    }
    await Promise.all(batchPromises);
  }

  const combined = new Uint8Array(totalBytes);
  let writeOffset = 0;
  for (const part of chunkParts) {
    combined.set(part, writeOffset);
    writeOffset += part.byteLength;
  }
  return combined.buffer;
}

export async function loadBookPdfBytes(
  pdfId: string,
  _options?: { fileName?: string }
): Promise<ArrayBuffer> {
  const existing = inFlightPdfLoads.get(pdfId);
  if (existing) return existing;

  const loader = (async () => {
    // 1. Fast IndexedDB cache
    const cached = await getLocalCachedPdf(pdfId);
    if (cached) {
      return cached;
    }

    // 2. Primary persistent cloud storage (Firestore)
    const cloudBuffer = await fetchPdfBytesFromFirestore(pdfId).catch(
      () => null
    );
    if (cloudBuffer) {
      await cachePdfLocally(pdfId, cloudBuffer);
      return cloudBuffer;
    }

    // 3. Legacy container endpoint fallback
    const res = await fetch(`/api/pdfs/${encodeURIComponent(pdfId)}`).catch(
      () => null
    );
    if (res && res.ok) {
      const legacyBuffer = await res.arrayBuffer();
      await cachePdfLocally(pdfId, legacyBuffer);
      return legacyBuffer;
    }

    throw new Error(
      'ملف PDF غير موجود في السحابة بعد. يرجى من المشرف إعادة رفع ملف الكتاب مرة واحدة من تفاصيل الكتاب ليصبح متاحاً لجميع الأعضاء دائماً.'
    );
  })();

  inFlightPdfLoads.set(pdfId, loader);
  try {
    return await loader;
  } finally {
    inFlightPdfLoads.delete(pdfId);
  }
}

export async function syncAdminCachedPdfsToFirestore(
  books: Array<{ pdfId?: string; pdfFileName?: string }>
): Promise<void> {
  if (!isAdminUser(auth.currentUser) || isFirestoreWriteQuotaExhausted()) {
    return;
  }
  for (const b of books) {
    if (isFirestoreWriteQuotaExhausted()) break;
    const pdfId = b.pdfId;
    if (!pdfId || !SAFE_PDF_ID_RE.test(pdfId)) continue;
    const sessionKey = `checked_pdf_sync_${pdfId}`;
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(sessionKey) === '1') {
        continue;
      }
      const metaSnap = await getDoc(doc(db, 'pdfFiles', pdfId));
      if (metaSnap.exists()) {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(sessionKey, '1');
        }
        continue;
      }

      let buffer = await getLocalCachedPdf(pdfId);
      if (!buffer) {
        const res = await fetch(`/api/pdfs/${encodeURIComponent(pdfId)}`).catch(
          () => null
        );
        if (res && res.ok) {
          buffer = await res.arrayBuffer();
          await cachePdfLocally(pdfId, buffer);
        }
      }
      if (buffer && buffer.byteLength > 0) {
        await persistPdfBufferToFirestore(
          pdfId,
          b.pdfFileName || 'book.pdf',
          buffer
        );
      }
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(sessionKey, '1');
      }
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markFirestoreQuotaExhausted(err);
        break;
      }
      // Best-effort background sync
    }
  }
}

export async function deleteBookPdf(pdfId: string): Promise<void> {
  if (!pdfId) return;
  await removeLocalCachedPdf(pdfId);

  if (
    isAdminUser(auth.currentUser) &&
    SAFE_PDF_ID_RE.test(pdfId) &&
    !isFirestoreWriteQuotaExhausted()
  ) {
    try {
      const metaRef = doc(db, 'pdfFiles', pdfId);
      const metaSnap = await getDoc(metaRef);
      if (metaSnap.exists()) {
        const chunkCount = Math.max(
          0,
          Number((metaSnap.data() as { chunkCount?: number }).chunkCount || 0)
        );
        if (chunkCount > 0) {
          const BATCH_LIMIT = 400;
          for (let start = 0; start < chunkCount; start += BATCH_LIMIT) {
            const batch = writeBatch(db);
            const end = Math.min(chunkCount, start + BATCH_LIMIT);
            for (let idx = start; idx < end; idx += 1) {
              batch.delete(doc(db, 'pdfFiles', pdfId, 'chunks', String(idx)));
            }
            await batch.commit();
          }
        }
        await deleteDoc(metaRef);
      }
    } catch {
      // Non-fatal cleanup
    }
  }

  const token = await auth.currentUser?.getIdToken().catch(() => null);
  if (!token) return;
  await fetch(`/api/pdfs/${encodeURIComponent(pdfId)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  }).catch(() => undefined);
}

export function formatPdfSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
