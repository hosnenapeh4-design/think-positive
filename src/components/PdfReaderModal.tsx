import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Award,
  BookmarkPlus,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eraser,
  Globe,
  Highlighter,
  Maximize2,
  MessageSquare,
  Minimize2,
  Moon,
  Pause,
  PencilLine,
  Play,
  Quote,
  RefreshCw,
  Repeat,
  Send,
  Square,
  Sun,
  Upload,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  requestAdvisorStream,
  type PageContextPayload,
} from '../lib/advisorClient';
import {
  db,
  FIRESTORE_CONSOLE_UPGRADE_URL,
  FIRESTORE_PRICING_URL,
  formatFirestoreUiError,
  generateSafeDocId,
  isQuotaExceededError,
  logFirestoreError,
  OperationType,
  resetFirestoreQuotaFlag,
  retryFirestoreConnection,
} from '../lib/firebase';
import { translateHighlightColor, useLanguage } from '../lib/i18n';
import {
  loadBookPdfBytes,
  openPdfLoadingTask,
  pdfjsLib,
} from '../lib/pdfStorage';
import {
  isBrowserSpeechSupported,
  pauseBrowserSpeech,
  requestSpeechAudio,
  resumeBrowserSpeech,
  speakWithBrowserSpeech,
  stopBrowserSpeech,
  type TtsVoiceName,
} from '../lib/ttsClient';
import {
  HIGHLIGHT_COLOR_STYLES,
  type AdvisorIntent,
  type BookHighlightRecord,
  type BookProgressRecord,
  type BookRecord,
  type ChatMessage,
  type HighlightColor,
  type HighlightRect,
} from '../types';
import { FormattedAdvisorText } from './FormattedAdvisorText';

type ReaderTheme = 'warm' | 'light' | 'night';

const HIGHLIGHT_COLORS: HighlightColor[] = [
  'amber',
  'emerald',
  'sky',
  'rose',
  'violet',
];

const TTS_VOICE_OPTIONS_BY_LANG: Record<
  'ar' | 'en',
  { id: TtsVoiceName; label: string }[]
> = {
  ar: [
    { id: 'Kore', label: 'صوت واضح متزن (Kore)' },
    { id: 'Zephyr', label: 'صوت هادئ سلس (Zephyr)' },
    { id: 'Fenrir', label: 'صوت رجولي عميق (Fenrir)' },
    { id: 'Charon', label: 'صوت رصين (Charon)' },
    { id: 'Puck', label: 'صوت حيوي (Puck)' },
  ],
  en: [
    { id: 'Kore', label: 'Clear Balanced (Kore)' },
    { id: 'Zephyr', label: 'Calm Smooth (Zephyr)' },
    { id: 'Fenrir', label: 'Deep Warm (Fenrir)' },
    { id: 'Charon', label: 'Measured Calm (Charon)' },
    { id: 'Puck', label: 'Lively Clear (Puck)' },
  ],
};

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

interface SelectionDraft {
  pageNumber: number;
  selectedText: string;
  rects: HighlightRect[];
  imageBase64?: string;
  existingHighlightId?: string;
  activeColor?: HighlightColor;
}

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, val));
}

function parseRectsJson(raw: unknown): HighlightRect[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (r) =>
          r &&
          typeof r.x === 'number' &&
          typeof r.y === 'number' &&
          typeof r.w === 'number' &&
          typeof r.h === 'number'
      )
      .map((r) => ({
        x: clamp01(r.x),
        y: clamp01(r.y),
        w: clamp01(r.w),
        h: clamp01(r.h),
      }))
      .slice(0, 50);
  } catch {
    return [];
  }
}

function mergeNormalizedRects(rawRects: HighlightRect[]): HighlightRect[] {
  if (rawRects.length <= 1) return rawRects;
  const sorted = [...rawRects].sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: HighlightRect[] = [];

  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (
      last &&
      Math.abs(last.y - r.y) < 0.01 &&
      Math.abs(last.h - r.h) < 0.015 &&
      r.x <= last.x + last.w + 0.025
    ) {
      const minX = Math.min(last.x, r.x);
      const maxX = Math.max(last.x + last.w, r.x + r.w);
      const minY = Math.min(last.y, r.y);
      const maxY = Math.max(last.y + last.h, r.y + r.h);
      last.x = minX;
      last.y = minY;
      last.w = maxX - minX;
      last.h = maxY - minY;
    } else {
      merged.push({ ...r });
    }
  }

  return merged.slice(0, 45);
}

function computeBoundingBox(rects: HighlightRect[]): HighlightRect | null {
  if (rects.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return {
    x: clamp01(minX),
    y: clamp01(minY),
    w: clamp01(maxX - minX),
    h: clamp01(maxY - minY),
  };
}

function cropCanvasRegion(
  canvas: HTMLCanvasElement | null,
  rects: HighlightRect[]
): string | undefined {
  if (!canvas || canvas.width === 0 || canvas.height === 0) return undefined;
  const box = computeBoundingBox(rects);
  if (!box || box.w <= 0.005 || box.h <= 0.005) return undefined;

  const pad = 0.012;
  const sx = Math.max(0, Math.floor((box.x - pad) * canvas.width));
  const sy = Math.max(0, Math.floor((box.y - pad) * canvas.height));
  const sw = Math.min(
    canvas.width - sx,
    Math.max(16, Math.ceil((box.w + pad * 2) * canvas.width))
  );
  const sh = Math.min(
    canvas.height - sy,
    Math.max(16, Math.ceil((box.h + pad * 2) * canvas.height))
  );

  const scale = Math.min(1, 1100 / sw);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw * scale));
  out.height = Math.max(1, Math.round(sh * scale));
  const ctx = out.getContext('2d');
  if (!ctx) return undefined;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.88);
}

async function renderRegionCropFromPdf(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  rects: HighlightRect[]
): Promise<string | undefined> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = 1200 / Math.max(1, baseViewport.width);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return cropCanvasRegion(canvas, rects);
}

function rectsOverlap(a: HighlightRect, b: HighlightRect): boolean {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

interface PdfPageSlotProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  totalPages: number;
  targetWidth: number;
  defaultRatio: number;
  canvasFilter: string;
  scrollRoot: HTMLDivElement | null;
  pageHighlights: BookHighlightRecord[];
  activeHighlightId?: string;
  markMode: boolean;
  eraserMode: boolean;
  activeMarkColor: HighlightColor;
  onBecomeVisible: (pageNum: number) => void;
  registerSlotRef: (pageNum: number, el: HTMLDivElement | null) => void;
  onSelectionCaptured: (draft: SelectionDraft) => void;
  onRegionMarked: (draft: SelectionDraft) => void;
  onSelectHighlight: (
    highlight: BookHighlightRecord,
    cropImageBase64?: string
  ) => void;
  onEraseHighlightIds: (highlightIds: string[]) => void;
}

