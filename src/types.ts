export type CoverTheme = 'mindset' | 'positivity' | 'resilience' | 'classic';

export type SortOrder = 'strongest' | 'weakest';

export type AdvisorIntent = 'explain' | 'recommend' | 'apply' | 'general';

export interface BookRecord {
  id: string;
  ownerId: string;
  title: string;
  author: string;
  category: string;
  strengthScore: number;
  summary: string;
  favoriteQuote: string;
  coverTheme: CoverTheme;
  coverImageId?: string;
  pdfId?: string;
  pdfFileName?: string;
  pdfSizeBytes?: number;
  lastReadPage?: number;
  totalPages?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
  isDemo?: boolean;
}

export interface BookFormInput {
  title: string;
  author: string;
  category: string;
  strengthScore: number;
  summary: string;
  favoriteQuote: string;
  coverTheme: CoverTheme;
  coverImageId: string;
  pdfId: string;
  pdfFileName: string;
  pdfSizeBytes: number;
  lastReadPage: number;
  totalPages: number;
}

export interface SavedInsightRecord {
  id: string;
  ownerId: string;
  bookTitle: string;
  passage: string;
  explanation: string;
  createdAt?: unknown;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  bookTitle?: string;
  intent?: AdvisorIntent;
}

export type HighlightColor = 'amber' | 'emerald' | 'sky' | 'rose' | 'violet';

export interface HighlightRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BookHighlightRecord {
  id: string;
  ownerId: string;
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  color: HighlightColor;
  selectedText: string;
  rects: HighlightRect[];
  note: string;
  createdAt?: unknown;
}

export interface PlatformMemberRecord {
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string;
  signInCount: number;
  firstSignInAt?: unknown;
  lastSignInAt?: unknown;
}

export type ExamStatusMode = 'auto' | 'force_open' | 'force_closed';

export type ExamAttemptStatus =
  | 'in_progress'
  | 'locked'
  | 'reentry_granted'
  | 'permanently_closed'
  | 'submitted';

export interface BookProgressRecord {
  id: string;
  uid: string;
  bookId: string;
  lastReadPage: number;
  totalPages: number;
  completed: boolean;
  completedAtMs: number;
  updatedAt?: unknown;
}

export interface ExamQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex: number;
}

export interface BookExamRecord {
  id: string;
  bookId: string;
  bookTitle: string;
  title: string;
  description: string;
  statusMode: ExamStatusMode;
  opensAtMs: number;
  closesAtMs: number;
  durationMinutes: number;
  pointsPerQuestion: number;
  questions: ExamQuestion[];
  updatedBy: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamAttemptRecord {
  id: string;
  bookId: string;
  bookTitle: string;
  uid: string;
  userEmail: string;
  userName: string;
  studentName?: string;
  studentPhone?: string;
  status: ExamAttemptStatus;
  answers: Record<string, number>;
  currentQuestionIndex: number;
  correctCount: number;
  totalQuestions: number;
  pointsPerQuestion: number;
  coinsEarned: number;
  violationCount: number;
  reentryGrantedCount: number;
  lockReason: string;
  screenShareActive: boolean;
  fullscreenActive: boolean;
  startedAtMs: number;
  submittedAtMs: number;
  lastHeartbeatMs: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserWalletRecord {
  uid: string;
  displayName: string;
  studentPhone?: string;
  totalCoins: number;
  examsCompleted: number;
  totalCorrectAnswers: number;
  claimedAttemptIds: string[];
  lastAttemptId: string;
  updatedAt?: unknown;
}

export interface LiveProctorEvent {
  atMs: number;
  text: string;
}

export interface LiveProctorSession {
  attemptId: string;
  bookId: string;
  bookTitle: string;
  uid: string;
  userEmail: string;
  userName: string;
  studentPhone?: string;
  status: ExamAttemptStatus | string;
  currentQuestionIndex: number;
  totalQuestions: number;
  answeredCount: number;
  violationCount: number;
  lockReason: string;
  screenShareActive: boolean;
  fullscreenActive: boolean;
  leftPlatform?: boolean;
  lastExitAtMs?: number;
  lastExitReason?: string;
  cursorX: number;
  cursorY: number;
  frameSource: 'display' | 'viewport';
  latestFrameDataUrl?: string;
  lastFrameAtMs: number;
  connected: boolean;
  lastSeenMs: number;
  recentEvents: LiveProctorEvent[];
}

export const HIGHLIGHT_COLOR_STYLES: Record<
  HighlightColor,
  { label: string; swatch: string; overlay: string; border: string }
> = {
  amber: {
    label: 'ذهبي دافئ',
    swatch: 'bg-amber-300 border-amber-500',
    overlay: 'bg-amber-300/38',
    border: 'border-amber-500/70',
  },
  emerald: {
    label: 'أخضر هادئ',
    swatch: 'bg-emerald-300 border-emerald-600',
    overlay: 'bg-emerald-300/35',
    border: 'border-emerald-600/70',
  },
  sky: {
    label: 'أزرق سماوي',
    swatch: 'bg-sky-300 border-sky-600',
    overlay: 'bg-sky-300/35',
    border: 'border-sky-600/70',
  },
  rose: {
    label: 'وردي ناعم',
    swatch: 'bg-rose-300 border-rose-500',
    overlay: 'bg-rose-300/35',
    border: 'border-rose-500/70',
  },
  violet: {
    label: 'بنفسجي لطيف',
    swatch: 'bg-violet-300 border-violet-500',
    overlay: 'bg-violet-300/35',
    border: 'border-violet-500/70',
  },
};

export function getStrengthLabel(
  score: number,
  lang: 'ar' | 'en' = 'ar'
): string {
  if (lang === 'en') {
    if (score >= 90) return 'Foundational Classic';
    if (score >= 75) return 'Deep & Direct Impact';
    if (score >= 55) return 'Balanced Mindset Read';
    return 'Gentle Starter';
  }
  if (score >= 90) return 'مرجع تأسيسي راسخ';
  if (score >= 75) return 'أثر عميق ومباشر';
  if (score >= 55) return 'إضافة فكرية متزنة';
  return 'مدخل تمهيدي خفيف';
}
