import type { BookExamRecord, ExamAttemptStatus } from '../types';
import type { AppLang } from './i18n';

export type ExamAvailabilityState =
  | 'open'
  | 'scheduled_upcoming'
  | 'scheduled_ended'
  | 'closed_by_admin'
  | 'no_questions';

export interface ExamAvailability {
  state: ExamAvailabilityState;
  isOpen: boolean;
  label: string;
  detail: string;
}

export function evaluateExamAvailability(
  exam: BookExamRecord,
  nowMs: number,
  lang: AppLang
): ExamAvailability {
  const isEn = lang === 'en';
  if (!exam.questions || exam.questions.length === 0) {
    return {
      state: 'no_questions',
      isOpen: false,
      label: isEn ? 'In Preparation' : 'قيد الإعداد',
      detail: isEn
        ? 'No questions have been published yet.'
        : 'لم تُضف أسئلة لهذه المسابقة بعد.',
    };
  }

  if (exam.statusMode === 'force_closed') {
    return {
      state: 'closed_by_admin',
      isOpen: false,
      label: isEn ? 'Closed by Admin' : 'مغلقة من المشرف',
      detail: isEn
        ? 'The Admin has temporarily closed this contest.'
        : 'أغلق المشرف هذه المسابقة حالياً.',
    };
  }

  if (exam.statusMode === 'force_open') {
    return {
      state: 'open',
      isOpen: true,
      label: isEn ? 'Open Now' : 'مفتوحة الآن',
      detail: isEn
        ? 'Contest is manually opened by the Admin.'
        : 'المسابقة مفتوحة الآن بتحكم مباشر من المشرف.',
    };
  }

  // statusMode === 'auto' (scheduled window)
  if (exam.opensAtMs > 0 && nowMs < exam.opensAtMs) {
    return {
      state: 'scheduled_upcoming',
      isOpen: false,
      label: isEn ? 'Scheduled' : 'مجدولة للفتح',
      detail: isEn
        ? `Opens at ${formatScheduleDateTime(exam.opensAtMs, lang)}`
        : `تُفتح في ${formatScheduleDateTime(exam.opensAtMs, lang)}`,
    };
  }

  if (exam.closesAtMs > 0 && nowMs > exam.closesAtMs) {
    return {
      state: 'scheduled_ended',
      isOpen: false,
      label: isEn ? 'Time Ended' : 'انتهى وقت المسابقة',
      detail: isEn
        ? `Closed at ${formatScheduleDateTime(exam.closesAtMs, lang)}`
        : `أُغلقت في ${formatScheduleDateTime(exam.closesAtMs, lang)}`,
    };
  }

  return {
    state: 'open',
    isOpen: true,
    label: isEn ? 'Open Now' : 'مفتوحة الآن',
    detail:
      exam.closesAtMs > 0
        ? isEn
          ? `Open until ${formatScheduleDateTime(exam.closesAtMs, lang)}`
          : `متاحة حتى ${formatScheduleDateTime(exam.closesAtMs, lang)}`
        : isEn
          ? 'Open for readers who completed the book.'
          : 'متاحة الآن لمن أتمّ قراءة الكتاب.',
  };
}