const PdfPageSlot: React.FC<PdfPageSlotProps> = ({
  pdfDoc,
  pageNumber,
  totalPages,
  targetWidth,
  defaultRatio,
  canvasFilter,
  scrollRoot,
  pageHighlights,
  activeHighlightId,
  markMode,
  eraserMode,
  activeMarkColor,
  onBecomeVisible,
  registerSlotRef,
  onSelectionCaptured,
  onRegionMarked,
  onSelectHighlight,
  onEraseHighlightIds,
}) => {
  const { lang } = useLanguage();
  const isEn = lang === 'en';
  const slotRef = useRef<HTMLDivElement | null>(null);
  const pageBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const textLayerTaskRef = useRef<{ cancel: () => void } | null>(null);

  const [inRenderWindow, setInRenderWindow] = useState(pageNumber <= 3);
  const [aspectRatio, setAspectRatio] = useState(defaultRatio);
  const [rendered, setRendered] = useState(false);

  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const [dragBox, setDragBox] = useState<HighlightRect | null>(null);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      slotRef.current = el;
      registerSlotRef(pageNumber, el);
    },
    [pageNumber, registerSlotRef]
  );

  // Broad observer to render pages well before scrolling into view
  useEffect(() => {
    const el = slotRef.current;
    if (!el) return;

    const renderObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInRenderWindow(entry.isIntersecting);
        }
      },
      {
        root: scrollRoot,
        rootMargin: '1600px 0px',
        threshold: 0,
      }
    );
    renderObserver.observe(el);

    const activeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            onBecomeVisible(pageNumber);
          }
        }
      },
      {
        root: scrollRoot,
        rootMargin: '-35% 0px -55% 0px',
        threshold: 0,
      }
    );
    activeObserver.observe(el);

    return () => {
      renderObserver.disconnect();
      activeObserver.disconnect();
    };
  }, [scrollRoot, pageNumber, onBecomeVisible]);

  // Render canvas + selectable TextLayer with strict cancellation
  useEffect(() => {
    let cancelled = false;

    const renderThisPage = async () => {
      if (!inRenderWindow || !canvasRef.current || targetWidth <= 0) {
        return;
      }

      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }
      if (textLayerTaskRef.current) {
        textLayerTaskRef.current.cancel();
        textLayerTaskRef.current = null;
      }

      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const pageRatio = baseViewport.height / baseViewport.width;
        setAspectRatio(pageRatio);

        const scale = targetWidth / baseViewport.width;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2.5);

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, viewport.width, viewport.height);

        const task = page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;
        setRendered(true);

        const textEl = textLayerRef.current;
        if (textEl) {
          textEl.innerHTML = '';
          textEl.style.setProperty('--total-scale-factor', String(scale));
          const textLayer = new pdfjsLib.TextLayer({
            textContentSource: page.streamTextContent(),
            container: textEl,
            viewport,
          });
          textLayerTaskRef.current = textLayer;
          await textLayer.render().catch(() => undefined);
        }
      } catch (err) {
        if (
          err &&
          typeof err === 'object' &&
          'name' in err &&
          err.name === 'RenderingCancelledException'
        ) {
          return;
        }
      }
    };

    renderThisPage();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }
      if (textLayerTaskRef.current) {
        textLayerTaskRef.current.cancel();
        textLayerTaskRef.current = null;
      }
    };
  }, [pdfDoc, pageNumber, targetWidth, inRenderWindow]);

  const checkNativeSelection = useCallback(() => {
    if (markMode || eraserMode) return;
    const textLayerEl = textLayerRef.current;
    const boxEl = pageBoxRef.current;
    if (!textLayerEl || !boxEl) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

    const range = sel.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) return;

    const rawText = sel.toString().replace(/\s+/g, ' ').trim();
    if (!rawText) return;

    const boxRect = boxEl.getBoundingClientRect();
    if (boxRect.width <= 0 || boxRect.height <= 0) return;

    const clientRects = Array.from(range.getClientRects())
      .filter((r) => r.width >= 2 && r.height >= 4)
      .map((r) => ({
        x: clamp01((r.left - boxRect.left) / boxRect.width),
        y: clamp01((r.top - boxRect.top) / boxRect.height),
        w: clamp01(r.width / boxRect.width),
        h: clamp01(r.height / boxRect.height),
      }))
      .filter((r) => r.w > 0.002 && r.h > 0.002);

    const rects = mergeNormalizedRects(clientRects);
    if (rects.length === 0) return;

    const imageBase64 = cropCanvasRegion(canvasRef.current, rects);
    onSelectionCaptured({
      pageNumber,
      selectedText: rawText.slice(0, 3800),
      rects,
      imageBase64,
    });
  }, [markMode, eraserMode, pageNumber, onSelectionCaptured]);

  const handlePageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (markMode || eraserMode || pageHighlights.length === 0) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

    const boxEl = pageBoxRef.current;
    if (!boxEl) return;
    const rect = boxEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;

    const hit = pageHighlights.find((h) =>
      h.rects.some(
        (r) => nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h
      )
    );
    if (hit) {
      const crop = cropCanvasRegion(canvasRef.current, hit.rects);
      onSelectHighlight(hit, crop);
    }
  };

  // Freehand / Scanned-Page Box Highlight & Eraser Handlers
  const toNormalizedPoint = (clientX: number, clientY: number) => {
    const boxEl = pageBoxRef.current;
    if (!boxEl) return { x: 0, y: 0 };
    const rect = boxEl.getBoundingClientRect();
    return {
      x: clamp01((clientX - rect.left) / Math.max(1, rect.width)),
      y: clamp01((clientY - rect.top) / Math.max(1, rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!markMode && !eraserMode) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toNormalizedPoint(e.clientX, e.clientY);
    dragStartRef.current = pt;
    setDragBox({ x: pt.x, y: pt.y, w: 0, h: 0 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((!markMode && !eraserMode) || !dragStartRef.current) return;
    const pt = toNormalizedPoint(e.clientX, e.clientY);
    const start = dragStartRef.current;
    setDragBox({
      x: Math.min(start.x, pt.x),
      y: Math.min(start.y, pt.y),
      w: Math.abs(pt.x - start.x),
      h: Math.abs(pt.y - start.y),
    });
  };

  const extractTextInsideRect = (box: HighlightRect): string => {
    const textLayerEl = textLayerRef.current;
    const pageEl = pageBoxRef.current;
    if (!textLayerEl || !pageEl) return '';
    const pageRect = pageEl.getBoundingClientRect();
    if (pageRect.width <= 0 || pageRect.height <= 0) return '';

    const spans = Array.from(textLayerEl.querySelectorAll('span'));
    const collected: string[] = [];

    for (const span of spans) {
      const text = span.textContent?.trim();
      if (!text) continue;
      const sr = span.getBoundingClientRect();
      const cx = (sr.left + sr.width / 2 - pageRect.left) / pageRect.width;
      const cy = (sr.top + sr.height / 2 - pageRect.top) / pageRect.height;
      if (
        cx >= box.x &&
        cx <= box.x + box.w &&
        cy >= box.y &&
        cy <= box.y + box.h
      ) {
        collected.push(text);
      }
    }

    return collected.join(' ').replace(/\s+/g, ' ').trim().slice(0, 3800);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((!markMode && !eraserMode) || !dragStartRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture already released
    }
    const start = dragStartRef.current;
    const end = toNormalizedPoint(e.clientX, e.clientY);
    dragStartRef.current = null;
    setDragBox(null);

    const finalBox: HighlightRect = {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(end.x - start.x),
      h: Math.abs(end.y - start.y),
    };

    if (eraserMode) {
      // Tap-to-erase or drag-box-to-erase all overlapping highlights on this page
      const isTap = finalBox.w < 0.012 && finalBox.h < 0.012;
      const hitIds = pageHighlights
        .filter((hl) =>
          hl.rects.some((r) =>
            isTap
              ? end.x >= r.x - 0.008 &&
                end.x <= r.x + r.w + 0.008 &&
                end.y >= r.y - 0.008 &&
                end.y <= r.y + r.h + 0.008
              : rectsOverlap(r, finalBox)
          )
        )
        .map((hl) => hl.id);
      if (hitIds.length > 0) {
        onEraseHighlightIds(hitIds);
      }
      return;
    }

    if (finalBox.w < 0.018 || finalBox.h < 0.01) return;

    const extracted = extractTextInsideRect(finalBox);
    const crop = cropCanvasRegion(canvasRef.current, [finalBox]);
    onRegionMarked({
      pageNumber,
      selectedText: extracted,
      rects: [finalBox],
      imageBase64: crop,
      activeColor: activeMarkColor,
    });
  };

  const estimatedHeight = Math.round(targetWidth * aspectRatio);

  return (
    <div
      ref={setRefs}
      data-page-number={pageNumber}
      className="flex flex-col items-center gap-2 shrink-0"
    >
      <div
        ref={pageBoxRef}
        dir="ltr"
        onMouseUp={() => {
          window.setTimeout(checkNativeSelection, 10);
        }}
        onTouchEnd={() => {
          window.setTimeout(checkNativeSelection, 140);
        }}
        onClick={handlePageClick}
        style={{
          width: `${Math.floor(targetWidth)}px`,
          minHeight: `${estimatedHeight}px`,
        }}
        className="relative bg-white shadow-lg flex items-center justify-center overflow-hidden"
      >
        {inRenderWindow ? (
          <>
            <canvas
              ref={canvasRef}
              style={{ filter: canvasFilter }}
              className="block bg-white"
            />

            {/* Saved Multi-Color Highlights Layer */}
            <div className="absolute inset-0 z-[1] pointer-events-none">
              {pageHighlights.map((hl) => {
                const style =
                  HIGHLIGHT_COLOR_STYLES[hl.color] || HIGHLIGHT_COLOR_STYLES.amber;
                const isSelected = activeHighlightId === hl.id;
                return hl.rects.map((r, rIdx) => (
                  <div
                    key={`${hl.id}-${rIdx}`}
                    style={{
                      left: `${r.x * 100}%`,
                      top: `${r.y * 100}%`,
                      width: `${r.w * 100}%`,
                      height: `${r.h * 100}%`,
                    }}
                    className={`absolute ${style.overlay} ${
                      eraserMode
                        ? 'ring-1 ring-inset ring-red-600/75'
                        : isSelected
                          ? `ring-2 ring-inset ${style.border}`
                          : ''
                    }`}
                  />
                ));
              })}
            </div>

            {/* Selectable PDF TextLayer */}
            <div ref={textLayerRef} className="textLayer" />

            {/* Freehand Box Highlight & Eraser Overlay */}
            {(markMode || eraserMode) && (
              <div
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={() => {
                  dragStartRef.current = null;
                  setDragBox(null);
                }}
                className="absolute inset-0 z-[5] cursor-crosshair touch-none"
              >
                {dragBox && (
                  <div
                    style={{
                      left: `${dragBox.x * 100}%`,
                      top: `${dragBox.y * 100}%`,
                      width: `${dragBox.w * 100}%`,
                      height: `${dragBox.h * 100}%`,
                    }}
                    className={
                      eraserMode
                        ? 'absolute border-2 border-red-700 bg-red-500/20'
                        : `absolute border-2 ${HIGHLIGHT_COLOR_STYLES[activeMarkColor].overlay} ${HIGHLIGHT_COLOR_STYLES[activeMarkColor].border}`
                    }
                  />
                )}
              </div>
            )}

            {!rendered && (
              <div className="absolute inset-0 z-10 flex items-center justify-center text-xs text-stone-400">
                {isEn
                  ? `Rendering page ${pageNumber}...`
                  : `جاري رسم صفحة ${pageNumber}...`}
              </div>
            )}
          </>
        ) : (
          <div className="text-xs text-stone-400 tabular-nums">
            {isEn ? `Page ${pageNumber}` : `صفحة ${pageNumber}`}
          </div>
        )}
      </div>

      <p className="text-[11px] opacity-55 tabular-nums">
        {isEn
          ? `Page ${pageNumber} of ${totalPages}`
          : `صفحة ${pageNumber} من ${totalPages}`}
      </p>
    </div>
  );
};

interface PdfReaderModalProps {
  book: BookRecord | null;
  allBooks: BookRecord[];
  userId: string | null;
  canModify: boolean;
  canSaveInsights: boolean;
  userBookProgress?: BookProgressRecord | null;
  hasOpenExam?: boolean;
  onClose: () => void;
  onSaveProgress: (
    bookId: string,
    page: number,
    totalPages: number
  ) => Promise<void>;
  onSaveUserProgress?: (
    bookId: string,
    page: number,
    totalPages: number,
    completed: boolean
  ) => Promise<void>;
  onOpenBookContest?: (book: BookRecord) => void;
  onSaveInsight: (
    bookTitle: string,
    passage: string,
    explanation: string
  ) => Promise<void>;
  onAttachPdf?: (book: BookRecord, file: File) => Promise<void>;
}

export const PdfReaderModal: React.FC<PdfReaderModalProps> = ({
  book,
  allBooks,
  userId,
  canModify,
  canSaveInsights,
  userBookProgress,
  hasOpenExam,
  onClose,
  onSaveProgress,
  onSaveUserProgress,
  onOpenBookContest,
  onSaveInsight,
  onAttachPdf,
}) => {
  const { lang, dir, toggleLang } = useLanguage();
  const isEn = lang === 'en';
  const isEnRef = useRef(isEn);
  isEnRef.current = isEn;
  const ttsVoiceOptions = TTS_VOICE_OPTIONS_BY_LANG[lang];

  const modalRootRef = useRef<HTMLDivElement | null>(null);
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
  const slotRefsMap = useRef<Map<number, HTMLDivElement>>(new Map());

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfRetryNonce, setPdfRetryNonce] = useState(0);

  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [pageInput, setPageInput] = useState('1');
  const [defaultRatio, setDefaultRatio] = useState(1.414);

  const [viewportWidth, setViewportWidth] = useState(1000);
  const [fitMode, setFitMode] = useState<'width' | 'manual'>('width');
  const [zoomScale, setZoomScale] = useState(1.0);
  const [readerTheme, setReaderTheme] = useState<ReaderTheme>('warm');
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Highlighting state
  const [highlights, setHighlights] = useState<BookHighlightRecord[]>([]);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [highlightColorFilter, setHighlightColorFilter] = useState<
    HighlightColor | 'all'
  >('all');
  const [markMode, setMarkMode] = useState(false);
  const [eraserMode, setEraserMode] = useState(false);
  const [confirmClearPage, setConfirmClearPage] = useState<number | null>(null);
  const [activeMarkColor, setActiveMarkColor] =
    useState<HighlightColor>('amber');
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(
    null
  );
  const [savingHighlight, setSavingHighlight] = useState(false);
  const [highlightError, setHighlightError] = useState<string | null>(null);
  const [highlightErrorIsQuota, setHighlightErrorIsQuota] = useState(false);
  const [highlightRetryNonce, setHighlightRetryNonce] = useState(0);
  const [retryingHighlights, setRetryingHighlights] = useState(false);
  const lastHighlightRetryRef = useRef<(() => Promise<unknown>) | null>(null);

  // Audio Read-Aloud (TTS + Device Speech Fallback) state
  const [voiceName, setVoiceName] = useState<TtsVoiceName>('Kore');
  const [playbackRate, setPlaybackRate] = useState<0.85 | 1 | 1.15 | 1.25>(1);
  const [autoAdvancePages, setAutoAdvancePages] = useState(true);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [audioState, setAudioState] = useState<{
    mode: 'audio' | 'browser';
    audioUrl: string;
    readText: string;
    pageNumber: number;
    isPageReading: boolean;
    revoke: () => void;
  } | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [browserPaused, setBrowserPaused] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsRequestIdRef = useRef(0);
  const primingAudioRef = useRef(false);
  const audioStateRef = useRef(audioState);
  audioStateRef.current = audioState;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const autoAdvanceRef = useRef(autoAdvancePages);
  autoAdvanceRef.current = autoAdvancePages;
  const startedAudioUrlRef = useRef<string | null>(null);
  const listenPageFnRef = useRef<(pageNum: number) => void>(() => {});
  const lastAudioRetryRef = useRef<(() => Promise<void> | void) | null>(null);

  // Reader Advisor state
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorMessages, setAdvisorMessages] = useState<ChatMessage[]>([]);
  const [advisorInput, setAdvisorInput] = useState('');
  const [advisorStreaming, setAdvisorStreaming] = useState(false);
  const [advisorError, setAdvisorError] = useState<string | null>(null);
  const [advisorErrorIsQuota, setAdvisorErrorIsQuota] = useState(false);
  const [retryingAdvisor, setRetryingAdvisor] = useState(false);
  const [savedMsgIds, setSavedMsgIds] = useState<Record<string, boolean>>({});
  const [extractingPage, setExtractingPage] = useState(false);

  const progressTimerRef = useRef<number | null>(null);
  const lastSavedProgressKeyRef = useRef<string>('');
  const initialJumpDoneRef = useRef(false);
  const advisorScrollRef = useRef<HTMLDivElement | null>(null);
  const advisorAbortRef = useRef<AbortController | null>(null);
  const lastAdvisorRetryRef = useRef<(() => Promise<void>) | null>(null);

  const registerSlotRef = useCallback(
    (pageNum: number, el: HTMLDivElement | null) => {
      if (el) {
        slotRefsMap.current.set(pageNum, el);
      } else {
        slotRefsMap.current.delete(pageNum);
      }
    },
    []
  );

  // Track viewport width responsively
  useEffect(() => {
    if (!viewportEl) return;
    const updateWidth = () => {
      setViewportWidth(viewportEl.clientWidth);
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(viewportEl);
    return () => observer.disconnect();
  }, [viewportEl, advisorOpen, highlightsOpen]);

  // Load personal colored highlights for this book
  useEffect(() => {
    if (!book?.id || !userId) {
      setHighlights([]);
      return;
    }

    const highlightsPath = 'bookHighlights';
    const q = query(
      collection(db, highlightsPath),
      where('ownerId', '==', userId),
      limit(300)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: BookHighlightRecord[] = [];
        for (const d of snap.docs) {
          const data = d.data();
          if (String(data.bookId || '') !== book.id) continue;
          const color: HighlightColor =
            data.color === 'amber' ||
            data.color === 'emerald' ||
            data.color === 'sky' ||
            data.color === 'rose' ||
            data.color === 'violet'
              ? data.color
              : 'amber';
          list.push({
            id: d.id,
            ownerId: String(data.ownerId || userId),
            bookId: String(data.bookId || book.id),
            bookTitle: String(data.bookTitle || book.title),
            pageNumber: Number(data.pageNumber || 1),
            color,
            selectedText:
              typeof data.selectedText === 'string' ? data.selectedText : '',
            rects: parseRectsJson(data.rectsJson),
            note: typeof data.note === 'string' ? data.note : '',
            createdAt: data.createdAt,
          });
        }
        list.sort((a, b) => a.pageNumber - b.pageNumber);
        setHighlights(list);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, highlightsPath);
        setHighlightErrorIsQuota(isQuotaExceededError(error));
        setHighlightError(
          formatFirestoreUiError(
            error,
            isEnRef.current,
            isEnRef.current
              ? 'Could not load saved highlights.'
              : 'تعذر تحميل التحديدات المحفوظة.'
          )
        );
      }
    );

    return unsub;
  }, [book?.id, book?.title, userId, highlightRetryNonce]);

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, BookHighlightRecord[]>();
    for (const hl of highlights) {
      const arr = map.get(hl.pageNumber);
      if (arr) {
        arr.push(hl);
      } else {
        map.set(hl.pageNumber, [hl]);
      }
    }
    return map;
  }, [highlights]);

  const filteredHighlights = useMemo(() => {
    if (highlightColorFilter === 'all') return highlights;
    return highlights.filter((h) => h.color === highlightColorFilter);
  }, [highlights, highlightColorFilter]);

  const unlockAudioForGesture = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    try {
      primingAudioRef.current = true;
      el.muted = true;
      el.src = SILENT_WAV_DATA_URI;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (primingAudioRef.current) {
              el.pause();
              el.muted = false;
              primingAudioRef.current = false;
            }
          })
          .catch(() => {
            el.muted = false;
            primingAudioRef.current = false;
          });
      } else {
        el.muted = false;
        primingAudioRef.current = false;
      }
    } catch {
      el.muted = false;
      primingAudioRef.current = false;
    }
  }, []);

  const stopAndClearAudio = useCallback(() => {
    ttsRequestIdRef.current += 1;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    primingAudioRef.current = false;
    startedAudioUrlRef.current = null;
    stopBrowserSpeech();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.muted = false;
      audioRef.current.removeAttribute('src');
    }
    setIsPlaying(false);
    setBrowserPaused(false);
    setAutoplayBlocked(false);
    setAudioLoading(false);
    setAudioError(null);
    setAudioState((prev) => {
      prev?.revoke();
      return null;
    });
  }, []);

  // Load full PDF document
  useEffect(() => {
    let cancelled = false;
    let activeTask: ReturnType<typeof openPdfLoadingTask> | null = null;
    initialJumpDoneRef.current = false;
    setSelectionDraft(null);
    setHighlightError(null);
    setHighlightErrorIsQuota(false);
    lastHighlightRetryRef.current = null;
    lastAudioRetryRef.current = null;
    lastAdvisorRetryRef.current = null;
    stopAndClearAudio();

    if (!book || !book.pdfId) {
      setPdfDoc(null);
      setTotalPages(0);
      setPdfError(null);
      return;
    }

    const startLoad = async () => {
      setLoadingPdf(true);
      setPdfError(null);
      setAdvisorMessages([]);
      setAdvisorError(null);
      setAdvisorErrorIsQuota(false);

      try {
        const buffer = await loadBookPdfBytes(book.pdfId!, {
          fileName: book.pdfFileName,
        });
        if (cancelled) return;

        const loadingTask = openPdfLoadingTask(buffer);
        activeTask = loadingTask;
        const loadedDoc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }

        const firstPage = await loadedDoc.getPage(1);
        const vp = firstPage.getViewport({ scale: 1 });
        if (vp.width > 0 && vp.height > 0) {
          setDefaultRatio(vp.height / vp.width);
        }

        const total = loadedDoc.numPages;
        const preferredPage =
          userBookProgress?.bookId === book.id && userBookProgress.lastReadPage
            ? userBookProgress.lastReadPage
            : book.lastReadPage;
        const initialPage =
          preferredPage &&
          preferredPage >= 1 &&
          preferredPage <= total
            ? preferredPage
            : 1;

        setPdfDoc(loadedDoc);
        setTotalPages(total);
        setCurrentPage(initialPage);
        setPageInput(String(initialPage));
      } catch (err) {
        if (!cancelled) {
          setPdfError(
            err instanceof Error
              ? err.message
              : isEn
                ? 'Unable to open PDF file.'
                : 'تعذر فتح ملف الكتاب PDF.'
          );
        }
      } finally {
        if (!cancelled) setLoadingPdf(false);
      }
    };

    startLoad();

    return () => {
      cancelled = true;
      advisorAbortRef.current?.abort();
      stopAndClearAudio();
      if (activeTask) {
        activeTask.destroy().catch(() => undefined);
      }
    };
  }, [book?.id, book?.pdfId, pdfRetryNonce, stopAndClearAudio]);

  // Apply playbackRate changes without interrupting or restarting current playback
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Load and start playback cleanly whenever a new audio clip arrives
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !audioState || audioState.mode !== 'audio' || !audioState.audioUrl) {
      return;
    }
    primingAudioRef.current = false;
    startedAudioUrlRef.current = audioState.audioUrl;
    setAutoplayBlocked(false);
    el.muted = false;
    el.src = audioState.audioUrl;
    el.playbackRate = playbackRateRef.current;
    el.load();
    const playPromise = el.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.catch(() => {
        setAutoplayBlocked(true);
      });
    }
  }, [audioState]);

  useEffect(() => {
    if (advisorScrollRef.current) {
      advisorScrollRef.current.scrollTop = advisorScrollRef.current.scrollHeight;
    }
  }, [advisorMessages, advisorStreaming]);

  // Jump to saved lastReadPage once after slots mount
  useEffect(() => {
    if (!pdfDoc || totalPages <= 0 || initialJumpDoneRef.current) return;
    initialJumpDoneRef.current = true;

    if (currentPage > 1) {
      window.setTimeout(() => {
        const target = slotRefsMap.current.get(currentPage);
        target?.scrollIntoView({ behavior: 'auto', block: 'start' });
      }, 80);
    }
  }, [pdfDoc, totalPages, currentPage]);

  const isCompletedBook = Boolean(
    userBookProgress?.completed ||
      (totalPages > 0 && currentPage >= totalPages)
  );

  // Save reading progress to Firestore (debounced & deduplicated) for user progress & Admin book default
  useEffect(() => {
    if (!book || totalPages <= 0) return;
    const initialKnownPage = Math.max(
      1,
      Number(userBookProgress?.lastReadPage || book.lastReadPage || 1)
    );
    const initialKnownTotal = Math.max(
      0,
      Number(userBookProgress?.totalPages || book.totalPages || 0)
    );
    const progressKey = `${book.id}:${currentPage}:${totalPages}`;
    if (
      currentPage === initialKnownPage &&
      totalPages === initialKnownTotal &&
      !lastSavedProgressKeyRef.current
    ) {
      lastSavedProgressKeyRef.current = progressKey;
      return;
    }
    if (lastSavedProgressKeyRef.current === progressKey) return;

    if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
    progressTimerRef.current = window.setTimeout(() => {
      lastSavedProgressKeyRef.current = progressKey;
      if (canModify && !book.totalPages && totalPages > 0) {
        onSaveProgress(book.id, currentPage, totalPages).catch(() => undefined);
      }
      if (userId && onSaveUserProgress) {
        const autoCompleted = Boolean(
          userBookProgress?.completed || currentPage >= totalPages
        );
        onSaveUserProgress(
          book.id,
          currentPage,
          totalPages,
          autoCompleted
        ).catch(() => undefined);
      }
    }, 12000);
    return () => {
      if (progressTimerRef.current) window.clearTimeout(progressTimerRef.current);
    };
  }, [
    book,
    canModify,
    userId,
    currentPage,
    totalPages,
    userBookProgress?.completed,
    userBookProgress?.lastReadPage,
    userBookProgress?.totalPages,
    onSaveProgress,
    onSaveUserProgress,
  ]);

  const handleBecomeVisible = useCallback((pageNum: number) => {
    setCurrentPage(pageNum);
    setPageInput(String(pageNum));
  }, []);

  const scrollToPage = useCallback(
    (target: number) => {
      if (totalPages <= 0) return;
      const clamped = Math.max(1, Math.min(totalPages, target));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      const el = slotRefsMap.current.get(clamped);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [totalPages]
  );

  // Escape & Page navigation keyboard shortcuts
  useEffect(() => {
    if (!book) return;
    const handleKey = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        scrollToPage(currentPage + 1);
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        scrollToPage(currentPage - 1);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [book, currentPage, scrollToPage, onClose]);

  const toggleFullscreen = async () => {
    try {
      const docWithWebkit = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const activeEl =
        document.fullscreenElement || docWithWebkit.webkitFullscreenElement || null;
      if (!activeEl && modalRootRef.current) {
        const target = modalRootRef.current as HTMLDivElement & {
          webkitRequestFullscreen?: () => Promise<void> | void;
        };
        if (typeof target.requestFullscreen === 'function') {
          await target.requestFullscreen();
          setIsFullscreen(true);
        } else if (typeof target.webkitRequestFullscreen === 'function') {
          await target.webkitRequestFullscreen();
          setIsFullscreen(true);
        }
      } else if (activeEl) {
        if (typeof document.exitFullscreen === 'function') {
          await document.exitFullscreen();
        } else if (typeof docWithWebkit.webkitExitFullscreen === 'function') {
          await docWithWebkit.webkitExitFullscreen();
        }
        setIsFullscreen(false);
      }
    } catch {
      setIsFullscreen(false);
    }
  };

  // Save or update multi-color highlight in Firestore
  const saveHighlightColor = async (
    draft: SelectionDraft,
    color: HighlightColor
  ): Promise<string | undefined> => {
    if (!book || !userId || savingHighlight) return undefined;
    setSavingHighlight(true);
    setHighlightError(null);
    setHighlightErrorIsQuota(false);

    try {
      if (draft.existingHighlightId) {
        const hlPath = `bookHighlights/${draft.existingHighlightId}`;
        try {
          await updateDoc(doc(db, 'bookHighlights', draft.existingHighlightId), {
            color,
            note: '',
            selectedText: draft.selectedText.slice(0, 4000),
          });
          resetFirestoreQuotaFlag();
          lastHighlightRetryRef.current = null;
          setSelectionDraft((prev) =>
            prev ? { ...prev, activeColor: color } : null
          );
          return draft.existingHighlightId;
        } catch (error) {
          logFirestoreError(error, OperationType.UPDATE, hlPath);
          lastHighlightRetryRef.current = () => saveHighlightColor(draft, color);
          setHighlightErrorIsQuota(isQuotaExceededError(error));
          setHighlightError(
            formatFirestoreUiError(
              error,
              isEn,
              isEn
                ? 'Could not update highlight color.'
                : 'تعذر تحديث لون التحديد.'
            )
          );
          return undefined;
        }
      } else {
        const hlId = generateSafeDocId('hl');
        const hlPath = `bookHighlights/${hlId}`;
        const safeRectsJson = JSON.stringify(draft.rects.slice(0, 45)).slice(
          0,
          4000
        );
        try {
          await setDoc(doc(db, 'bookHighlights', hlId), {
            ownerId: userId,
            bookId: book.id,
            bookTitle: book.title.slice(0, 160),
            pageNumber: Math.max(1, Math.round(draft.pageNumber)),
            color,
            selectedText: draft.selectedText.slice(0, 4000),
            rectsJson: safeRectsJson.length >= 2 ? safeRectsJson : '[]',
            note: '',
            createdAt: serverTimestamp(),
          });
          resetFirestoreQuotaFlag();
          lastHighlightRetryRef.current = null;
          window.getSelection()?.removeAllRanges();
          setSelectionDraft({
            ...draft,
            existingHighlightId: hlId,
            activeColor: color,
          });
          return hlId;
        } catch (error) {
          logFirestoreError(error, OperationType.CREATE, hlPath);
          lastHighlightRetryRef.current = () => saveHighlightColor(draft, color);
          setHighlightErrorIsQuota(isQuotaExceededError(error));
          setHighlightError(
            formatFirestoreUiError(
              error,
              isEn,
              isEn
                ? 'Could not save color highlight.'
                : 'تعذر حفظ التحديد الملون.'
            )
          );
          return undefined;
        }
      }
    } finally {
      setSavingHighlight(false);
    }
  };

  const handleRegionMarked = async (draft: SelectionDraft) => {
    const color = draft.activeColor || activeMarkColor;
    setSelectionDraft(draft);
    if (userId) {
      await saveHighlightColor(draft, color);
    }
  };

  const handleDeleteHighlight = async (highlightId: string) => {
    if (!userId) return;
    setHighlightError(null);
    setHighlightErrorIsQuota(false);
    const hlPath = `bookHighlights/${highlightId}`;
    try {
      await deleteDoc(doc(db, 'bookHighlights', highlightId));
      resetFirestoreQuotaFlag();
      lastHighlightRetryRef.current = null;
      setSelectionDraft((prev) =>
        prev?.existingHighlightId === highlightId ? null : prev
      );
    } catch (error) {
      logFirestoreError(error, OperationType.DELETE, hlPath);
      lastHighlightRetryRef.current = () => handleDeleteHighlight(highlightId);
      setHighlightErrorIsQuota(isQuotaExceededError(error));
      setHighlightError(
        formatFirestoreUiError(
          error,
          isEn,
          isEn ? 'Could not delete highlight.' : 'تعذر حذف التحديد.'
        )
      );
    }
  };

  const handleEraseHighlightIds = async (highlightIds: string[]) => {
    if (!userId || highlightIds.length === 0) return;
    setHighlightError(null);
    setHighlightErrorIsQuota(false);
    let firstError: unknown = null;
    const results = await Promise.all(
      highlightIds.map((id) =>
        deleteDoc(doc(db, 'bookHighlights', id))
          .then(() => true)
          .catch((error) => {
            logFirestoreError(
              error,
              OperationType.DELETE,
              `bookHighlights/${id}`
            );
            if (!firstError) firstError = error;
            return false;
          })
      )
    );
    if (firstError) {
      const remaining = highlightIds.filter((_, idx) => !results[idx]);
      lastHighlightRetryRef.current = () => handleEraseHighlightIds(remaining);
      setHighlightErrorIsQuota(isQuotaExceededError(firstError));
      setHighlightError(
        formatFirestoreUiError(
          firstError,
          isEn,
          isEn ? 'Could not delete highlight.' : 'تعذر حذف التحديد.'
        )
      );
    } else {
      resetFirestoreQuotaFlag();
      lastHighlightRetryRef.current = null;
    }
    setSelectionDraft((prev) =>
      prev?.existingHighlightId &&
      highlightIds.includes(prev.existingHighlightId) &&
      !firstError
        ? null
        : prev
    );
  };

  const handleRetryHighlights = async () => {
    setRetryingHighlights(true);
    try {
      const conn = await retryFirestoreConnection(isEn);
      if (lastHighlightRetryRef.current) {
        await lastHighlightRetryRef.current();
      } else {
        setHighlightError(conn.ok ? null : conn.message || null);
        setHighlightErrorIsQuota(Boolean(conn.isQuota));
      }
      setHighlightRetryNonce((n) => n + 1);
    } finally {
      setRetryingHighlights(false);
    }
  };

  const extractTextFromPdfPage = useCallback(
    async (pageNum: number): Promise<string> => {
      if (!pdfDoc) return '';
      try {
        const page = await pdfDoc.getPage(pageNum);
        const textContent = await page.getTextContent();
        return textContent.items
          .map((item) => ('str' in item ? item.str : ''))
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 6000);
      } catch {
        return '';
      }
    },
    [pdfDoc]
  );

  const handleClipEnded = useCallback(
    (finishedState: {
      pageNumber: number;
      isPageReading: boolean;
    } | null) => {
      setIsPlaying(false);
      setBrowserPaused(false);
      if (
        finishedState?.isPageReading &&
        autoAdvanceRef.current &&
        pdfDoc &&
        finishedState.pageNumber < totalPages
      ) {
        const nextPage = finishedState.pageNumber + 1;
        setCurrentPage(nextPage);
        setPageInput(String(nextPage));
        const nextEl = slotRefsMap.current.get(nextPage);
        nextEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        window.setTimeout(() => {
          listenPageFnRef.current(nextPage);
        }, 260);
      }
    },
    [pdfDoc, totalPages]
  );

  const startDeviceSpeechFallback = useCallback(
    (
      textToSpeak: string,
      pageNumber: number,
      isPageReading: boolean,
      reqId: number
    ): boolean => {
      const clean = textToSpeak.trim();
      if (!clean || !isBrowserSpeechSupported()) return false;
      const started = speakWithBrowserSpeech({
        text: clean,
        rate: playbackRateRef.current,
        onStart: () => {
          if (reqId !== ttsRequestIdRef.current) return;
          setIsPlaying(true);
          setBrowserPaused(false);
          setAudioLoading(false);
        },
        onEnd: () => {
          if (reqId !== ttsRequestIdRef.current) return;
          handleClipEnded({ pageNumber, isPageReading });
        },
        onError: (msg) => {
          if (reqId !== ttsRequestIdRef.current) return;
          setIsPlaying(false);
          setAudioLoading(false);
          setAudioError(msg);
        },
      });

      if (started) {
        setAudioState({
          mode: 'browser',
          audioUrl: '',
          readText: clean,
          pageNumber,
          isPageReading,
          revoke: () => stopBrowserSpeech(),
        });
        setIsPlaying(true);
        setBrowserPaused(false);
        setAudioLoading(false);
      }
      return started;
    },
    [handleClipEnded]
  );

  // Listen-to-selection audio handler (unlocks audio synchronously on click, then fetches TTS with device speech fallback)
  const handleListen = async (opts: {
    text?: string;
    imageBase64?: string;
    pageNumber: number;
    rects?: HighlightRect[];
    overrideVoice?: TtsVoiceName;
  }) => {
    const cleanText = (opts.text || '').trim();
    let imagePayload = opts.imageBase64;

    if (!cleanText && !imagePayload && !(pdfDoc && opts.rects?.length)) {
      setAudioError(
        isEn
          ? 'Please select text or draw a box around the passage to listen.'
          : 'يرجى تحديد نص أو رسم مربع حول الفقرة المطلوب سماعها.'
      );
      return;
    }

    stopBrowserSpeech();
    unlockAudioForGesture();

    ttsRequestIdRef.current += 1;
    const reqId = ttsRequestIdRef.current;
    ttsAbortRef.current?.abort();
    const controller = new AbortController();
    ttsAbortRef.current = controller;

    startedAudioUrlRef.current = null;
    lastAudioRetryRef.current = () => handleListen(opts);
    setIsPlaying(false);
    setBrowserPaused(false);
    setAutoplayBlocked(false);
    setAudioError(null);
    setAudioLoading(true);
    setAudioState((prev) => {
      prev?.revoke();
      return null;
    });

    try {
      if (!imagePayload && pdfDoc && opts.rects?.length) {
        try {
          imagePayload = await renderRegionCropFromPdf(
            pdfDoc,
            opts.pageNumber,
            opts.rects
          );
        } catch {
          // Fallback to cleanText
        }
      }

      if (reqId !== ttsRequestIdRef.current || controller.signal.aborted) {
        return;
      }

      if (!cleanText && !imagePayload) {
        setAudioError(
          isEn
            ? 'Please select text or draw a box around the passage to listen.'
            : 'يرجى تحديد نص أو رسم مربع حول الفقرة المطلوب سماعها.'
        );
        return;
      }

      const result = await requestSpeechAudio({
        text: cleanText,
        imageBase64: imagePayload,
        voiceName: opts.overrideVoice || voiceName,
        signal: controller.signal,
      });

      if (reqId !== ttsRequestIdRef.current) {
        result.revoke();
        return;
      }

      setAudioState({
        mode: 'audio',
        audioUrl: result.audioUrl,
        readText: result.readText,
        pageNumber: opts.pageNumber,
        isPageReading: false,
        revoke: result.revoke,
      });
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        reqId !== ttsRequestIdRef.current
      ) {
        return;
      }
      const fallbackText =
        cleanText || (await extractTextFromPdfPage(opts.pageNumber));
      if (
        fallbackText &&
        startDeviceSpeechFallback(fallbackText, opts.pageNumber, false, reqId)
      ) {
        return;
      }
      setAudioError(
        err instanceof Error
          ? err.message
          : isEn
            ? 'Unable to play audio narration.'
            : 'تعذر تشغيل القراءة الصوتية.'
      );
    } finally {
      if (reqId === ttsRequestIdRef.current) {
        setAudioLoading(false);
        ttsAbortRef.current = null;
      }
    }
  };

  const listenToSpecificPage = useCallback(
    async (targetPageNum: number) => {
      if (!pdfDoc) return;
      stopBrowserSpeech();
      unlockAudioForGesture();

      ttsRequestIdRef.current += 1;
      const reqId = ttsRequestIdRef.current;
      ttsAbortRef.current?.abort();
      const controller = new AbortController();
      ttsAbortRef.current = controller;

      startedAudioUrlRef.current = null;
      lastAudioRetryRef.current = () => listenToSpecificPage(targetPageNum);
      setIsPlaying(false);
      setBrowserPaused(false);
      setAutoplayBlocked(false);
      setAudioError(null);
      setAudioLoading(true);
      setAudioState((prev) => {
        prev?.revoke();
        return null;
      });

      try {
        const [pageCrop, extractedText] = await Promise.all([
          renderRegionCropFromPdf(pdfDoc, targetPageNum, [
            { x: 0, y: 0, w: 1, h: 1 },
          ]),
          extractTextFromPdfPage(targetPageNum),
        ]);
        if (reqId !== ttsRequestIdRef.current || controller.signal.aborted) {
          return;
        }

        if (!pageCrop && !extractedText) {
          setAudioError(
            isEn
              ? 'Unable to prepare audio narration for this page.'
              : 'تعذر تجهيز القراءة الصوتية لهذه الصفحة.'
          );
          return;
        }

        try {
          const result = await requestSpeechAudio({
            text: extractedText.slice(0, 2000),
            imageBase64: pageCrop || undefined,
            voiceName,
            signal: controller.signal,
          });

          if (reqId !== ttsRequestIdRef.current) {
            result.revoke();
            return;
          }

          setAudioState({
            mode: 'audio',
            audioUrl: result.audioUrl,
            readText: result.readText || extractedText,
            pageNumber: targetPageNum,
            isPageReading: true,
            revoke: result.revoke,
          });
        } catch (ttsErr) {
          if (
            (ttsErr instanceof DOMException && ttsErr.name === 'AbortError') ||
            reqId !== ttsRequestIdRef.current
          ) {
            return;
          }
          if (
            extractedText &&
            startDeviceSpeechFallback(extractedText, targetPageNum, true, reqId)
          ) {
            return;
          }
          throw ttsErr;
        }
      } catch (err) {
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          reqId !== ttsRequestIdRef.current
        ) {
          return;
        }
        setAudioError(
          err instanceof Error
            ? err.message
            : isEn
              ? 'Unable to prepare audio narration for this page.'
              : 'تعذر تجهيز القراءة الصوتية لهذه الصفحة.'
        );
      } finally {
        if (reqId === ttsRequestIdRef.current) {
          setAudioLoading(false);
          ttsAbortRef.current = null;
        }
      }
    },
    [
      pdfDoc,
      unlockAudioForGesture,
      extractTextFromPdfPage,
      voiceName,
      isEn,
      startDeviceSpeechFallback,
    ]
  );

  listenPageFnRef.current = (pageNum: number) => {
    void listenToSpecificPage(pageNum);
  };

  const handleListenCurrentPage = () => {
    void listenToSpecificPage(currentPage);
  };

  const handleListenBookEdition = () => {
    if (!book) return;
    const parts = [
      book.title,
      book.author ? `${isEn ? 'By' : 'تأليف'} ${book.author}` : '',
      book.summary,
      book.favoriteQuote
        ? `${isEn ? 'Key Quote:' : 'أبرز اقتباس من الكتاب:'} ${book.favoriteQuote}`
        : '',
    ]
      .filter((p) => p && p.trim().length > 0)
      .join('. ');
    void handleListen({
      text: parts,
      pageNumber: 1,
    });
  };

  const captureCurrentPageContext =
    async (): Promise<PageContextPayload | null> => {
      if (!pdfDoc) return null;
      setExtractingPage(true);
      try {
        const extractWork = (async (): Promise<PageContextPayload> => {
          const page = await pdfDoc.getPage(currentPage);

          let pageText = '';
          try {
            const textContent = await page.getTextContent();
            const strings = textContent.items
              .map((item) => ('str' in item ? item.str : ''))
              .filter(Boolean);
            pageText = strings.join(' ').replace(/\s+/g, ' ').trim().slice(0, 8000);
          } catch {
            pageText = '';
          }

          let pageImageBase64: string | undefined;
          try {
            const baseViewport = page.getViewport({ scale: 1 });
            const targetWidth = 800;
            const scale = targetWidth / Math.max(1, baseViewport.width);
            const viewport = page.getViewport({ scale });

            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              await page.render({
                canvasContext: ctx,
                viewport,
                canvas,
              }).promise;
              pageImageBase64 = canvas.toDataURL('image/jpeg', 0.78);
            }
          } catch {
            pageImageBase64 = undefined;
          }

          return {
            pageNumber: currentPage,
            totalPages,
            pageText,
            pageImageBase64,
          };
        })();

        const timeoutPromise = new Promise<PageContextPayload>((resolve) => {
          window.setTimeout(() => {
            resolve({
              pageNumber: currentPage,
              totalPages,
              pageText: '',
            });
          }, 6000);
        });

        return await Promise.race([extractWork, timeoutPromise]);
      } finally {
        setExtractingPage(false);
      }
    };

  const stopAdvisorStreaming = () => {
    advisorAbortRef.current?.abort();
    advisorAbortRef.current = null;
    setAdvisorStreaming(false);
    setAdvisorMessages((prev) =>
      prev.filter((m) => m.role !== 'assistant' || m.content.trim().length > 0)
    );
  };

  const sendAdvisorMessage = async (
    textOverride?: string,
    intentOverride: AdvisorIntent = 'explain',
    customImageBase64?: string,
    customPageNum?: number,
    overrideBaseHistory?: ChatMessage[]
  ) => {
    const promptText = (textOverride ?? advisorInput).trim();
    if (!promptText || advisorStreaming || extractingPage || !book) return;

    setAdvisorError(null);
    setAdvisorErrorIsQuota(false);
    lastAdvisorRetryRef.current = null;
    const baseHistory = overrideBaseHistory ?? advisorMessages;
    const userMsg: ChatMessage = {
      id: `reader-u-${Date.now()}`,
      role: 'user',
      content: promptText,
      bookTitle: book.title,
      intent: intentOverride,
    };
    const nextHistory = [...baseHistory, userMsg];
    const assistantId = `reader-a-${Date.now()}`;

    setAdvisorMessages([
      ...nextHistory,
      { id: assistantId, role: 'assistant', content: '', bookTitle: book.title },
    ]);
    if (!textOverride) setAdvisorInput('');

    const controller = new AbortController();
    advisorAbortRef.current = controller;
    setAdvisorStreaming(true);

    try {
      const pageContext = customImageBase64
        ? {
            pageNumber: customPageNum || currentPage,
            totalPages,
            pageText: '',
            pageImageBase64: customImageBase64,
          }
        : await captureCurrentPageContext();

      if (controller.signal.aborted) return;

      await requestAdvisorStream(
        {
          messages: nextHistory.map((m) => ({
            role: m.role,
            content: m.content,
          })),
          selectedBook: {
            title: book.title,
            author: book.author,
            category: book.category,
            strengthScore: book.strengthScore,
            summary: book.summary,
          },
          libraryBooks: allBooks.map((b) => ({
            title: b.title,
            author: b.author,
            category: b.category,
            strengthScore: b.strengthScore,
          })),
          pageContext,
          intent: intentOverride,
          language: lang,
        },
        (fullText) => {
          setAdvisorMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, content: fullText } : m
            )
          );
        },
        controller.signal
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      lastAdvisorRetryRef.current = () =>
        sendAdvisorMessage(
          promptText,
          intentOverride,
          customImageBase64,
          customPageNum,
          baseHistory
        );
      setAdvisorErrorIsQuota(false);
      setAdvisorError(
        err instanceof Error
          ? err.message
          : isEn
            ? 'An error occurred while explaining.'
            : 'حدث خطأ أثناء الشرح.'
      );
      setAdvisorMessages((prev) =>
        prev.filter((m) => m.id !== assistantId || m.content.trim().length > 0)
      );
    } finally {
      advisorAbortRef.current = null;
      setAdvisorStreaming(false);
    }
  };

  const handleExplainCurrentPage = async () => {
    setAdvisorOpen(true);
    await sendAdvisorMessage(
      isEn
        ? `Read the entire page ${currentPage} shown in front of you, explain clearly what the author is saying on this page, and break down any deep or subtle idea smoothly.`
        : `اقرأ صفحة ${currentPage} من الكتاب أمامك كاملة، واشرح لي بوضوح ما يقوله الكاتب فيها وفكّك أي فكرة عميقة أو صعبة بأسلوب سلس ومباشر.`,
      'explain'
    );
  };

  const handleAskAdvisorWithSelection = async (draft: SelectionDraft) => {
    setHighlightsOpen(false);
    setAdvisorOpen(true);
    if (draft.selectedText) {
      await sendAdvisorMessage(
        isEn
          ? `Explain this selected passage from page ${draft.pageNumber} clearly and simply:\n"${draft.selectedText}"`
          : `اشرح لي هذا النص المحدد من صفحة ${draft.pageNumber} بوضوح وبساطة:\n«${draft.selectedText}»`,
        'explain',
        draft.imageBase64,
        draft.pageNumber
      );
    } else {
      await sendAdvisorMessage(
        isEn
          ? `Read the highlighted region in the image from page ${draft.pageNumber} and explain its meaning accurately and simply.`
          : `اقرأ الجزء المحدد في الصورة من صفحة ${draft.pageNumber} واشرح لي معناه بدقة وبساطة.`,
        'explain',
        draft.imageBase64,
        draft.pageNumber
      );
    }
  };

  if (!book) return null;

  const usableWidth = Math.max(
    260,
    viewportWidth - (viewportWidth < 640 ? 24 : 48)
  );
  const targetPageWidth =
    fitMode === 'width'
      ? Math.min(usableWidth, 1180)
      : Math.max(280, Math.min(usableWidth * 1.6, 920 * zoomScale));

  const surfaceStyles: Record<
    ReaderTheme,
    { bg: string; bar: string; text: string; border: string; canvasFilter: string }
  > = {
    warm: {
      bg: 'bg-[#EDE6D8]',
      bar: 'bg-[#FAF7F2]',
      text: 'text-[#1C1917]',
      border: 'border-stone-300',
      canvasFilter: '',
    },
    light: {
      bg: 'bg-[#F3F4F6]',
      bar: 'bg-white',
      text: 'text-[#111827]',
      border: 'border-stone-200',
      canvasFilter: '',
    },
    night: {
      bg: 'bg-[#141311]',
      bar: 'bg-[#1E1C19]',
      text: 'text-[#F5F2EB]',
      border: 'border-stone-800',
      canvasFilter: 'invert(0.9) hue-rotate(180deg)',
    },
  };

  const theme = surfaceStyles[readerTheme];

  return (
    <div
      ref={modalRootRef}
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={isEn ? `Book reader: ${book.title}` : `قارئ كتاب ${book.title}`}
      className={`fixed inset-0 z-50 flex flex-col w-full h-dvh ${theme.bg} ${theme.text}`}
    >
      {/* Slim Wide Reader Top Toolbar */}
      <header
        className={`h-14 px-3 sm:px-4 lg:px-6 border-b ${theme.border} ${theme.bar} flex items-center justify-between gap-2 sm:gap-4 shrink-0`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close reader' : 'إغلاق القارئ'}
            className="p-2 hover:bg-stone-500/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h2 className="font-editorial text-base sm:text-lg leading-none truncate">
              {book.title}
            </h2>
            <p className="text-[11px] opacity-65 truncate mt-0.5 hidden sm:block">
              {book.author}
            </p>
          </div>
        </div>

        {totalPages > 0 && (
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 tabular-nums">
            <button
              type="button"
              onClick={() => scrollToPage(currentPage - 1)}
              disabled={currentPage <= 1}
              aria-label={isEn ? 'Previous page' : 'الصفحة السابقة'}
              className="p-1.5 border border-stone-400/40 disabled:opacity-35 hover:border-[#9A6B2F] cursor-pointer"
            >
              <ChevronUp className="w-4 h-4" />
            </button>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number(pageInput);
                if (!Number.isNaN(parsed)) scrollToPage(parsed);
              }}
              className="flex items-center gap-1 text-xs"
            >
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                aria-label={isEn ? 'Page number' : 'رقم الصفحة'}
                className="w-11 sm:w-14 py-1 px-1 text-center border border-stone-400/50 bg-transparent text-xs focus:outline-none focus:border-[#9A6B2F]"
              />
              <span className="opacity-70">/ {totalPages}</span>
            </form>

            <button
              type="button"
              onClick={() => scrollToPage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              aria-label={isEn ? 'Next page' : 'الصفحة التالية'}
              className="p-1.5 border border-stone-400/40 disabled:opacity-35 hover:border-[#9A6B2F] cursor-pointer"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="hidden lg:flex items-center gap-1 border-e border-stone-400/30 pe-2">
            <button
              type="button"
              onClick={() => {
                setFitMode('manual');
                setZoomScale((z) =>
                  Math.max(0.6, Number((z - 0.15).toFixed(2)))
                );
              }}
              aria-label={isEn ? 'Zoom out' : 'تصغير'}
              className="p-1.5 hover:bg-stone-500/10 cursor-pointer"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setFitMode('width')}
              className={`px-2.5 py-1 text-xs font-medium cursor-pointer whitespace-nowrap ${
                fitMode === 'width'
                  ? 'bg-[#9A6B2F] text-white'
                  : 'hover:bg-stone-500/10'
              }`}
            >
              {isEn ? 'Fit Width' : 'ملء العرض'}
            </button>
            <button
              type="button"
              onClick={() => {
                setFitMode('manual');
                setZoomScale((z) =>
                  Math.min(2.2, Number((z + 0.15).toFixed(2)))
                );
              }}
              aria-label={isEn ? 'Zoom in' : 'تكبير'}
              className="p-1.5 hover:bg-stone-500/10 cursor-pointer"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={toggleLang}
            aria-label={
              isEn ? 'Switch language to Arabic' : 'Switch language to English'
            }
            title={isEn ? 'العربية' : 'English'}
            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium border border-stone-400/35 hover:border-[#9A6B2F] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Globe className="w-3.5 h-3.5 text-[#9A6B2F]" aria-hidden="true" />
            <span className="hidden sm:inline">{isEn ? 'العربية' : 'EN'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setReaderTheme((t) =>
                t === 'warm' ? 'light' : t === 'light' ? 'night' : 'warm'
              )
            }
            aria-label={isEn ? 'Change reading theme' : 'تغيير إضاءة القراءة'}
            title={
              isEn
                ? 'Switch reading theme (Warm / Light / Night)'
                : 'تغيير إضاءة القراءة (دافئ / أبيض / ليلي)'
            }
            className="p-2 hover:bg-stone-500/10 cursor-pointer"
          >
            {readerTheme === 'night' ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isEn ? 'Toggle fullscreen' : 'ملء الشاشة'}
            className="hidden sm:inline-flex p-2 hover:bg-stone-500/10 cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setAdvisorOpen(false);
              setHighlightsOpen((o) => !o);
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              highlightsOpen
                ? 'bg-[#9A6B2F] text-white border-[#9A6B2F]'
                : `${theme.border} hover:border-[#9A6B2F]`
            }`}
          >
            <Highlighter className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {isEn ? 'Highlights' : 'التحديدات'}
            </span>
            <span className="tabular-nums">({highlights.length})</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setHighlightsOpen(false);
              setAdvisorOpen((o) => !o);
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              advisorOpen
                ? 'bg-[#9A6B2F] text-white'
                : 'bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F]'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {isEn ? 'Ask Advisor' : 'اسأل المستشار'}
            </span>
            <span className="sm:hidden">{isEn ? 'Advisor' : 'المستشار'}</span>
          </button>
        </div>
      </header>

      {/* Secondary Highlight, Eraser & Audio Controls Sub-Bar */}
      {totalPages > 0 && (
        <div
          className={`px-3 sm:px-6 py-2 border-b ${theme.border} ${theme.bar} flex flex-wrap items-center justify-between gap-2 text-xs shrink-0`}
        >
          <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => {
                setMarkMode((m) => {
                  const next = !m;
                  if (next) setEraserMode(false);
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 font-medium border transition-colors cursor-pointer ${
                markMode
                  ? 'bg-[#9A6B2F] text-white border-[#9A6B2F]'
                  : `${theme.border} hover:border-[#9A6B2F]`
              }`}
            >
              <PencilLine className="w-3.5 h-3.5" />
              <span>
                {markMode
                  ? isEn
                    ? 'Draw to Mark Active'
                    : 'التحديد بالرسم مفعّل'
                  : isEn
                    ? 'Draw to Mark'
                    : 'تحديد بالرسم'}
              </span>
            </button>

            <div
              className="flex items-center gap-1.5"
              role="group"
              aria-label={isEn ? 'Highlight colors' : 'ألوان المارك'}
            >
              <span className="opacity-65 hidden md:inline">
                {isEn ? 'Mark color:' : 'لون المارك:'}
              </span>
              {HIGHLIGHT_COLORS.map((colorKey) => {
                const st = HIGHLIGHT_COLOR_STYLES[colorKey];
                const colorLabel = translateHighlightColor(colorKey, lang);
                const active = !eraserMode && activeMarkColor === colorKey;
                return (
                  <button
                    key={colorKey}
                    type="button"
                    aria-label={colorLabel}
                    title={colorLabel}
                    onClick={() => {
                      setEraserMode(false);
                      setActiveMarkColor(colorKey);
                      if (selectionDraft) {
                        saveHighlightColor(selectionDraft, colorKey);
                      }
                    }}
                    className={`w-5 h-5 border ${st.swatch} cursor-pointer transition-transform ${
                      active ? 'scale-115 ring-2 ring-[#1C1917]' : 'opacity-80 hover:opacity-100'
                    }`}
                  />
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setEraserMode((e) => {
                  const next = !e;
                  if (next) {
                    setMarkMode(false);
                    setSelectionDraft(null);
                    window.getSelection()?.removeAllRanges();
                  }
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 font-medium border transition-colors cursor-pointer ${
                eraserMode
                  ? 'bg-red-800 text-white border-red-800'
                  : `${theme.border} hover:border-red-700 hover:text-red-800`
              }`}
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>
                {eraserMode
                  ? isEn
                    ? 'Eraser Active (Tap to Erase)'
                    : 'الممحاة مفعّلة (اضغط للمسح)'
                  : isEn
                    ? 'Eraser'
                    : 'ممحاة / استيكة'}
              </span>
            </button>

            {(highlightsByPage.get(currentPage)?.length || 0) > 0 &&
              (confirmClearPage === currentPage ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const ids = (highlightsByPage.get(currentPage) || []).map(
                        (h) => h.id
                      );
                      await handleEraseHighlightIds(ids);
                      setConfirmClearPage(null);
                    }}
                    className="px-2 py-1 text-[11px] font-medium bg-red-800 text-white hover:bg-red-900 cursor-pointer"
                  >
                    {isEn
                      ? `Confirm clear page ${currentPage}`
                      : `تأكيد مسح صفحة ${currentPage}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearPage(null)}
                    className="px-2 py-1 text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
                  >
                    {isEn ? 'Cancel' : 'إلغاء'}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearPage(currentPage)}
                  className="px-2 py-1 text-[11px] text-red-700 border border-red-300/60 hover:bg-red-50 cursor-pointer"
                >
                  {isEn ? 'Clear Page Marks' : 'مسح تحديدات الصفحة'}
                </button>
              ))}

            <span className="opacity-65 hidden xl:inline">
              {eraserMode
                ? isEn
                  ? 'Tap or drag across any highlight to erase it immediately'
                  : 'اضغط على أي تظليل أو اسحب فوقه لمسحه فوراً'
                : markMode
                  ? isEn
                    ? 'Drag over any line or paragraph to highlight & listen'
                    : 'اسحب فوق أي سطر أو فقرة للتظليل والاستماع'
                  : isEn
                    ? 'Select any text then pick a highlight color or tap Listen'
                    : 'ظلّل أي نص ثم اختر لون المارك أو اضغط استماع'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={audioLoading || !pdfDoc}
              onClick={handleListenCurrentPage}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 border ${theme.border} hover:border-[#9A6B2F] disabled:opacity-50 font-medium cursor-pointer whitespace-nowrap`}
            >
              <Volume2 className="w-3.5 h-3.5 text-[#9A6B2F]" />
              <span>{isEn ? 'Listen to Page' : 'استماع للصفحة'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoAdvancePages((v) => !v)}
              title={
                isEn
                  ? 'Automatically advance and read next page when finished'
                  : 'الانتقال وقراءة الصفحة التالية تلقائياً عند انتهاء الصفحة'
              }
              className={`inline-flex items-center gap-1 px-2 py-1 border text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                autoAdvancePages
                  ? 'bg-[#9A6B2F] text-white border-[#9A6B2F]'
                  : `${theme.border} opacity-80 hover:border-[#9A6B2F]`
              }`}
            >
              <Repeat className="w-3 h-3" />
              <span className="hidden sm:inline">
                {isEn ? 'Continuous Read' : 'قراءة متواصلة'}
              </span>
            </button>

            <label htmlFor="tts-voice-select" className="sr-only">
              {isEn ? 'Select narration voice' : 'اختر نبرة الصوت'}
            </label>
            <select
              id="tts-voice-select"
              value={voiceName}
              onChange={(e) => setVoiceName(e.target.value as TtsVoiceName)}
              className={`px-2 py-1 border ${theme.border} bg-transparent text-xs focus:outline-none focus:border-[#9A6B2F]`}
            >
              {ttsVoiceOptions.map((v) => (
                <option key={v.id} value={v.id} className="text-[#1C1917]">
                  {v.label}
                </option>
              ))}
            </select>

            {userId && onSaveUserProgress && (
              <button
                type="button"
                onClick={() =>
                  onSaveUserProgress(
                    book.id,
                    currentPage,
                    totalPages,
                    !userBookProgress?.completed
                  )
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 border font-medium cursor-pointer whitespace-nowrap transition-colors ${
                  isCompletedBook
                    ? 'bg-emerald-900 text-white border-emerald-900'
                    : `${theme.border} hover:border-[#9A6B2F]`
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {isCompletedBook
                    ? isEn
                      ? 'Book Completed'
                      : 'تم إنهاء الكتاب ✓'
                    : isEn
                      ? 'Mark Completed'
                      : 'إتمام القراءة'}
                </span>
              </button>
            )}

            {isCompletedBook && hasOpenExam && onOpenBookContest && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenBookContest(book);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#9A6B2F] text-white font-semibold hover:bg-[#1C1917] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Award className="w-3.5 h-3.5" />
                <span>
                  {isEn ? 'Enter Contest' : 'دخول المسابقة'}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Slim Read-Aloud Audio Player Bar (audio element stays mounted so gesture unlocking persists on 1st click) */}
      <div
        className={
          audioLoading || audioState || audioError
            ? `px-4 lg:px-6 py-2.5 border-b ${theme.border} ${theme.bar} flex flex-wrap items-center justify-between gap-3 shrink-0`
            : 'hidden'
        }
      >
        <div className="flex flex-wrap items-center gap-3 min-w-0 flex-1">
          {audioLoading ? (
            <div className="flex items-center gap-2 text-xs font-medium text-[#9A6B2F]">
              <Volume2 className="w-4 h-4 animate-pulse shrink-0" />
              <span>
                {isEn
                  ? 'Reading passage and preparing clear speech...'
                  : 'جاري قراءة النص وتجهيز الصوت الواضح...'}
              </span>
            </div>
          ) : audioError ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-red-800">
              <VolumeX className="w-4 h-4 shrink-0" />
              <span>{audioError}</span>
              {lastAudioRetryRef.current && (
                <button
                  type="button"
                  onClick={() => void lastAudioRetryRef.current?.()}
                  className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{isEn ? 'Retry' : 'إعادة المحاولة'}</span>
                </button>
              )}
            </div>
          ) : audioState ? (
            <>
              <button
                type="button"
                onClick={() => {
                  if (audioState.mode === 'browser') {
                    if (browserPaused || !isPlaying) {
                      resumeBrowserSpeech();
                      setBrowserPaused(false);
                      setIsPlaying(true);
                    } else {
                      pauseBrowserSpeech();
                      setBrowserPaused(true);
                      setIsPlaying(false);
                    }
                    return;
                  }
                  const el = audioRef.current;
                  if (!el) return;
                  if (el.paused) {
                    setAutoplayBlocked(false);
                    el.muted = false;
                    el.play().catch(() => setAutoplayBlocked(true));
                  } else {
                    el.pause();
                  }
                }}
                aria-label={
                  isPlaying
                    ? isEn
                      ? 'Pause audio'
                      : 'إيقاف مؤقت'
                    : isEn
                      ? 'Play audio'
                      : 'تشغيل الصوت'
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] transition-colors cursor-pointer shrink-0 text-xs font-medium"
              >
                {isPlaying ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>{isEn ? 'Pause' : 'إيقاف'}</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    <span>
                      {autoplayBlocked
                        ? isEn
                          ? 'Tap to Play'
                          : 'اضغط للتشغيل'
                        : isEn
                          ? 'Resume'
                          : 'استئناف'}
                    </span>
                  </>
                )}
              </button>
              {audioState.mode === 'browser' && (
                <span className="text-[11px] font-medium px-2 py-0.5 bg-[#9A6B2F]/15 text-[#9A6B2F] whitespace-nowrap">
                  {isEn ? 'Device Voice Reader' : 'قراءة بصوت الجهاز'}
                </span>
              )}
            </>
          ) : null}

          <audio
            ref={audioRef}
            playsInline
            preload="auto"
            controls={Boolean(
              audioState &&
                audioState.mode === 'audio' &&
                !audioLoading &&
                !audioError
            )}
            onPlay={() => {
              if (primingAudioRef.current || !audioStateRef.current) return;
              setAutoplayBlocked(false);
              setIsPlaying(true);
            }}
            onPause={() => {
              if (primingAudioRef.current || !audioStateRef.current) return;
              setIsPlaying(false);
            }}
            onEnded={() => {
              if (primingAudioRef.current || !audioStateRef.current) return;
              handleClipEnded(audioStateRef.current);
            }}
            className={
              audioState &&
              audioState.mode === 'audio' &&
              !audioLoading &&
              !audioError
                ? 'h-8 max-w-xs sm:max-w-sm'
                : 'hidden'
            }
          />

          {audioState && !audioLoading && !audioError && (
            <div className="hidden md:block min-w-0 flex-1">
              <p className="text-[11px] opacity-65">
                {audioState.isPageReading
                  ? isEn
                    ? `Now reading from page ${audioState.pageNumber}:`
                    : `يُقرأ الآن صفحة ${audioState.pageNumber}:`
                  : isEn
                    ? 'Now reading aloud:'
                    : 'يُقرأ الآن:'}
              </p>
              <p className="text-xs truncate">{audioState.readText}</p>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {audioState && !audioLoading && (
            <div className="flex items-center border border-stone-400/40">
              {([0.85, 1, 1.15, 1.25] as const).map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`px-2 py-1 text-[11px] tabular-nums cursor-pointer ${
                    playbackRate === rate
                      ? 'bg-[#9A6B2F] text-white font-medium'
                      : 'hover:bg-stone-500/10'
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={stopAndClearAudio}
            aria-label={isEn ? 'Close audio player' : 'إغلاق مشغل الصوت'}
            className="p-1.5 hover:bg-stone-500/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Continuous All-Pages Wide Reading Area + Optional Side Panels */}
      <div className="relative flex-1 flex min-h-0 min-w-0 overflow-hidden">
        <div
          ref={setViewportEl}
          className="flex-1 min-w-0 overflow-y-auto overflow-x-auto px-3 sm:px-6 lg:px-10 py-6 flex flex-col items-center gap-8"
        >
          {loadingPdf && (
            <div className="my-auto text-center space-y-2 py-20">
              <p className="font-editorial text-2xl">
                {isEn ? 'Opening full book...' : 'جاري فتح الكتاب بالكامل...'}
              </p>
              <p className="text-xs opacity-70">
                {isEn
                  ? 'Preparing all pages in crisp resolution for continuous reading'
                  : 'يتم تجهيز جميع الصفحات بدقة عالية لقراءة متصلة وواضحة'}
              </p>
            </div>
          )}

          {!loadingPdf && (!book.pdfId || pdfError) && (
            <div className="my-auto max-w-2xl w-full bg-white text-[#1C1917] border border-stone-300 shadow-lg p-6 sm:p-10 space-y-6">
              <div className="space-y-2 border-b border-stone-200 pb-5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9A6B2F] font-semibold">
                  <span>{book.category}</span>
                  <span className="tabular-nums">
                    {isEn
                      ? `Score ${book.strengthScore}/100`
                      : `قوة الكتاب ${book.strengthScore}/100`}
                  </span>
                </div>
                <h3 className="font-editorial text-3xl text-[#1C1917] leading-snug">
                  {book.title}
                </h3>
                <p className="text-sm text-stone-600">{book.author}</p>
              </div>

              {pdfError && (
                <div className="p-3.5 bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2.5">
                  <p className="font-semibold">
                    {isEn
                      ? 'The attached PDF could not be fetched from storage, so the editorial text & audio edition is shown below.'
                      : 'تعذر تحميل ملف الـ PDF المرفق حالياً، ويمكنك قراءة ملخص الكتاب والاستماع إليه صوتياً مباشرة هنا.'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPdfRetryNonce((n) => n + 1)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-amber-400 bg-white text-amber-950 text-xs font-medium hover:border-[#9A6B2F] cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>
                        {isEn ? 'Retry Loading PDF' : 'إعادة تحميل ملف PDF'}
                      </span>
                    </button>
                    {canModify && onAttachPdf && (
                      <label className="inline-flex items-center gap-2 px-4 py-2 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] cursor-pointer whitespace-nowrap">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{isEn ? 'Re-upload PDF' : 'إعادة رفع ملف PDF'}</span>
                        <input
                          type="file"
                          accept="application/pdf,.pdf"
                          className="hidden"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (!f) return;
                            try {
                              await onAttachPdf(book, f);
                            } catch (err) {
                              setPdfError(
                                err instanceof Error
                                  ? err.message
                                  : isEn
                                    ? 'Could not upload PDF file.'
                                    : 'تعذر رفع ملف PDF.'
                              );
                            }
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-stone-500">
                  <BookOpen className="w-4 h-4 text-[#9A6B2F]" />
                  <span>
                    {isEn
                      ? 'Editorial Reading Overview'
                      : 'القراءة التحريرية والملخص الفكري للكتاب'}
                  </span>
                </div>
                <p className="text-base sm:text-lg leading-relaxed text-[#1C1917]">
                  {book.summary ||
                    (isEn
                      ? 'A curated volume in the positive mindset library.'
                      : 'كتاب مختار ضمن مسار التفكير الإيجابي وبناء العقلية.')}
                </p>
              </div>

              {book.favoriteQuote && (
                <blockquote className="p-5 bg-[#FAF7F2] border-s-4 border-[#9A6B2F] space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#9A6B2F]">
                    <Quote className="w-3.5 h-3.5" />
                    <span>
                      {isEn ? 'Featured Quote' : 'اقتباس محوري من الكتاب'}
                    </span>
                  </div>
                  <p className="font-editorial text-xl text-[#1C1917] leading-relaxed">
                    {isEn ? `"${book.favoriteQuote}"` : `«${book.favoriteQuote}»`}
                  </p>
                </blockquote>
              )}

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={audioLoading}
                  onClick={handleListenBookEdition}
                  className="inline-flex items-center gap-2 px-5 py-3 bg-[#9A6B2F] text-white text-sm font-semibold hover:bg-[#1C1917] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <Volume2 className="w-4 h-4" />
                  <span>
                    {audioLoading
                      ? isEn
                        ? 'Preparing Audio...'
                        : 'جاري تجهيز الصوت...'
                      : isEn
                        ? 'Listen to Computer Read Aloud'
                        : 'استماع لقراءة الكتاب صوتياً'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setAdvisorOpen(true);
                    void sendAdvisorMessage(
                      isEn
                        ? `Present a rich, structured intellectual walkthrough of "${book.title}" by ${book.author}, explaining its key chapters, core lessons, and practical takeaways.`
                        : `قدّم لي قراءة تحليلية شاملة لكتاب «${book.title}» للكاتب ${book.author}، تشرح أهم أفكاره وفصوله وتطبيقاته العملية بأسلوب واضح.`,
                      'explain'
                    );
                  }}
                  className="inline-flex items-center gap-2 px-4 py-3 border border-stone-300 bg-[#FAF7F2] text-sm font-medium text-[#1C1917] hover:border-[#9A6B2F] transition-colors cursor-pointer"
                >
                  <MessageSquare className="w-4 h-4 text-[#9A6B2F]" />
                  <span>
                    {isEn
                      ? 'Detailed Advisor Explanation'
                      : 'شرح الكتاب كاملاً مع المستشار'}
                  </span>
                </button>

                {hasOpenExam && onOpenBookContest && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenBookContest(book);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-3 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                  >
                    <Award className="w-4 h-4" />
                    <span>{isEn ? 'Enter Contest' : 'دخول المسابقة'}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {!loadingPdf &&
            !pdfError &&
            pdfDoc &&
            Array.from({ length: totalPages }, (_, index) => index + 1).map(
              (pageNumber) => (
                <PdfPageSlot
                  key={`${book.id}-${pageNumber}`}
                  pdfDoc={pdfDoc}
                  pageNumber={pageNumber}
                  totalPages={totalPages}
                  targetWidth={targetPageWidth}
                  defaultRatio={defaultRatio}
                  canvasFilter={theme.canvasFilter}
                  scrollRoot={viewportEl}
                  pageHighlights={highlightsByPage.get(pageNumber) || []}
                  activeHighlightId={selectionDraft?.existingHighlightId}
                  markMode={markMode}
                  eraserMode={eraserMode}
                  activeMarkColor={activeMarkColor}
                  onBecomeVisible={handleBecomeVisible}
                  registerSlotRef={registerSlotRef}
                  onSelectionCaptured={(draft) => setSelectionDraft(draft)}
                  onRegionMarked={handleRegionMarked}
                  onSelectHighlight={(hl, crop) => {
                    setSelectionDraft({
                      pageNumber: hl.pageNumber,
                      selectedText: hl.selectedText,
                      rects: hl.rects,
                      imageBase64: crop,
                      existingHighlightId: hl.id,
                      activeColor: hl.color,
                    });
                  }}
                  onEraseHighlightIds={handleEraseHighlightIds}
                />
              )
            )}
        </div>

        {/* Floating Bottom Selection Action Bar (Highlight Colors + Listen + Ask Advisor) */}
        {selectionDraft && (
          <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 w-[calc(100%-1.5rem)] max-w-2xl bg-[#1C1917] text-[#FAF7F2] border border-stone-700 shadow-2xl p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-[11px] text-[#E6C792]">
                {selectionDraft.existingHighlightId
                  ? isEn
                    ? `Saved highlight · Page ${selectionDraft.pageNumber}`
                    : `تحديد محفوظ · صفحة ${selectionDraft.pageNumber}`
                  : isEn
                    ? `Selected text · Page ${selectionDraft.pageNumber}`
                    : `نص محدد · صفحة ${selectionDraft.pageNumber}`}
              </p>
              <p className="text-xs text-stone-200 line-clamp-1">
                {selectionDraft.selectedText ||
                  (isEn
                    ? 'Visual selection on page (choose a highlight color or listen)'
                    : 'تحديد بصري على الصفحة (يمكنك تلوينه أو الاستماع إليه)')}
              </p>
              {highlightError && (
                <div
                  role="alert"
                  className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-red-200"
                >
                  <span className="min-w-0">{highlightError}</span>
                  <button
                    type="button"
                    disabled={retryingHighlights}
                    onClick={() => void handleRetryHighlights()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-red-800 text-white hover:bg-red-700 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${retryingHighlights ? 'animate-spin' : ''}`}
                    />
                    <span>{isEn ? 'Retry' : 'إعادة المحاولة'}</span>
                  </button>
                  {highlightErrorIsQuota && (
                    <a
                      href={FIRESTORE_CONSOLE_UPGRADE_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2 text-amber-200 hover:text-white whitespace-nowrap"
                    >
                      {isEn ? 'Upgrade Plan' : 'ترقية الخطة'}
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setHighlightError(null);
                      setHighlightErrorIsQuota(false);
                    }}
                    className="text-stone-300 hover:text-white underline cursor-pointer whitespace-nowrap"
                  >
                    {isEn ? 'Dismiss' : 'إغلاق'}
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {/* 5 Color Highlight Buttons */}
              <div className="flex items-center gap-1.5 border-e border-stone-700 pe-2">
                {HIGHLIGHT_COLORS.map((colorKey) => {
                  const st = HIGHLIGHT_COLOR_STYLES[colorKey];
                  const colorLabel = translateHighlightColor(colorKey, lang);
                  const isCurrent = selectionDraft.activeColor === colorKey;
                  return (
                    <button
                      key={colorKey}
                      type="button"
                      disabled={savingHighlight || !userId}
                      aria-label={
                        isEn
                          ? `Highlight with ${colorLabel}`
                          : `تمييز بلون ${colorLabel}`
                      }
                      title={
                        isEn
                          ? `Highlight with ${colorLabel}`
                          : `تمييز بلون ${colorLabel}`
                      }
                      onClick={() => saveHighlightColor(selectionDraft, colorKey)}
                      className={`w-6 h-6 border ${st.swatch} cursor-pointer transition-transform ${
                        isCurrent ? 'scale-110 ring-2 ring-white' : 'hover:scale-105'
                      }`}
                    />
                  );
                })}
              </div>

              <button
                type="button"
                disabled={audioLoading}
                onClick={() =>
                  handleListen({
                    text: selectionDraft.selectedText,
                    imageBase64: selectionDraft.imageBase64,
                    pageNumber: selectionDraft.pageNumber,
                    rects: selectionDraft.rects,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#9A6B2F] text-white text-xs font-medium hover:bg-[#b5803d] transition-colors cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>
                  {audioLoading
                    ? isEn
                      ? 'Preparing...'
                      : 'يجهّز...'
                    : isEn
                      ? 'Listen'
                      : 'استماع'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleAskAdvisorWithSelection(selectionDraft)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-stone-600 text-xs font-medium hover:border-[#9A6B2F] transition-colors cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5 text-[#E6C792]" />
                <span>{isEn ? 'Explain' : 'اشرح لي'}</span>
              </button>

              {selectionDraft.existingHighlightId && (
                <button
                  type="button"
                  onClick={() =>
                    handleDeleteHighlight(selectionDraft.existingHighlightId!)
                  }
                  aria-label={isEn ? 'Erase highlight' : 'مسح التحديد'}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-red-400/50 text-red-200 hover:bg-red-900/40 text-xs font-medium cursor-pointer"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>{isEn ? 'Erase' : 'مسح'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  window.getSelection()?.removeAllRanges();
                  setSelectionDraft(null);
                }}
                aria-label={isEn ? 'Close selection bar' : 'إغلاق شريط التحديد'}
                className="p-1.5 text-stone-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Saved Colored Highlights Drawer */}
        {highlightsOpen && (
          <aside
            className={`fixed inset-0 z-30 sm:static sm:inset-auto sm:z-auto w-full sm:w-[360px] lg:w-[400px] border-s ${theme.border} ${theme.bar} flex flex-col shrink-0`}
          >
            <div
              className={`px-4 py-3 border-b ${theme.border} flex items-center justify-between gap-2 shrink-0`}
            >
              <div>
                <p className="text-xs font-semibold text-[#9A6B2F]">
                  {isEn
                    ? 'Your Color Highlights in This Book'
                    : 'تحديداتك الملونة في هذا الكتاب'}
                </p>
                <p className="text-[11px] opacity-70 tabular-nums">
                  {isEn
                    ? `${highlights.length} saved highlights`
                    : `${highlights.length} تحديد محفوظ`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHighlightsOpen(false)}
                aria-label={
                  isEn ? 'Close highlights drawer' : 'إغلاق قائمة التحديدات'
                }
                className="p-1.5 border border-stone-400/40 hover:bg-stone-500/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className={`px-4 py-2.5 border-b ${theme.border} flex items-center gap-1.5 overflow-x-auto shrink-0`}
            >
              <button
                type="button"
                onClick={() => setHighlightColorFilter('all')}
                className={`px-2.5 py-1 text-[11px] font-medium border cursor-pointer whitespace-nowrap ${
                  highlightColorFilter === 'all'
                    ? 'bg-[#1C1917] text-[#FAF7F2] border-[#1C1917]'
                    : `${theme.border}`
                }`}
              >
                {isEn ? 'All' : 'الكل'}
              </button>
              {HIGHLIGHT_COLORS.map((colorKey) => {
                const st = HIGHLIGHT_COLOR_STYLES[colorKey];
                const colorLabel = translateHighlightColor(colorKey, lang);
                const active = highlightColorFilter === colorKey;
                return (
                  <button
                    key={colorKey}
                    type="button"
                    onClick={() => setHighlightColorFilter(colorKey)}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 text-[11px] border cursor-pointer whitespace-nowrap ${
                      active
                        ? 'border-[#1C1917] font-semibold'
                        : `${theme.border} opacity-80`
                    }`}
                  >
                    <span className={`w-3 h-3 border ${st.swatch}`} />
                    <span>{colorLabel}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {highlightError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 border border-red-300 text-xs text-red-950 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                      <span>{highlightError}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={retryingHighlights}
                        onClick={() => void handleRetryHighlights()}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${retryingHighlights ? 'animate-spin' : ''}`}
                        />
                        <span>{isEn ? 'Retry' : 'إعادة المحاولة'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setHighlightError(null);
                          setHighlightErrorIsQuota(false);
                        }}
                        className="px-2 py-1 border border-red-200 bg-white text-[11px] text-red-900 hover:bg-red-100 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        {isEn ? 'Dismiss' : 'إغلاق'}
                      </button>
                    </div>
                  </div>
                  {highlightErrorIsQuota && (
                    <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-red-200/80 text-[11px]">
                      <a
                        href={FIRESTORE_CONSOLE_UPGRADE_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-red-950 underline underline-offset-2 hover:text-[#9A6B2F]"
                      >
                        {isEn
                          ? 'Upgrade Firebase Plan (Blaze)'
                          : 'ترقية خطة Firebase (Blaze)'}
                      </a>
                      <a
                        href={FIRESTORE_PRICING_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="text-red-800 underline underline-offset-2 hover:text-red-950"
                      >
                        {isEn ? 'Firestore Quotas' : 'حدود الحصة المجانية'}
                      </a>
                    </div>
                  )}
                </div>
              )}
              {filteredHighlights.length === 0 ? (
                <div className="text-center py-10 space-y-2 opacity-75">
                  <Highlighter className="w-6 h-6 mx-auto text-[#9A6B2F]" />
                  <p className="text-sm font-medium">
                    {isEn ? 'No saved highlights yet' : 'لا توجد تحديدات محفوظة'}
                  </p>
                  <p className="text-xs leading-relaxed">
                    {isEn
                      ? 'Select any line while reading or use Draw to Mark, then pick a color to save and revisit it anytime.'
                      : 'ظلّل أي سطر يعجبك أثناء القراءة أو استخدم «تحديد بالرسم»، واختر لون المارك لحفظه هنا والعودة إليه في أي وقت.'}
                  </p>
                </div>
              ) : (
                filteredHighlights.map((hl) => {
                  const st =
                    HIGHLIGHT_COLOR_STYLES[hl.color] ||
                    HIGHLIGHT_COLOR_STYLES.amber;
                  return (
                    <div
                      key={hl.id}
                      className={`p-3.5 border ${theme.border} space-y-2.5`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className={`w-3.5 h-3.5 border ${st.swatch}`} />
                          <span className="text-[11px] font-medium tabular-nums">
                            {isEn ? `Page ${hl.pageNumber}` : `صفحة ${hl.pageNumber}`}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          {HIGHLIGHT_COLORS.map((ck) => (
                            <button
                              key={ck}
                              type="button"
                              aria-label={translateHighlightColor(ck, lang)}
                              onClick={() =>
                                saveHighlightColor(
                                  {
                                    pageNumber: hl.pageNumber,
                                    selectedText: hl.selectedText,
                                    rects: hl.rects,
                                    existingHighlightId: hl.id,
                                  },
                                  ck
                                )
                              }
                              className={`w-3.5 h-3.5 border ${HIGHLIGHT_COLOR_STYLES[ck].swatch} cursor-pointer ${
                                hl.color === ck ? 'ring-1 ring-[#1C1917]' : 'opacity-60 hover:opacity-100'
                              }`}
                            />
                          ))}
                        </div>
                      </div>

                      <p className="text-xs leading-relaxed line-clamp-4">
                        {hl.selectedText ||
                          (isEn
                            ? 'Saved visual highlight on page'
                            : 'تحديد بصري محفوظ على الصفحة')}
                      </p>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            scrollToPage(hl.pageNumber);
                            if (window.innerWidth < 640) {
                              setHighlightsOpen(false);
                            }
                          }}
                          className="text-[11px] font-medium text-[#9A6B2F] hover:underline cursor-pointer"
                        >
                          {isEn ? 'Go to Page' : 'الانتقال للصفحة'}
                        </button>
                        <span className="opacity-30">·</span>
                        <button
                          type="button"
                          onClick={() =>
                            handleListen({
                              text: hl.selectedText,
                              pageNumber: hl.pageNumber,
                              rects: hl.rects,
                            })
                          }
                          className="inline-flex items-center gap-1 text-[11px] font-medium hover:text-[#9A6B2F] cursor-pointer"
                        >
                          <Volume2 className="w-3 h-3" />
                          <span>{isEn ? 'Listen' : 'استماع'}</span>
                        </button>
                        <span className="opacity-30">·</span>
                        <button
                          type="button"
                          onClick={() => handleDeleteHighlight(hl.id)}
                          className="text-[11px] text-red-700 hover:underline cursor-pointer"
                        >
                          {isEn ? 'Delete' : 'حذف'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Integrated Side Advisor Panel Inside Wide Reader */}
        {advisorOpen && (
          <aside
            className={`fixed inset-0 z-30 sm:static sm:inset-auto sm:z-auto w-full sm:w-[400px] lg:w-[440px] border-s ${theme.border} ${theme.bar} flex flex-col shrink-0`}
          >
            <div
              className={`px-4 py-3 border-b ${theme.border} flex items-center justify-between gap-2 shrink-0`}
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[#9A6B2F]">
                  {isEn ? 'Reader Advisor' : 'المستشار أثناء القراءة'}
                </p>
                <p className="text-[11px] opacity-70 truncate">
                  {isEn
                    ? `Page ${currentPage} of "${book.title}"`
                    : `صفحة ${currentPage} من «${book.title}»`}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={extractingPage || advisorStreaming || !pdfDoc}
                  onClick={handleExplainCurrentPage}
                  className="px-3 py-1.5 text-xs font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] disabled:opacity-50 cursor-pointer whitespace-nowrap touch-manipulation"
                >
                  {extractingPage
                    ? isEn
                      ? 'Reading page...'
                      : 'يستخرج النص...'
                    : isEn
                      ? 'Explain This Page'
                      : 'اشرح هذه الصفحة'}
                </button>
                <button
                  type="button"
                  onClick={() => setAdvisorOpen(false)}
                  aria-label={
                    isEn
                      ? 'Close Advisor and return to reading'
                      : 'إغلاق نافذة المستشار والعودة للقراءة'
                  }
                  className="sm:hidden p-1.5 border border-stone-400/40 hover:bg-stone-500/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div
              ref={advisorScrollRef}
              className="flex-1 overflow-y-auto p-4 space-y-4"
            >
              {advisorMessages.length === 0 ? (
                <div className="text-center py-8 space-y-4">
                  <div className="space-y-2 opacity-85">
                    <p className="font-editorial text-xl">
                      {isEn
                        ? `Advisor is reading page ${currentPage} with you`
                        : `المستشار يقرأ معك صفحة ${currentPage}`}
                    </p>
                    <p className="text-xs leading-relaxed">
                      {isEn
                        ? 'It can read both the page image and text directly; tap a quick button or ask about any line below.'
                        : 'يمكنه قراءة صورة الصفحة ونصها مباشرةً؛ اضغط أحد الأزرار أو اسأله عن أي سطر غير واضح أدناه.'}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2 text-start">
                    <button
                      type="button"
                      disabled={extractingPage || advisorStreaming || !pdfDoc}
                      onClick={handleExplainCurrentPage}
                      className={`px-3.5 py-2.5 text-xs font-medium border ${theme.border} hover:border-[#9A6B2F] transition-colors cursor-pointer disabled:opacity-50 text-start`}
                    >
                      {isEn
                        ? `Explain page ${currentPage} in full depth & clarity`
                        : `اشرح صفحة ${currentPage} بالكامل بعمق ووضوح`}
                    </button>
                    <button
                      type="button"
                      disabled={extractingPage || advisorStreaming || !pdfDoc}
                      onClick={() =>
                        sendAdvisorMessage(
                          isEn
                            ? `Summarize the key ideas and practical takeaways on page ${currentPage} only in clear bullet points.`
                            : `لخّص لي أهم الأفكار والنقاط العملية في صفحة ${currentPage} فقط في نقاط واضحة.`,
                          'explain'
                        )
                      }
                      className={`px-3.5 py-2.5 text-xs font-medium border ${theme.border} hover:border-[#9A6B2F] transition-colors cursor-pointer disabled:opacity-50 text-start`}
                    >
                      {isEn
                        ? 'Summarize key points on this page'
                        : 'لخّص أهم نقاط هذه الصفحة'}
                    </button>
                    <button
                      type="button"
                      disabled={extractingPage || advisorStreaming || !pdfDoc}
                      onClick={() =>
                        sendAdvisorMessage(
                          isEn
                            ? `Simplify the writing on page ${currentPage} in very approachable language with a relatable real-life example.`
                            : `بسّط لي الكلام المكتوب في صفحة ${currentPage} بأسلوب سهل جداً مع مثال واقعي قريب.`,
                          'apply'
                        )
                      }
                      className={`px-3.5 py-2.5 text-xs font-medium border ${theme.border} hover:border-[#9A6B2F] transition-colors cursor-pointer disabled:opacity-50 text-start`}
                    >
                      {isEn
                        ? 'Simplify with a real-life example'
                        : 'بسّط الصفحة بمثال واقعي'}
                    </button>
                  </div>
                </div>
              ) : (
                advisorMessages.map((msg, idx) => (
                  <div
                    key={msg.id}
                    className={`p-3.5 text-xs sm:text-sm leading-relaxed border ${theme.border} ${
                      msg.role === 'user' ? 'bg-stone-500/10' : 'bg-transparent'
                    }`}
                  >
                    <p className="text-[11px] font-semibold text-[#9A6B2F] mb-1.5">
                      {msg.role === 'user'
                        ? isEn
                          ? 'You'
                          : 'أنت'
                        : isEn
                          ? 'Intellectual Advisor'
                          : 'المستشار الفكري'}
                    </p>
                    {msg.role === 'assistant' ? (
                      msg.content ? (
                        <FormattedAdvisorText text={msg.content} compact />
                      ) : (
                        <p className="text-xs opacity-75">
                          {extractingPage
                            ? isEn
                              ? `Reading page ${currentPage}...`
                              : `يقرأ صفحة ${currentPage}...`
                            : isEn
                              ? 'Writing explanation...'
                              : 'يكتب الشرح الآن...'}
                        </p>
                      )
                    ) : (
                      <div className="whitespace-pre-wrap leading-6">
                        {msg.content}
                      </div>
                    )}
                    {msg.role === 'assistant' &&
                      msg.content.trim() &&
                      !advisorStreaming && (
                        <div className="mt-3 flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              handleListen({
                                text: msg.content.slice(0, 1400),
                                pageNumber: currentPage,
                              })
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#9A6B2F] hover:underline cursor-pointer"
                          >
                            <Volume2 className="w-3 h-3" />
                            <span>
                              {isEn ? 'Listen to Explanation' : 'استماع للشرح'}
                            </span>
                          </button>

                          {canSaveInsights && (
                            <button
                              type="button"
                              disabled={Boolean(savedMsgIds[msg.id])}
                              onClick={() => {
                                const saveCurrentInsight = async () => {
                                  setAdvisorError(null);
                                  setAdvisorErrorIsQuota(false);
                                  const prevUser = [...advisorMessages]
                                    .slice(0, idx)
                                    .reverse()
                                    .find((m) => m.role === 'user');
                                  try {
                                    await onSaveInsight(
                                      book.title,
                                      prevUser?.content ||
                                        (isEn
                                          ? `Page ${currentPage}`
                                          : `صفحة ${currentPage}`),
                                      msg.content
                                    );
                                    lastAdvisorRetryRef.current = null;
                                    setSavedMsgIds((p) => ({
                                      ...p,
                                      [msg.id]: true,
                                    }));
                                  } catch (err) {
                                    lastAdvisorRetryRef.current = saveCurrentInsight;
                                    setAdvisorErrorIsQuota(
                                      isQuotaExceededError(err)
                                    );
                                    setAdvisorError(
                                      formatFirestoreUiError(
                                        err,
                                        isEn,
                                        isEn
                                          ? 'Could not save note right now.'
                                          : 'تعذر حفظ الشرح في ملاحظاتك حالياً.'
                                      )
                                    );
                                  }
                                };
                                void saveCurrentInsight();
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#9A6B2F] hover:underline cursor-pointer"
                            >
                              {savedMsgIds[msg.id] ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  <span>{isEn ? 'Saved' : 'تم الحفظ'}</span>
                                </>
                              ) : (
                                <>
                                  <BookmarkPlus className="w-3 h-3" />
                                  <span>
                                    {isEn ? 'Save to My Notes' : 'حفظ في ملاحظاتي'}
                                  </span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      )}
                  </div>
                ))
              )}

              {advisorError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 border border-red-300 text-xs text-red-950 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                      <span>{advisorError}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {lastAdvisorRetryRef.current && (
                        <button
                          type="button"
                          disabled={retryingAdvisor || advisorStreaming}
                          onClick={async () => {
                            setRetryingAdvisor(true);
                            try {
                              if (advisorErrorIsQuota) {
                                await retryFirestoreConnection(isEn);
                              }
                              await lastAdvisorRetryRef.current?.();
                            } finally {
                              setRetryingAdvisor(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${retryingAdvisor ? 'animate-spin' : ''}`}
                          />
                          <span>{isEn ? 'Retry' : 'إعادة المحاولة'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAdvisorError(null);
                          setAdvisorErrorIsQuota(false);
                        }}
                        className="px-2 py-1 border border-red-200 bg-white text-[11px] text-red-900 hover:bg-red-100 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        {isEn ? 'Dismiss' : 'إغلاق'}
                      </button>
                    </div>
                  </div>
                  {advisorErrorIsQuota && (
                    <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-red-200/80 text-[11px]">
                      <a
                        href={FIRESTORE_CONSOLE_UPGRADE_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-red-950 underline underline-offset-2 hover:text-[#9A6B2F]"
                      >
                        {isEn
                          ? 'Upgrade Firebase Plan (Blaze)'
                          : 'ترقية خطة Firebase (Blaze)'}
                      </a>
                      <a
                        href={FIRESTORE_PRICING_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="text-red-800 underline underline-offset-2 hover:text-red-950"
                      >
                        {isEn ? 'Firestore Quotas' : 'حدود الحصة المجانية'}
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (advisorStreaming) {
                  stopAdvisorStreaming();
                } else {
                  sendAdvisorMessage();
                }
              }}
              className={`p-3 border-t ${theme.border} flex items-end gap-2 shrink-0`}
            >
              <textarea
                rows={2}
                value={advisorInput}
                onChange={(e) => setAdvisorInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendAdvisorMessage();
                  }
                }}
                placeholder={
                  isEn
                    ? `Ask about any line on page ${currentPage} or request a simpler explanation...`
                    : `اسأل عن أي عبارة في صفحة ${currentPage} أو اطلب تبسيطها...`
                }
                className={`flex-1 min-w-0 px-3 py-2 border ${theme.border} bg-transparent text-sm sm:text-xs focus:outline-none focus:border-[#9A6B2F] resize-none`}
              />
              {advisorStreaming ? (
                <button
                  type="submit"
                  className="p-2.5 bg-red-800 text-white hover:bg-red-900 cursor-pointer shrink-0 touch-manipulation"
                  aria-label={isEn ? 'Stop explanation' : 'إيقاف الشرح'}
                  title={isEn ? 'Stop' : 'إيقاف'}
                >
                  <Square className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={extractingPage || !advisorInput.trim()}
                  className="p-2.5 bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] disabled:opacity-50 cursor-pointer shrink-0 touch-manipulation"
                  aria-label={isEn ? 'Send' : 'إرسال'}
                >
                  <Send className="w-4 h-4" />
                </button>
              )}
            </form>
          </aside>
        )}
      </div>
    </div>
  );
};