export function formatScheduleDateTime(ms: number, lang: AppLang): string {
  if (!ms) return lang === 'en' ? 'Not set' : 'غير محدد';
  try {
    return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export function toDatetimeLocalValue(ms: number): string {
  if (!ms || ms <= 0) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(val: string): number {
  if (!val.trim()) return 0;
  const parsed = new Date(val).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getProctorWebSocketUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/proctor`;
}

export function translateAttemptStatus(
  status: ExamAttemptStatus | string,
  lang: AppLang
): string {
  const isEn = lang === 'en';
  switch (status) {
    case 'in_progress':
      return isEn ? 'In Exam (Live)' : 'يمتحن الآن (مباشر)';
    case 'locked':
      return isEn ? 'Locked (Exited)' : 'مغلق بسبب الخروج';
    case 'reentry_granted':
      return isEn ? 'Re-entry Approved' : 'مسموح له بالدخول مجدداً';
    case 'permanently_closed':
      return isEn ? 'Closed by Admin' : 'مغلق نهائياً من المشرف';
    case 'submitted':
      return isEn ? 'Submitted' : 'تم تسليم الإجابات';
    default:
      return status;
  }
}

/**
 * Detects whether a captured MediaStream video frame is completely black / protected
 * (which can happen on mobile or hardware-accelerated DRM surfaces) so we don't send black frames.
 */
export function isCanvasFrameMostlyBlack(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    const cols = 6;
    const rows = 4;
    let brightPixels = 0;
    for (let r = 1; r <= rows; r += 1) {
      for (let c = 1; c <= cols; c += 1) {
        const px = Math.floor((width * c) / (cols + 1));
        const py = Math.floor((height * r) / (rows + 1));
        const data = ctx.getImageData(px, py, 1, 1).data;
        const lum = data[0] + data[1] + data[2];
        if (lum > 24) {
          brightPixels += 1;
        }
      }
    }
    return brightPixels === 0;
  } catch {
    return false;
  }
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

/**
 * Renders a crisp real-time visual mirror frame of the examinee's active exam screen
 * (with Arabic RTL & English support, current question, options, selected answer, touch/cursor dot, and timer)
 * used whenever native OS getDisplayMedia video capture is unavailable on phones or constrained iframes.
 */
export function renderExamViewportMirrorFrame(params: {
  userName: string;
  bookTitle: string;
  questionIndex: number;
  totalQuestions: number;
  questionPrompt: string;
  options: string[];
  selectedOption?: number;
  answeredCount: number;
  remainingSeconds: number;
  cursorX: number;
  cursorY: number;
  fullscreenActive: boolean;
  status: string;
}): string {
  const canvas = document.createElement('canvas');
  canvas.width = 760;
  canvas.height = 460;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const isArabic =
    containsArabic(params.questionPrompt) ||
    containsArabic(params.bookTitle) ||
    params.options.some((o) => containsArabic(o));

  // Background
  ctx.fillStyle = '#FAF7F2';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Header bar
  ctx.fillStyle = '#1C1917';
  ctx.fillRect(0, 0, canvas.width, 52);

  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FAF7F2';
  ctx.font = 'bold 14px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    `${params.userName.slice(0, 26)} · ${params.bookTitle.slice(0, 30)}`,
    18,
    26
  );

  ctx.fillStyle = params.fullscreenActive ? '#4ADE80' : '#FBBF24';
  ctx.font = 'bold 13px monospace';
  const timerStr = `${formatDurationClock(params.remainingSeconds)} | ${params.questionIndex + 1}/${params.totalQuestions}`;
  const tw = ctx.measureText(timerStr).width;
  ctx.fillText(timerStr, canvas.width - tw - 18, 26);

  // Status strip
  ctx.fillStyle = '#F2ECE1';
  ctx.fillRect(0, 52, canvas.width, 30);
  ctx.fillStyle = '#57534E';
  ctx.font = '12px sans-serif';
  ctx.fillText(
    `Fullscreen: ${params.fullscreenActive ? 'ON' : 'MOBILE/VIEW'}   |   Answered: ${params.answeredCount}/${params.totalQuestions}   |   Status: ${params.status}`,
    18,
    67
  );

  // Question Card
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#D6D3D1';
  ctx.lineWidth = 1;
  ctx.fillRect(22, 96, canvas.width - 44, 342);
  ctx.strokeRect(22, 96, canvas.width - 44, 342);

  // Prompt
  ctx.direction = isArabic ? 'rtl' : 'ltr';
  ctx.textAlign = isArabic ? 'right' : 'left';
  ctx.fillStyle = '#1C1917';
  ctx.font = 'bold 16px sans-serif';

  const promptAnchorX = isArabic ? canvas.width - 44 : 44;
  const words = (params.questionPrompt || '').split(/\s+/);
  let line = '';
  let y = 124;
  const maxWidth = canvas.width - 92;
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, promptAnchorX, y);
      line = w;
      y += 23;
      if (y > 175) break;
    } else {
      line = test;
    }
  }
  if (line && y <= 185) {
    ctx.fillText(line, promptAnchorX, y);
  }

  // Options
  const optStartY = 198;
  const rowH = 40;
  params.options.slice(0, 5).forEach((opt, idx) => {
    const oy = optStartY + idx * (rowH + 8);
    const isSelected = params.selectedOption === idx;
    ctx.fillStyle = isSelected ? '#FBF5EA' : '#FAF7F2';
    ctx.strokeStyle = isSelected ? '#9A6B2F' : '#E7E5E4';
    ctx.lineWidth = isSelected ? 2 : 1;
    ctx.fillRect(42, oy, canvas.width - 84, rowH);
    ctx.strokeRect(42, oy, canvas.width - 84, rowH);

    const optIsAr = containsArabic(opt);
    ctx.direction = optIsAr ? 'rtl' : 'ltr';
    ctx.textAlign = optIsAr ? 'right' : 'left';
    ctx.fillStyle = isSelected ? '#9A6B2F' : '#1C1917';
    ctx.font = isSelected ? 'bold 13px sans-serif' : '13px sans-serif';
    const textX = optIsAr ? canvas.width - 58 : 58;
    ctx.fillText(
      `${isSelected ? '●' : '○'}  ${opt.slice(0, 74)}`,
      textX,
      oy + rowH / 2
    );
  });

  // Live cursor / touch pointer overlay
  const cx = Math.max(10, Math.min(canvas.width - 10, params.cursorX * canvas.width));
  const cy = Math.max(10, Math.min(canvas.height - 10, params.cursorY * canvas.height));
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(220, 38, 38, 0.25)';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#DC2626';
  ctx.fill();

  return canvas.toDataURL('image/jpeg', 0.68);
}
