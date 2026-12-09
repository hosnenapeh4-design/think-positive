import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Award,
  BookOpen,
  BookPlus,
  CheckCircle2,
  Clock,
  Coins,
  ImagePlus,
  Lock,
  LogIn,
  LogOut,
  Mail,
  Maximize2,
  MessageSquare,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  Users,
  Volume2,
} from 'lucide-react';
import defaultHeroLibraryImg from './assets/images/hero_editorial_library_1796502982411.jpg';
import { AddBookModal } from './components/AddBookModal';
import { AdvisorWorkspace } from './components/AdvisorWorkspace';
import { BookCoverArt } from './components/BookCoverArt';
import { BookDetailModal } from './components/BookDetailModal';
import { ContestBuilderModal } from './components/ContestBuilderModal';
import { ContestProctorConsole } from './components/ContestProctorConsole';
import { FormattedAdvisorText } from './components/FormattedAdvisorText';
import { Header } from './components/Header';
import { PdfReaderModal } from './components/PdfReaderModal';
import { ProctoredExamModal } from './components/ProctoredExamModal';
import { BOOK_CATEGORIES, CURATED_STARTER_BOOKS } from './data/curatedBooks';
import {
  evaluateExamAvailability,
  formatScheduleDateTime,
  translateAttemptStatus,
} from './lib/examUtils';
import {
  auth,
  db,
  FIRESTORE_CONSOLE_UPGRADE_URL,
  FIRESTORE_PRICING_URL,
  formatFirestoreUiError,
  generateSafeDocId,
  getQuotaErrorMessage,
  isAdminUser,
  isFirestoreWriteQuotaExhausted,
  isQuotaExceededError,
  logFirestoreError,
  markFirestoreQuotaExhausted,
  OperationType,
  raceWriteWithTimeout,
  resetFirestoreQuotaFlag,
  signInWithGoogle,
  signOutUser,
  subscribeFirestoreQuotaState,
  testConnection,
} from './lib/firebase';
import {
  deleteBookCover,
  extractCoverBlobFromPdfId,
  normalizeImageFileToCoverBlob,
  uploadCoverBlob,
  useCoverImageSrc,
} from './lib/coverStorage';
import {
  deleteBookPdf,
  uploadBookPdf,
} from './lib/pdfStorage';
import {
  formatLocalizedDateTime,
  translateCategory,
  translateOwnerTitle,
  useLanguage,
} from './lib/i18n';
import {
  getStrengthLabel,
  type BookExamRecord,
  type BookFormInput,
  type BookProgressRecord,
  type BookRecord,
  type ExamAttemptRecord,
  type ExamQuestion,
  type ExamStatusMode,
  type PlatformMemberRecord,
  type SavedInsightRecord,
  type SortOrder,
  type UserWalletRecord,
} from './types';

function toTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'object' && value !== null) {
    const maybeTs = value as { toMillis?: () => number; seconds?: number };
    if (typeof maybeTs.toMillis === 'function') {
      return maybeTs.toMillis();
    }
    if (typeof maybeTs.seconds === 'number') {
      return maybeTs.seconds * 1000;
    }
  }
  return 0;
}

export default function App() {
  const { lang } = useLanguage();
  const isEn = lang === 'en';
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [heroRetryCount, setHeroRetryCount] = useState(0);

  const [books, setBooks] = useState<BookRecord[]>([]);
  const [booksLoading, setBooksLoading] = useState(true);
  const [booksError, setBooksError] = useState<string | null>(null);
  const [libraryActionError, setLibraryActionError] = useState<string | null>(null);
  const [savedInsights, setSavedInsights] = useState<SavedInsightRecord[]>([]);
  const [insightsActionError, setInsightsActionError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('الكل');
  const [sortOrder, setSortOrder] = useState<SortOrder>('strongest');

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [defaultBookCategory, setDefaultBookCategory] = useState<string | undefined>(undefined);
  const [editingBook, setEditingBook] = useState<BookRecord | null>(null);
  const [detailBook, setDetailBook] = useState<BookRecord | null>(null);
  const [readingBook, setReadingBook] = useState<BookRecord | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [seedingStarter, setSeedingStarter] = useState(false);

  const [advisorBookId, setAdvisorBookId] = useState<string>('');
  const [advisorPrefill, setAdvisorPrefill] = useState<string>('');

  const [ownerName, setOwnerName] = useState<string>('Fady Hosne');
  const [ownerTitle, setOwnerTitle] = useState<string>('صانع ومالك المنصة');
  const [heroImageId, setHeroImageId] = useState<string>('');
  const [heroImageFit, setHeroImageFit] = useState<'contain' | 'cover'>('contain');
  const [heroImageSize, setHeroImageSize] = useState<number>(100);
  const [savingHeroLayout, setSavingHeroLayout] = useState(false);
  const [uploadingHeroImage, setUploadingHeroImage] = useState(false);
  const [heroImageError, setHeroImageError] = useState<string | null>(null);
  const [isEditingOwner, setIsEditingOwner] = useState(false);
  const [ownerNameDraft, setOwnerNameDraft] = useState<string>('Fady Hosne');
  const [ownerTitleDraft, setOwnerTitleDraft] = useState<string>('صانع ومالك المنصة');
  const [savingOwner, setSavingOwner] = useState(false);
  const [ownerError, setOwnerError] = useState<string | null>(null);
  const heroLayoutTimerRef = useRef<number | null>(null);

  const [platformMembers, setPlatformMembers] = useState<PlatformMemberRecord[]>([]);
  const [membersSearch, setMembersSearch] = useState('');
  const syncedSignInUidRef = useRef<string | null>(null);

  const [bookProgressMap, setBookProgressMap] = useState<
    Record<string, BookProgressRecord>
  >({});
  const [bookExamsMap, setBookExamsMap] = useState<
    Record<string, BookExamRecord>
  >({});
  const [examAttemptsList, setExamAttemptsList] = useState<ExamAttemptRecord[]>(
    []
  );
  const [walletsList, setWalletsList] = useState<UserWalletRecord[]>([]);
  const [myWallet, setMyWallet] = useState<UserWalletRecord | null>(null);

  const [isContestBuilderOpen, setIsContestBuilderOpen] = useState(false);
  const [contestBuilderBookId, setContestBuilderBookId] = useState<
    string | undefined
  >(undefined);
  const [activeContestBook, setActiveContestBook] = useState<BookRecord | null>(
    null
  );
  const [quickExamStatusBusyId, setQuickExamStatusBusyId] = useState<
    string | null
  >(null);
  const [contestActionError, setContestActionError] = useState<string | null>(
    null
  );
  const [quotaExhaustedBanner, setQuotaExhaustedBanner] = useState(() =>
    isFirestoreWriteQuotaExhausted()
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const isAdmin = isAdminUser(user);
  const isVerifiedUser = Boolean(user && user.emailVerified);
  const uid = user?.uid ?? null;
  const isEnRef = useRef(isEn);
  isEnRef.current = isEn;
  const { src: resolvedHeroCoverSrc, loading: resolvedHeroCoverLoading } =
    useCoverImageSrc(heroImageId || undefined);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    return subscribeFirestoreQuotaState((exhausted) => {
      setQuotaExhaustedBanner(exhausted);
    });
  }, []);

  useEffect(() => {
    testConnection();
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Track every verified email sign-in so the Admin sees who registered on the platform
  useEffect(() => {
    if (!authReady) return;
    if (!user || !user.uid || !user.email || !user.emailVerified) {
      syncedSignInUidRef.current = null;
      return;
    }

    if (syncedSignInUidRef.current === user.uid) return;
    syncedSignInUidRef.current = user.uid;

    let cancelled = false;
    const syncMemberRecord = async () => {
      const memberPath = `platformMembers/${user.uid}`;
      const memberRef = doc(db, 'platformMembers', user.uid);
      const safeEmail = (user.email || '').slice(0, 200);
      const safeName = (
        user.displayName ||
        safeEmail.split('@')[0] ||
        'قارئ'
      ).slice(0, 160);
      const safePhoto = (user.photoURL || '').slice(0, 500);

      if (isFirestoreWriteQuotaExhausted()) return;
      const memberLocalKey = `tp_member_synced_${user.uid}`;
      try {
        if (
          typeof localStorage !== 'undefined' &&
          localStorage.getItem(memberLocalKey) === '1'
        ) {
          return;
        }
        const snap = await getDoc(memberRef);
        if (cancelled || isFirestoreWriteQuotaExhausted()) return;

        if (!snap.exists()) {
          await setDoc(memberRef, {
            uid: user.uid,
            email: safeEmail,
            displayName: safeName,
            photoUrl: safePhoto,
            signInCount: 1,
            firstSignInAt: serverTimestamp(),
            lastSignInAt: serverTimestamp(),
          });
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(memberLocalKey, '1');
        }
      } catch (error) {
        if (isQuotaExceededError(error)) {
          markFirestoreQuotaExhausted(error);
          return;
        }
        logFirestoreError(error, OperationType.WRITE, memberPath);
      }
    };

    syncMemberRecord();
    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

  // Admin-only listener for registered platform members
  useEffect(() => {
    if (!authReady || !isAdmin) {
      setPlatformMembers([]);
      return;
    }

    const membersPath = 'platformMembers';
    const membersQuery = query(collection(db, membersPath), limit(200));

    const unsubMembers = onSnapshot(
      membersQuery,
      (snapshot) => {
        const list: PlatformMemberRecord[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            uid: String(data.uid || d.id),
            email: String(data.email || ''),
            displayName: String(data.displayName || 'قارئ'),
            photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : '',
            signInCount: Number(data.signInCount || 1),
            firstSignInAt: data.firstSignInAt,
            lastSignInAt: data.lastSignInAt,
          };
        });
        list.sort(
          (a, b) =>
            toTimestampMs(b.lastSignInAt || b.firstSignInAt) -
            toTimestampMs(a.lastSignInAt || a.firstSignInAt)
        );
        setPlatformMembers(list);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, membersPath);
      }
    );

    return unsubMembers;
  }, [authReady, isAdmin]);

  // Books catalog listener (gated behind verified email sign-in)
  useEffect(() => {
    if (!authReady) {
      setBooksLoading(true);
      return;
    }

    if (!isVerifiedUser) {
      setBooks([]);
      setBooksError(null);
      setBooksLoading(false);
      return;
    }

    setBooksLoading(true);
    setBooksError(null);
    const booksPath = 'books';
    const booksQuery = query(collection(db, booksPath), limit(100));

    const unsubBooks = onSnapshot(
      booksQuery,
      (snapshot) => {
        const list: BookRecord[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || ''),
            title: String(data.title || ''),
            author: String(data.author || ''),
            category: String(data.category || 'التفكير الإيجابي'),
            strengthScore: Number(data.strengthScore || 50),
            summary: String(data.summary || ''),
            favoriteQuote: String(data.favoriteQuote || ''),
            coverTheme:
              data.coverTheme === 'mindset' ||
              data.coverTheme === 'positivity' ||
              data.coverTheme === 'resilience' ||
              data.coverTheme === 'classic'
                ? data.coverTheme
                : 'classic',
            coverImageId:
              typeof data.coverImageId === 'string' ? data.coverImageId : '',
            pdfId: typeof data.pdfId === 'string' ? data.pdfId : '',
            pdfFileName:
              typeof data.pdfFileName === 'string' ? data.pdfFileName : '',
            pdfSizeBytes:
              typeof data.pdfSizeBytes === 'number' ? data.pdfSizeBytes : 0,
            lastReadPage:
              typeof data.lastReadPage === 'number' ? data.lastReadPage : 0,
            totalPages:
              typeof data.totalPages === 'number' ? data.totalPages : 0,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          };
        });
        setBooks(list);
        setBooksError(null);
        setBooksLoading(false);
      },
      (error) => {
        setBooksLoading(false);
        logFirestoreError(error, OperationType.LIST, booksPath);
        setBooksError(
          formatFirestoreUiError(
            error,
            isEnRef.current,
            isEnRef.current
              ? 'Could not load the library catalog. Please refresh the page or check permissions.'
              : 'تعذر تحميل قائمة الكتب من قاعدة البيانات. يرجى تحديث الصفحة أو التحقق من الصلاحيات.'
          )
        );
      }
    );

    return unsubBooks;
  }, [authReady, isVerifiedUser]);

  // Personal saved insights listener (scoped to signed-in user)
  useEffect(() => {
    if (!authReady || !uid) {
      setSavedInsights([]);
      return;
    }

    const insightsPath = 'savedInsights';
    const insightsQuery = query(
      collection(db, insightsPath),
      where('ownerId', '==', uid),
      limit(30)
    );

    const unsubInsights = onSnapshot(
      insightsQuery,
      (snapshot) => {
        const list: SavedInsightRecord[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ownerId: String(data.ownerId || uid),
            bookTitle: String(data.bookTitle || ''),
            passage: String(data.passage || ''),
            explanation: String(data.explanation || ''),
            createdAt: data.createdAt,
          };
        });
        setSavedInsights(list);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, insightsPath);
        setInsightsActionError(
          formatFirestoreUiError(
            error,
            isEnRef.current,
            isEnRef.current
              ? 'Could not load your saved notes right now.'
              : 'تعذر تحميل ملاحظاتك المحفوظة حالياً.'
          )
        );
      }
    );

    return unsubInsights;
  }, [authReady, uid]);

  // User book reading progress listener
  useEffect(() => {
    if (!authReady || !uid || !isVerifiedUser) {
      setBookProgressMap({});
      return;
    }

    const progressPath = 'bookProgress';
    const progressQuery = query(
      collection(db, progressPath),
      where('uid', '==', uid),
      limit(200)
    );

    const unsubProgress = onSnapshot(
      progressQuery,
      (snapshot) => {
        const nextMap: Record<string, BookProgressRecord> = {};
        snapshot.docs.forEach((d) => {
          const data = d.data();
          const bId = String(data.bookId || '');
          if (!bId) return;
          nextMap[bId] = {
            id: d.id,
            uid: String(data.uid || uid),
            bookId: bId,
            lastReadPage: Number(data.lastReadPage || 1),
            totalPages: Number(data.totalPages || 0),
            completed: Boolean(data.completed),
            completedAtMs: Number(data.completedAtMs || 0),
            updatedAt: data.updatedAt,
          };
        });
        setBookProgressMap(nextMap);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, progressPath);
      }
    );

    return unsubProgress;
  }, [authReady, uid, isVerifiedUser]);

  // Book contests / exams catalog listener
  useEffect(() => {
    if (!authReady || !isVerifiedUser) {
      setBookExamsMap({});
      return;
    }

    const examsPath = 'bookExams';
    const examsQuery = query(collection(db, examsPath), limit(100));

    const unsubExams = onSnapshot(
      examsQuery,
      (snapshot) => {
        const nextMap: Record<string, BookExamRecord> = {};
        snapshot.docs.forEach((d) => {
          const data = d.data();
          const rawQuestions = Array.isArray(data.questions)
            ? data.questions
            : [];
          const questions: ExamQuestion[] = rawQuestions
            .map((q: unknown, idx: number) => {
              if (!q || typeof q !== 'object') return null;
              const qObj = q as Record<string, unknown>;
              const options = Array.isArray(qObj.options)
                ? qObj.options.map((opt) => String(opt || '')).filter(Boolean)
                : [];
              if (!qObj.prompt || options.length < 2) return null;
              return {
                id: String(qObj.id || `q_${idx}`),
                prompt: String(qObj.prompt || ''),
                options,
                correctIndex: Math.max(
                  0,
                  Math.min(
                    options.length - 1,
                    Math.round(Number(qObj.correctIndex || 0))
                  )
                ),
              };
            })
            .filter((item): item is ExamQuestion => item !== null);

          const statusMode: ExamStatusMode =
            data.statusMode === 'force_open' ||
            data.statusMode === 'force_closed' ||
            data.statusMode === 'auto'
              ? data.statusMode
              : 'auto';

          nextMap[d.id] = {
            id: d.id,
            bookId: String(data.bookId || d.id),
            bookTitle: String(data.bookTitle || ''),
            title: String(data.title || ''),
            description: String(data.description || ''),
            statusMode,
            opensAtMs: Number(data.opensAtMs || 0),
            closesAtMs: Number(data.closesAtMs || 0),
            durationMinutes: Number(data.durationMinutes || 15),
            pointsPerQuestion: Number(data.pointsPerQuestion || 5),
            questions,
            updatedBy: String(data.updatedBy || ''),
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          };
        });
        setBookExamsMap(nextMap);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, examsPath);
        setContestActionError(
          formatFirestoreUiError(
            error,
            isEnRef.current,
            isEnRef.current
              ? 'Could not load book contests right now.'
              : 'تعذر تحميل مسابقات الكتب حالياً.'
          )
        );
      }
    );

    return unsubExams;
  }, [authReady, isVerifiedUser]);

  // Exam attempts listener (Admin sees all examinees; reader sees own attempts)
  useEffect(() => {
    if (!authReady || !uid || !isVerifiedUser) {
      setExamAttemptsList([]);
      return;
    }

    const attemptsPath = 'examAttempts';
    const attemptsQuery = isAdmin
      ? query(collection(db, attemptsPath), limit(300))
      : query(
          collection(db, attemptsPath),
          where('uid', '==', uid),
          limit(100)
        );

    const unsubAttempts = onSnapshot(
      attemptsQuery,
      (snapshot) => {
        const list: ExamAttemptRecord[] = snapshot.docs.map((d) => {
          const data = d.data();
          const rawAnswers =
            data.answers && typeof data.answers === 'object'
              ? (data.answers as Record<string, unknown>)
              : {};
          const answers: Record<string, number> = {};
          Object.entries(rawAnswers).forEach(([k, v]) => {
            if (typeof v === 'number' && Number.isFinite(v)) {
              answers[k] = v;
            }
          });
          return {
            id: d.id,
            bookId: String(data.bookId || ''),
            bookTitle: String(data.bookTitle || ''),
            uid: String(data.uid || ''),
            userEmail: String(data.userEmail || ''),
            userName: String(data.userName || ''),
            studentName:
              typeof data.studentName === 'string'
                ? data.studentName
                : String(data.userName || ''),
            studentPhone:
              typeof data.studentPhone === 'string' ? data.studentPhone : '',
            status:
              data.status === 'locked' ||
              data.status === 'reentry_granted' ||
              data.status === 'permanently_closed' ||
              data.status === 'submitted'
                ? data.status
                : 'in_progress',
            answers,
            currentQuestionIndex: Number(data.currentQuestionIndex || 0),
            correctCount: Number(data.correctCount || 0),
            totalQuestions: Number(data.totalQuestions || 1),
            pointsPerQuestion: Number(data.pointsPerQuestion || 1),
            coinsEarned: Number(data.coinsEarned || 0),
            violationCount: Number(data.violationCount || 0),
            reentryGrantedCount: Number(data.reentryGrantedCount || 0),
            lockReason: String(data.lockReason || ''),
            screenShareActive: Boolean(data.screenShareActive),
            fullscreenActive: Boolean(data.fullscreenActive),
            startedAtMs: Number(data.startedAtMs || 0),
            submittedAtMs: Number(data.submittedAtMs || 0),
            lastHeartbeatMs: Number(data.lastHeartbeatMs || 0),
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          };
        });
        setExamAttemptsList(list);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, attemptsPath);
        setContestActionError(
          formatFirestoreUiError(
            error,
            isEnRef.current,
            isEnRef.current
              ? 'Could not load exam attempts right now.'
              : 'تعذر تحميل محاولات الامتحان حالياً.'
          )
        );
      }
    );

    return unsubAttempts;
  }, [authReady, uid, isVerifiedUser, isAdmin]);

  // User coin wallet listener (own wallet + all wallets for Admin)
  useEffect(() => {
    if (!authReady || !uid || !isVerifiedUser) {
      setMyWallet(null);
      setWalletsList([]);
      return;
    }

    const walletPath = `userWallets/${uid}`;
    const unsubOwnWallet = onSnapshot(
      doc(db, 'userWallets', uid),
      (snap) => {
        if (!snap.exists()) {
          setMyWallet(null);
          return;
        }
        const data = snap.data();
        setMyWallet({
          uid: String(data.uid || uid),
          displayName: String(data.displayName || ''),
          studentPhone:
            typeof data.studentPhone === 'string' ? data.studentPhone : '',
          totalCoins: Number(data.totalCoins || 0),
          examsCompleted: Number(data.examsCompleted || 0),
          totalCorrectAnswers: Number(data.totalCorrectAnswers || 0),
          claimedAttemptIds: Array.isArray(data.claimedAttemptIds)
            ? data.claimedAttemptIds.map((x) => String(x))
            : [],
          lastAttemptId: String(data.lastAttemptId || ''),
          updatedAt: data.updatedAt,
        });
      },
      (error) => {
        logFirestoreError(error, OperationType.GET, walletPath);
      }
    );

    let unsubAllWallets: (() => void) | undefined;
    if (isAdmin) {
      unsubAllWallets = onSnapshot(
        query(collection(db, 'userWallets'), limit(200)),
        (snapshot) => {
          const list: UserWalletRecord[] = snapshot.docs.map((d) => {
            const data = d.data();
            return {
              uid: String(data.uid || d.id),
              displayName: String(data.displayName || ''),
              studentPhone:
                typeof data.studentPhone === 'string' ? data.studentPhone : '',
              totalCoins: Number(data.totalCoins || 0),
              examsCompleted: Number(data.examsCompleted || 0),
              totalCorrectAnswers: Number(data.totalCorrectAnswers || 0),
              claimedAttemptIds: Array.isArray(data.claimedAttemptIds)
                ? data.claimedAttemptIds.map((x) => String(x))
                : [],
              lastAttemptId: String(data.lastAttemptId || ''),
              updatedAt: data.updatedAt,
            };
          });
          setWalletsList(list);
        },
        (error) => {
          logFirestoreError(error, OperationType.LIST, 'userWallets');
        }
      );
    } else {
      setWalletsList([]);
    }

    return () => {
      unsubOwnWallet();
      if (unsubAllWallets) unsubAllWallets();
    };
  }, [authReady, uid, isVerifiedUser, isAdmin]);

  // Public platform creator/owner signature listener
  useEffect(() => {
    const profilePath = 'siteSettings/profile';
    const unsubProfile = onSnapshot(
      doc(db, 'siteSettings', 'profile'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          const name =
            typeof data.ownerName === 'string' && data.ownerName.trim()
              ? data.ownerName
              : 'Fady Hosne';
          const title =
            typeof data.ownerTitle === 'string' && data.ownerTitle.trim()
              ? data.ownerTitle
              : 'صانع ومالك المنصة';
          const customHero =
            typeof data.heroImageId === 'string' ? data.heroImageId : '';
          const nextFit: 'contain' | 'cover' =
            data.heroImageFit === 'contain' || data.heroImageFit === 'cover'
              ? data.heroImageFit
              : customHero
                ? 'contain'
                : 'cover';
          const nextSize =
            typeof data.heroImageSize === 'number' &&
            data.heroImageSize >= 30 &&
            data.heroImageSize <= 140
              ? Math.round(data.heroImageSize)
              : 100;
          setOwnerName(name);
          setOwnerTitle(title);
          setHeroImageId(customHero);
          setHeroImageFit(nextFit);
          setHeroImageSize(nextSize);
          setHeroImgFailed(false);
          setHeroRetryCount(0);
        } else {
          setOwnerName('Fady Hosne');
          setOwnerTitle('صانع ومالك المنصة');
          setHeroImageId('');
          setHeroImageFit('cover');
          setHeroImageSize(100);
          setHeroRetryCount(0);
        }
      },
      (error) => {
        logFirestoreError(error, OperationType.GET, profilePath);
      }
    );

    return () => {
      unsubProfile();
      if (heroLayoutTimerRef.current) {
        window.clearTimeout(heroLayoutTimerRef.current);
      }
    };
  }, []);

  const generalBooks = useMemo(() => {
    return books.filter((book) => book.category !== 'الكتب الدينية');
  }, [books]);

  const sortedBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = generalBooks.filter((book) => {
      const matchesCat =
        selectedCategory === 'الكل' || book.category === selectedCategory;
      const matchesQuery =
        !q ||
        book.title.toLowerCase().includes(q) ||
        book.author.toLowerCase().includes(q) ||
        book.summary.toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });

    return [...filtered].sort((a, b) =>
      sortOrder === 'strongest'
        ? b.strengthScore - a.strengthScore
        : a.strengthScore - b.strengthScore
    );
  }, [generalBooks, searchQuery, selectedCategory, sortOrder]);

  const religiousBooks = useMemo(() => {
    return books
      .filter((book) => book.category === 'الكتب الدينية')
      .sort((a, b) => b.strengthScore - a.strengthScore);
  }, [books]);

  const strongestBook = useMemo(() => {
    if (books.length === 0) return null;
    return [...books].sort((a, b) => b.strengthScore - a.strengthScore)[0];
  }, [books]);

  const averageStrength = useMemo(() => {
    if (books.length === 0) return 0;
    const total = books.reduce((acc, b) => acc + b.strengthScore, 0);
    return Math.round(total / books.length);
  }, [books]);

  const myAttemptsByBookId = useMemo(() => {
    const map: Record<string, ExamAttemptRecord> = {};
    if (!uid) return map;
    examAttemptsList.forEach((att) => {
      if (att.uid === uid) {
        map[att.bookId] = att;
      }
    });
    return map;
  }, [examAttemptsList, uid]);

  const completedBooksCount = useMemo(() => {
    return Object.values(bookProgressMap).filter((p) => p.completed).length;
  }, [bookProgressMap]);

  const booksWithContests = useMemo(() => {
    return books
      .filter((b) => Boolean(bookExamsMap[b.id]))
      .sort((a, b) => {
        const avA = evaluateExamAvailability(bookExamsMap[a.id], nowMs, lang);
        const avB = evaluateExamAvailability(bookExamsMap[b.id], nowMs, lang);
        if (avA.isOpen !== avB.isOpen) return avA.isOpen ? -1 : 1;
        return b.strengthScore - a.strengthScore;
      });
  }, [books, bookExamsMap, nowMs, lang]);

  const filteredMembers = useMemo(() => {
    const q = membersSearch.trim().toLowerCase();
    if (!q) return platformMembers;
    return platformMembers.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.email.toLowerCase().includes(q)
    );
  }, [platformMembers, membersSearch]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? isEn
            ? 'Could not sign in with Google. Please allow pop-ups and try again.'
            : 'تعذر تسجيل الدخول بحساب Google. يرجى السماح بالنوافذ المنبثقة والمحاولة مجدداً.'
          : isEn
            ? 'Could not sign in.'
            : 'تعذر تسجيل الدخول.'
      );
    }
  };

  const handleOpenOwnerEditor = () => {
    setOwnerError(null);
    setOwnerNameDraft(ownerName || user?.displayName || '');
    setOwnerTitleDraft(ownerTitle || 'صانع ومالك المنصة');
    setIsEditingOwner(true);
  };

  const handleSaveOwnerProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uid || !isAdmin) return;
    const trimmedName = ownerNameDraft.trim().slice(0, 100);
    const trimmedTitle =
      ownerTitleDraft.trim().slice(0, 120) || 'صانع ومالك المنصة';

    if (!trimmedName) {
      setOwnerError(
        isEn
          ? 'Please enter your name as you would like visitors to see it.'
          : 'يرجى كتابة اسمك كما تحب أن يظهر للزوار.'
      );
      return;
    }

    setSavingOwner(true);
    setOwnerError(null);
    const profilePath = 'siteSettings/profile';
    try {
      await setDoc(doc(db, 'siteSettings', 'profile'), {
        ownerName: trimmedName,
        ownerTitle: trimmedTitle,
        heroImageId: heroImageId || '',
        heroImageFit,
        heroImageSize: Math.max(30, Math.min(140, Math.round(heroImageSize))),
        updatedAt: serverTimestamp(),
      });
      resetFirestoreQuotaFlag();
      setIsEditingOwner(false);
    } catch (error) {
      logFirestoreError(error, OperationType.WRITE, profilePath);
      setOwnerError(
        formatFirestoreUiError(
          error,
          isEn,
          isEn
            ? 'Could not save creator details.'
            : 'تعذر حفظ بيانات المالك.'
        )
      );
    } finally {
      setSavingOwner(false);
    }
  };

  const persistHeroLayout = useCallback(
    async (nextFit: 'contain' | 'cover', nextSize: number) => {
      if (!uid || !isAdmin) return;
      const clampedSize = Math.max(30, Math.min(140, Math.round(nextSize)));
      setSavingHeroLayout(true);
      setHeroImageError(null);
      const profilePath = 'siteSettings/profile';
      try {
        await setDoc(doc(db, 'siteSettings', 'profile'), {
          ownerName: ownerName || 'Fady Hosne',
          ownerTitle: ownerTitle || 'صانع ومالك المنصة',
          heroImageId: heroImageId || '',
          heroImageFit: nextFit,
          heroImageSize: clampedSize,
          updatedAt: serverTimestamp(),
        });
        resetFirestoreQuotaFlag();
      } catch (error) {
        logFirestoreError(error, OperationType.WRITE, profilePath);
        setHeroImageError(
          formatFirestoreUiError(
            error,
            isEn,
            isEn
              ? 'Could not save hero image layout.'
              : 'تعذر حفظ أبعاد الصورة.'
          )
        );
      } finally {
        setSavingHeroLayout(false);
      }
    },
    [uid, isAdmin, ownerName, ownerTitle, heroImageId, isEn]
  );

  const scheduleHeroLayoutSave = (
    nextFit: 'contain' | 'cover',
    nextSize: number
  ) => {
    if (heroLayoutTimerRef.current) {
      window.clearTimeout(heroLayoutTimerRef.current);
    }
    heroLayoutTimerRef.current = window.setTimeout(() => {
      persistHeroLayout(nextFit, nextSize);
    }, 1000);
  };

  const handleUploadHeroImage = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !uid || !isAdmin || uploadingHeroImage) return;

    setUploadingHeroImage(true);
    setHeroImageError(null);
    const oldHeroId = heroImageId;

    try {
      const normalizedBlob = await normalizeImageFileToCoverBlob(file);
      const newImageId = await uploadCoverBlob(normalizedBlob);
      await setDoc(doc(db, 'siteSettings', 'profile'), {
        ownerName: ownerName || 'Fady Hosne',
        ownerTitle: ownerTitle || 'صانع ومالك المنصة',
        heroImageId: newImageId,
        heroImageFit: 'contain',
        heroImageSize: 100,
        updatedAt: serverTimestamp(),
      });
      setHeroImageId(newImageId);
      setHeroImageFit('contain');
      setHeroImageSize(100);
      setHeroImgFailed(false);
      setHeroRetryCount(0);
      resetFirestoreQuotaFlag();
      if (oldHeroId && oldHeroId !== newImageId) {
        await deleteBookCover(oldHeroId).catch(() => undefined);
      }
    } catch (err) {
      logFirestoreError(err, OperationType.WRITE, 'siteSettings/profile');
      setHeroImageError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn
            ? 'Could not update the salon hero image.'
            : 'تعذر تغيير صورة الصالون الفكري.'
        )
      );
    } finally {
      setUploadingHeroImage(false);
    }
  };

  const handleResetHeroImage = async () => {
    if (!uid || !isAdmin || !heroImageId || uploadingHeroImage) return;
    setUploadingHeroImage(true);
    setHeroImageError(null);
    const oldHeroId = heroImageId;
    const profilePath = 'siteSettings/profile';

    try {
      await setDoc(doc(db, 'siteSettings', 'profile'), {
        ownerName: ownerName || 'Fady Hosne',
        ownerTitle: ownerTitle || 'صانع ومالك المنصة',
        heroImageId: '',
        heroImageFit: 'cover',
        heroImageSize: 100,
        updatedAt: serverTimestamp(),
      });
      setHeroImageId('');
      setHeroImageFit('cover');
      setHeroImageSize(100);
      setHeroImgFailed(false);
      setHeroRetryCount(0);
      resetFirestoreQuotaFlag();
      await deleteBookCover(oldHeroId).catch(() => undefined);
    } catch (error) {
      logFirestoreError(error, OperationType.WRITE, profilePath);
      setHeroImageError(
        formatFirestoreUiError(
          error,
          isEn,
          isEn
            ? 'Could not restore the default salon image.'
            : 'تعذر استعادة الصورة الافتراضية.'
        )
      );
    } finally {
      setUploadingHeroImage(false);
    }
  };

  const handleSaveBook = async (input: BookFormInput, existingId?: string) => {
    if (!uid || !isAdmin) {
      throw new Error(
        isEn
          ? 'Adding and editing books is restricted to the Admin.'
          : 'إضافة الكتب وتعديلها متاح للمشرف فقط.'
      );
    }

    const sanitizedPayload = {
      ownerId: uid,
      title: input.title.slice(0, 160),
      author: input.author.slice(0, 120),
      category: input.category.slice(0, 60),
      strengthScore: Math.max(1, Math.min(100, Math.round(input.strengthScore))),
      summary: input.summary.slice(0, 2000),
      favoriteQuote: input.favoriteQuote.slice(0, 1000),
      coverTheme: input.coverTheme,
      coverImageId: (input.coverImageId || '').slice(0, 128),
      pdfId: (input.pdfId || '').slice(0, 128),
      pdfFileName: (input.pdfFileName || '').slice(0, 240),
      pdfSizeBytes: Math.max(0, Math.round(input.pdfSizeBytes || 0)),
      lastReadPage: Math.max(0, Math.round(input.lastReadPage || 0)),
      totalPages: Math.max(0, Math.round(input.totalPages || 0)),
      updatedAt: serverTimestamp(),
    };

    if (existingId) {
      const previousBook = books.find((b) => b.id === existingId);
      const docPath = `books/${existingId}`;
      try {
        await updateDoc(doc(db, 'books', existingId), sanitizedPayload);
        resetFirestoreQuotaFlag();
        if (
          previousBook?.coverImageId &&
          previousBook.coverImageId !== sanitizedPayload.coverImageId
        ) {
          await deleteBookCover(previousBook.coverImageId);
        }
        if (
          previousBook?.pdfId &&
          previousBook.pdfId !== sanitizedPayload.pdfId
        ) {
          await deleteBookPdf(previousBook.pdfId);
        }
      } catch (error) {
        logFirestoreError(error, OperationType.UPDATE, docPath);
        throw new Error(
          formatFirestoreUiError(
            error,
            isEn,
            isEn ? 'Could not update book.' : 'تعذر تحديث الكتاب.'
          )
        );
      }
    } else {
      const newId = generateSafeDocId('book');
      const docPath = `books/${newId}`;
      try {
        await setDoc(doc(db, 'books', newId), {
          ...sanitizedPayload,
          createdAt: serverTimestamp(),
        });
        resetFirestoreQuotaFlag();
      } catch (error) {
        logFirestoreError(error, OperationType.CREATE, docPath);
        throw new Error(
          formatFirestoreUiError(
            error,
            isEn,
            isEn ? 'Could not add book.' : 'تعذر إضافة الكتاب.'
          )
        );
      }
    }
  };

  const handleUpdateScore = async (bookId: string, newScore: number) => {
    if (!uid || !isAdmin) return;
    const docPath = `books/${bookId}`;
    const clamped = Math.max(1, Math.min(100, Math.round(newScore)));
    try {
      await updateDoc(doc(db, 'books', bookId), {
        strengthScore: clamped,
        updatedAt: serverTimestamp(),
      });
      resetFirestoreQuotaFlag();
      setDetailBook((prev) =>
        prev && prev.id === bookId ? { ...prev, strengthScore: clamped } : prev
      );
    } catch (error) {
      logFirestoreError(error, OperationType.UPDATE, docPath);
      throw new Error(
        formatFirestoreUiError(
          error,
          isEn,
          isEn ? 'Could not update book score.' : 'تعذر تحديث تقييم الكتاب.'
        )
      );
    }
  };

  const handleSaveReadingProgress = useCallback(
    async (bookId: string, page: number, totalPages: number) => {
      if (!uid || !isAdmin || isFirestoreWriteQuotaExhausted()) return;
      const safePage = Math.max(1, Math.round(page));
      const safeTotal = Math.max(0, Math.round(totalPages));
      const existingBook = books.find((b) => b.id === bookId);
      if (
        existingBook &&
        Number(existingBook.lastReadPage || 0) === safePage &&
        Number(existingBook.totalPages || 0) === safeTotal
      ) {
        return;
      }
      const docPath = `books/${bookId}`;
      try {
        await updateDoc(doc(db, 'books', bookId), {
          lastReadPage: safePage,
          totalPages: safeTotal,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        if (isQuotaExceededError(error)) {
          markFirestoreQuotaExhausted(error);
          return;
        }
        logFirestoreError(error, OperationType.UPDATE, docPath);
      }
    },
    [uid, isAdmin, books]
  );

  const handleSaveUserBookProgress = useCallback(
    async (
      bookId: string,
      page: number,
      totalPages: number,
      completed: boolean
    ) => {
      if (!uid || !isVerifiedUser || isFirestoreWriteQuotaExhausted()) return;
      const progressId = `${uid}_${bookId}`;
      const progressPath = `bookProgress/${progressId}`;
      const existing = bookProgressMap[bookId];
      const finalCompleted = Boolean(existing?.completed || completed);
      const nextCompletedAtMs = existing?.completedAtMs
        ? existing.completedAtMs
        : finalCompleted
          ? Date.now()
          : 0;

      const safePage = Math.max(0, Math.min(20000, Math.round(page)));
      const safeTotal = Math.max(0, Math.min(20000, Math.round(totalPages)));
      if (
        existing &&
        Number(existing.lastReadPage || 0) === safePage &&
        Number(existing.totalPages || 0) === safeTotal &&
        Boolean(existing.completed) === finalCompleted
      ) {
        return;
      }

      try {
        if (existing) {
          await updateDoc(doc(db, 'bookProgress', progressId), {
            lastReadPage: safePage,
            totalPages: safeTotal,
            completed: finalCompleted,
            completedAtMs: nextCompletedAtMs,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'bookProgress', progressId), {
            uid,
            bookId,
            lastReadPage: safePage,
            totalPages: safeTotal,
            completed: finalCompleted,
            completedAtMs: nextCompletedAtMs,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        if (isQuotaExceededError(error)) {
          markFirestoreQuotaExhausted(error);
          return;
        }
        logFirestoreError(error, OperationType.WRITE, progressPath);
      }
    },
    [uid, isVerifiedUser, bookProgressMap]
  );

  const handleToggleBookCompleted = useCallback(
    async (bookId: string, completed: boolean) => {
      if (!uid || !isVerifiedUser) return;
      const progressId = `${uid}_${bookId}`;
      const progressPath = `bookProgress/${progressId}`;
      const existing = bookProgressMap[bookId];
      const bookItem = books.find((b) => b.id === bookId);
      const safePage = Math.max(
        0,
        Math.min(
          20000,
          Math.round(
            existing?.lastReadPage ||
              (completed ? bookItem?.totalPages || 1 : 0)
          )
        )
      );
      const safeTotal = Math.max(
        0,
        Math.min(
          20000,
          Math.round(existing?.totalPages || bookItem?.totalPages || 0)
        )
      );

      try {
        if (existing) {
          await updateDoc(doc(db, 'bookProgress', progressId), {
            lastReadPage: safePage,
            totalPages: safeTotal,
            completed,
            completedAtMs: completed ? Date.now() : 0,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(doc(db, 'bookProgress', progressId), {
            uid,
            bookId,
            lastReadPage: safePage,
            totalPages: safeTotal,
            completed,
            completedAtMs: completed ? Date.now() : 0,
            updatedAt: serverTimestamp(),
          });
        }
        resetFirestoreQuotaFlag();
      } catch (error) {
        logFirestoreError(error, OperationType.WRITE, progressPath);
        throw new Error(
          formatFirestoreUiError(
            error,
            isEn,
            isEn
              ? 'Could not update reading completion status.'
              : 'تعذر تحديث حالة إتمام قراءة الكتاب.'
          )
        );
      }
    },
    [uid, isVerifiedUser, bookProgressMap, books, isEn]
  );

  const handleQuickExamStatus = async (
    exam: BookExamRecord,
    nextMode: ExamStatusMode
  ) => {
    if (!uid || !isAdmin) return;
    setContestActionError(null);
    setQuickExamStatusBusyId(exam.bookId);
    try {
      await raceWriteWithTimeout(
        updateDoc(doc(db, 'bookExams', exam.bookId), {
          statusMode: nextMode,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        }),
        12000,
        isEn
          ? 'Updating contest status timed out because the database is busy or daily quota is exceeded.'
          : 'انتهت مهلة تحديث حالة المسابقة بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.'
      );
      resetFirestoreQuotaFlag();
    } catch (error) {
      logFirestoreError(error, OperationType.UPDATE, `bookExams/${exam.bookId}`);
      setContestActionError(
        formatFirestoreUiError(
          error,
          isEn,
          isEn
            ? 'Could not update contest status.'
            : 'تعذر تحديث حالة المسابقة.'
        )
      );
    } finally {
      setQuickExamStatusBusyId(null);
    }
  };

  const handleAttachPdfToBook = async (book: BookRecord, file: File) => {
    if (!uid || !isAdmin) {
      throw new Error('رفع ملفات الكتب متاح للمشرف فقط.');
    }
    const uploaded = await uploadBookPdf(file);
    let nextCoverImageId = book.coverImageId || '';

    if (!nextCoverImageId) {
      try {
        const blob = await extractCoverBlobFromPdfId(uploaded.pdfId);
        nextCoverImageId = await uploadCoverBlob(blob);
      } catch {
        // Non-fatal if page 1 snapshot fails
      }
    }

    const docPath = `books/${book.id}`;
    const nextFields = {
      title: book.title.slice(0, 160),
      author: book.author.slice(0, 120),
      category: book.category.slice(0, 60),
      strengthScore: book.strengthScore,
      summary: book.summary.slice(0, 2000),
      favoriteQuote: book.favoriteQuote.slice(0, 1000),
      coverTheme: book.coverTheme,
      coverImageId: nextCoverImageId.slice(0, 128),
      pdfId: uploaded.pdfId,
      pdfFileName: uploaded.pdfFileName,
      pdfSizeBytes: uploaded.pdfSizeBytes,
      lastReadPage: 1,
      totalPages: uploaded.totalPages,
      updatedAt: serverTimestamp(),
    };
    try {
      await updateDoc(doc(db, 'books', book.id), nextFields);
      resetFirestoreQuotaFlag();
      const updatedBook: BookRecord = {
        ...book,
        coverImageId: nextCoverImageId,
        pdfId: uploaded.pdfId,
        pdfFileName: uploaded.pdfFileName,
        pdfSizeBytes: uploaded.pdfSizeBytes,
        lastReadPage: 1,
        totalPages: uploaded.totalPages,
      };
      setDetailBook((prev) =>
        prev && prev.id === book.id ? updatedBook : prev
      );
      setReadingBook((prev) =>
        prev && prev.id === book.id ? updatedBook : prev
      );
    } catch (error) {
      logFirestoreError(error, OperationType.UPDATE, docPath);
      throw new Error(
        formatFirestoreUiError(
          error,
          isEn,
          isEn ? 'Could not attach PDF file.' : 'تعذر إرفاق ملف PDF.'
        )
      );
    }
  };

  const handleUpdateBookCover = async (
    book: BookRecord,
    newCoverImageId: string
  ) => {
    if (!uid || !isAdmin) return;
    const docPath = `books/${book.id}`;
    const prevCoverId = book.coverImageId || '';
    const sanitizedCoverId = newCoverImageId.slice(0, 128);
    try {
      await updateDoc(doc(db, 'books', book.id), {
        coverImageId: sanitizedCoverId,
        updatedAt: serverTimestamp(),
      });
      resetFirestoreQuotaFlag();
      if (prevCoverId && prevCoverId !== sanitizedCoverId) {
        await deleteBookCover(prevCoverId);
      }
      setDetailBook((prev) =>
        prev && prev.id === book.id
          ? { ...prev, coverImageId: sanitizedCoverId }
          : prev
      );
    } catch (error) {
      logFirestoreError(error, OperationType.UPDATE, docPath);
      throw new Error(
        formatFirestoreUiError(
          error,
          isEn,
          isEn ? 'Could not update cover image.' : 'تعذر تحديث صورة الغلاف.'
        )
      );
    }
  };

  const handleDeleteBook = async (bookId: string) => {
    if (!uid || !isAdmin) return;
    setLibraryActionError(null);
    const bookToRemove = books.find((b) => b.id === bookId);
    const docPath = `books/${bookId}`;
    try {
      await deleteDoc(doc(db, 'books', bookId));
      resetFirestoreQuotaFlag();
      if (bookToRemove?.pdfId) {
        await deleteBookPdf(bookToRemove.pdfId);
      }
      if (bookToRemove?.coverImageId) {
        await deleteBookCover(bookToRemove.coverImageId);
      }
      if (advisorBookId === bookId) setAdvisorBookId('');
      if (readingBook?.id === bookId) setReadingBook(null);
      setPendingDeleteId(null);
    } catch (error) {
      logFirestoreError(error, OperationType.DELETE, docPath);
      const friendlyMsg = formatFirestoreUiError(
        error,
        isEn,
        isEn ? 'Could not delete book.' : 'تعذر حذف الكتاب.'
      );
      setLibraryActionError(friendlyMsg);
      throw new Error(friendlyMsg);
    }
  };

  const missingStarterBooks = useMemo(() => {
    const existingTitles = new Set(
      books.map((b) => b.title.trim().toLowerCase())
    );
    return CURATED_STARTER_BOOKS.filter(
      (starter) => !existingTitles.has(starter.title.trim().toLowerCase())
    );
  }, [books]);

  const handleImportStarterBooks = async () => {
    if (!uid || !isAdmin || seedingStarter) return;
    if (missingStarterBooks.length === 0) return;
    setSeedingStarter(true);
    setLibraryActionError(null);
    try {
      const batch = writeBatch(db);
      missingStarterBooks.forEach((book, idx) => {
        const docId = generateSafeDocId(`starter_${Date.now()}_${idx}`);
        batch.set(doc(db, 'books', docId), {
          ownerId: uid,
          title: book.title.slice(0, 160),
          author: book.author.slice(0, 120),
          category: book.category.slice(0, 60),
          strengthScore: book.strengthScore,
          summary: book.summary.slice(0, 2000),
          favoriteQuote: book.favoriteQuote.slice(0, 1000),
          coverTheme: book.coverTheme,
          coverImageId: '',
          pdfId: '',
          pdfFileName: '',
          pdfSizeBytes: 0,
          lastReadPage: 0,
          totalPages: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
      resetFirestoreQuotaFlag();
    } catch (error) {
      logFirestoreError(error, OperationType.WRITE, 'books');
      setLibraryActionError(
        formatFirestoreUiError(
          error,
          isEn,
          isEn
            ? 'Could not restore missing books right now.'
            : 'تعذر استعادة الكتب الناقصة حالياً.'
        )
      );
    } finally {
      setSeedingStarter(false);
    }
  };

  const handleSaveInsight = useCallback(
    async (bookTitle: string, passage: string, explanation: string) => {
      if (!uid) return;
      setInsightsActionError(null);
      const insightId = generateSafeDocId('insight');
      const docPath = `savedInsights/${insightId}`;
      try {
        await setDoc(doc(db, 'savedInsights', insightId), {
          ownerId: uid,
          bookTitle: bookTitle.slice(0, 160),
          passage: passage.slice(0, 2000),
          explanation: explanation.slice(0, 6000),
          createdAt: serverTimestamp(),
        });
        resetFirestoreQuotaFlag();
      } catch (error) {
        logFirestoreError(error, OperationType.CREATE, docPath);
        const msg = formatFirestoreUiError(
          error,
          isEn,
          isEn
            ? 'Could not save explanation to your notes.'
            : 'تعذر حفظ الشرح في ملاحظاتك.'
        );
        setInsightsActionError(msg);
        throw new Error(msg);
      }
    },
    [uid, isEn]
  );

  const handleDeleteInsight = async (insightId: string) => {
    if (!uid) return;
    setInsightsActionError(null);
    const docPath = `savedInsights/${insightId}`;
    try {
      await deleteDoc(doc(db, 'savedInsights', insightId));
      resetFirestoreQuotaFlag();
    } catch (error) {
      logFirestoreError(error, OperationType.DELETE, docPath);
      setInsightsActionError(
        formatFirestoreUiError(
          error,
          isEn,
          isEn ? 'Could not delete saved note.' : 'تعذر حذف الملاحظة المحفوظة.'
        )
      );
    }
  };

  const handleAskAdvisor = (book: BookRecord, prefillPassage?: string) => {
    setAdvisorBookId(book.id);
    if (prefillPassage) {
      setAdvisorPrefill(
        isEn
          ? `I would like a deeper explanation of this idea from "${book.title}": "${prefillPassage}"`
          : `أريد فهماً أعمق لهذه الفكرة من كتاب «${book.title}»: «${prefillPassage}»`
      );
    }
    const el = document.getElementById('advisor');
    el?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div id="top" className="relative min-h-screen flex flex-col bg-[#FAF7F2] text-[#1C1917]">
      {/* Subtle Centered Christian Cross Watermark */}
      <div
        aria-hidden="true"
        className="fixed inset-0 z-[15] pointer-events-none flex items-center justify-center select-none overflow-hidden"
      >
        <svg
          viewBox="0 0 200 280"
          className="w-56 h-[19.5rem] sm:w-72 sm:h-[25rem] lg:w-88 lg:h-[31rem] text-[#9A6B2F] opacity-[0.13]"
          fill="none"
        >
          <circle
            cx="100"
            cy="96"
            r="64"
            stroke="currentColor"
            strokeWidth="1"
            strokeOpacity="0.45"
          />
          <path
            d="M90 18 H110 V82 H166 V102 H110 V254 H90 V102 H34 V82 H90 V18 Z"
            fill="currentColor"
            fillOpacity="0.88"
          />
          <path
            d="M95 26 H105 V87 H158 V97 H105 V246 H95 V97 H42 V87 H95 V26 Z"
            stroke="#FAF7F2"
            strokeWidth="1.5"
            strokeOpacity="0.55"
          />
        </svg>
      </div>

      <Header
        user={user}
        isAdmin={isAdmin}
        onAddBook={() => {
          setEditingBook(null);
          setDefaultBookCategory(undefined);
          setIsAddModalOpen(true);
        }}
        onSignIn={handleSignIn}
        onSignOut={() => signOutUser()}
      />

      <main className="flex-1">
        {quotaExhaustedBanner && (
          <div
            role="alert"
            className="max-w-7xl mx-auto px-6 lg:px-10 pt-4"
          >
            <div className="bg-amber-50 border border-amber-300 px-4 py-3 text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 leading-relaxed">
                <p className="font-semibold">{getQuotaErrorMessage(isEn)}</p>
                <div className="flex flex-wrap items-center gap-4 text-amber-900">
                  <a
                    href={FIRESTORE_CONSOLE_UPGRADE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-medium hover:text-amber-950"
                  >
                    {isEn
                      ? 'Open Database Console / Upgrade'
                      : 'فتح لوحة قاعدة البيانات / الترقية في Firebase'}
                  </a>
                  <a
                    href={FIRESTORE_PRICING_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-medium hover:text-amber-950"
                  >
                    {isEn ? 'Firestore Daily Limits' : 'تفاصيل الحصة اليومية في Firebase'}
                  </a>
                </div>
              </div>
              <button
                type="button"
                onClick={() => resetFirestoreQuotaFlag()}
                className="self-start sm:self-center px-3 py-1.5 border border-amber-400 bg-white text-amber-950 hover:bg-amber-100 cursor-pointer shrink-0 font-medium"
              >
                {isEn ? 'Retry Connection' : 'إعادة المحاولة الآن'}
              </button>
            </div>
          </div>
        )}
        {/* Hero Split Section */}
        <section className="max-w-7xl mx-auto px-6 lg:px-10 pt-10 pb-12 lg:pt-16 lg:pb-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
            <div
              className={`${
                heroImageSize >= 120
                  ? 'lg:col-span-5'
                  : heroImageSize >= 95
                    ? 'lg:col-span-6'
                    : 'lg:col-span-7'
              } flex flex-col justify-between space-y-8 py-2`}
            >
              <div className="space-y-6">
                <p className="text-xs tracking-widest text-[#9A6B2F] font-medium uppercase">
                  {isEn
                    ? 'Positive Mindset & Intellectual Reading Lab'
                    : 'مختبر الفكر الإيجابي وبناء العقلية'}
                </p>
                <h1 className="font-editorial text-4xl sm:text-5xl lg:text-[3.5rem] text-[#1C1917] leading-[1.18] text-balance">
                  {isEn
                    ? 'Your Curated Salon for Full Positive-Thinking Books Ranked from Strongest to Lightest'
                    : 'مكتبتك الراقية لقراءة كتب التفكير الإيجابي كاملة وتصنيفها من الأقوى للأضعف'}
                </h1>
                <p className="text-base sm:text-lg text-stone-600 leading-relaxed max-w-2xl">
                  {isEn
                    ? 'Read selected books in full PDF clarity, explore rankings from strongest to lightest, highlight in multiple colors, listen aloud, and ask the trained Intellectual Advisor to explain any page or recommend deeper reads.'
                    : 'اقرأ الكتب المختارة كاملة بصيغة PDF في شاشة قراءة واسعة وواضحة، وتصفح ترتيبها من الأقوى للأضعف، واستعن بالمستشار الفكري المدرّب لشرح أي فقرة غامضة وترشيح قراءات أعمق.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingBook(null);
                      setDefaultBookCategory(undefined);
                      setIsAddModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2.5 px-6 py-3 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <BookPlus className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Add New Book (PDF or Text)'
                        : 'إضافة كتاب جديد (PDF أو نص)'}
                    </span>
                  </button>
                ) : (
                  <a
                    href="#library"
                    className="inline-flex items-center gap-2.5 px-6 py-3 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors whitespace-nowrap shrink-0"
                  >
                    <BookOpen className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn ? 'Browse the Library' : 'استعراض مكتبة الكتب'}
                    </span>
                  </a>
                )}

                <a
                  href="#advisor"
                  className="inline-flex items-center gap-2 px-6 py-3 border border-stone-300 bg-white text-[#1C1917] text-sm font-medium hover:border-[#9A6B2F] transition-colors whitespace-nowrap shrink-0"
                >
                  <MessageSquare className="w-4 h-4 text-[#9A6B2F]" aria-hidden="true" />
                  <span>
                    {isEn ? 'Ask the Advisor' : 'اسأل المستشار الفكري'}
                  </span>
                </a>
              </div>

              {(ownerName || isAdmin) && (
                <div className="border-t border-stone-200/80 pt-4">
                  {isAdmin && isEditingOwner ? (
                    <form
                      onSubmit={handleSaveOwnerProfile}
                      className="bg-white border border-stone-200 p-4 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label
                            htmlFor="owner-name-input"
                            className="block text-xs font-medium text-stone-600"
                          >
                            {isEn
                              ? 'Your name as Creator & Platform Owner'
                              : 'اسمك بصفتك صانع ومالك المنصة'}
                          </label>
                          <input
                            id="owner-name-input"
                            type="text"
                            value={ownerNameDraft}
                            onChange={(e) => setOwnerNameDraft(e.target.value)}
                            placeholder={
                              isEn
                                ? 'Enter your display name...'
                                : 'اكتب اسمك هنا كما تحب أن يظهر للزوار...'
                            }
                            maxLength={100}
                            className="w-full px-3 py-2 text-sm bg-[#FAF7F2] border border-stone-300 text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="owner-title-input"
                            className="block text-xs font-medium text-stone-600"
                          >
                            {isEn ? 'Displayed Title' : 'الصفة الظاهرة'}
                          </label>
                          <input
                            id="owner-title-input"
                            type="text"
                            value={ownerTitleDraft}
                            onChange={(e) => setOwnerTitleDraft(e.target.value)}
                            placeholder={
                              isEn
                                ? 'Creator & Platform Owner'
                                : 'صانع ومالك المنصة'
                            }
                            maxLength={120}
                            className="w-full px-3 py-2 text-sm bg-[#FAF7F2] border border-stone-300 text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                          />
                        </div>
                      </div>
                      {ownerError && (
                        <p className="text-xs text-red-800">{ownerError}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={savingOwner}
                          className="px-4 py-1.5 text-xs font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] disabled:opacity-60 transition-colors cursor-pointer"
                        >
                          {savingOwner
                            ? isEn
                              ? 'Saving...'
                              : 'جارٍ الحفظ...'
                            : isEn
                              ? 'Save Name'
                              : 'حفظ الاسم في المنصة'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsEditingOwner(false);
                            setOwnerError(null);
                          }}
                          className="px-4 py-1.5 text-xs font-medium border border-stone-300 bg-white text-stone-700 hover:text-[#1C1917] transition-colors cursor-pointer"
                        >
                          {isEn ? 'Cancel' : 'إلغاء'}
                        </button>
                      </div>
                    </form>
                  ) : ownerName ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm text-stone-600">
                        <span>{translateOwnerTitle(ownerTitle, lang)}: </span>
                        <strong className="font-editorial text-lg font-medium text-[#1C1917]">
                          {ownerName}
                        </strong>
                      </p>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={handleOpenOwnerEditor}
                          className="inline-flex items-center gap-1.5 text-xs text-[#9A6B2F] hover:text-[#1C1917] transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {isEn ? 'Edit Owner Name' : 'تعديل اسم المالك'}
                          </span>
                        </button>
                      )}
                    </div>
                  ) : isAdmin ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-stone-600">
                        {isEn
                          ? 'You have not set your creator name yet.'
                          : 'لم تضف اسمك بعد كصانع ومالك للمنصة.'}
                      </p>
                      <button
                        type="button"
                        onClick={handleOpenOwnerEditor}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium border border-[#9A6B2F] text-[#9A6B2F] bg-white hover:bg-[#9A6B2F] hover:text-white transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {isEn
                            ? 'Add Creator Signature'
                            : 'كتابة اسمي كصانع ومالك المنصة'}
                        </span>
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <div
              className={`${
                heroImageSize >= 120
                  ? 'lg:col-span-7'
                  : heroImageSize >= 95
                    ? 'lg:col-span-6'
                    : 'lg:col-span-5'
              } flex flex-col justify-center gap-2.5`}
            >
              <div
                style={
                  heroImageFit === 'cover'
                    ? {
                        height: `${Math.round(280 + (heroImageSize / 100) * 380)}px`,
                      }
                    : undefined
                }
                className={`relative w-full border border-stone-200 overflow-hidden flex items-center justify-center ${
                  heroImageFit === 'contain'
                    ? 'min-h-[300px] bg-[#EAE3D7]/60 p-1'
                    : 'bg-[#EAE3D7]'
                }`}
              >
                {heroImgFailed ? (
                  <div className="w-full h-full min-h-[280px] flex flex-col items-center justify-center p-8 text-center space-y-3">
                    <span className="font-brand text-3xl text-[#1C1917]" dir="ltr">
                      Think Positive
                    </span>
                    <p className="text-sm text-stone-600">
                      {isEn
                        ? 'Positive Reading & Intellectual Analysis Salon'
                        : 'صالون القراءة الإيجابية والتحليل الفكري'}
                    </p>
                  </div>
                ) : heroImageId && resolvedHeroCoverLoading ? (
                  <div className="w-full h-full min-h-[280px] flex items-center justify-center p-8 bg-[#EAE3D7]/60">
                    <div className="w-10 h-10 rounded-full border-2 border-[#9A6B2F]/30 border-t-[#9A6B2F] animate-spin" />
                  </div>
                ) : (() => {
                    const heroSrc = resolvedHeroCoverSrc || defaultHeroLibraryImg;
                    const onHeroImgError = () => {
                      if (resolvedHeroCoverSrc && heroRetryCount < 2) {
                        const nextTry = heroRetryCount + 1;
                        window.setTimeout(() => {
                          setHeroRetryCount(nextTry);
                        }, nextTry * 800);
                        return;
                      }
                      setHeroImgFailed(true);
                    };
                    return heroImageFit === 'contain' ? (
                      <img
                        src={heroSrc}
                        alt={
                          isEn
                            ? 'Think Positive Intellectual Salon Hero Visual'
                            : 'صورة الصالون الفكري لمنصة Think Positive'
                        }
                        loading="eager"
                        decoding="async"
                        onError={onHeroImgError}
                        style={{
                          width: `${Math.min(100, heroImageSize)}%`,
                          maxHeight: `${Math.round(280 + (heroImageSize / 100) * 440)}px`,
                        }}
                        className="h-auto max-w-full object-contain mx-auto transition-all duration-150"
                      />
                    ) : (
                      <img
                        src={heroSrc}
                        alt={
                          isEn
                            ? 'Think Positive Intellectual Salon Hero Visual'
                            : 'صورة الصالون الفكري لمنصة Think Positive'
                        }
                        loading="eager"
                        decoding="async"
                        onError={onHeroImgError}
                        className="w-full h-full object-cover transition-all duration-150"
                      />
                    );
                  })()}
              </div>

              {isAdmin && (
                <div className="bg-white border border-stone-200 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 px-3 py-1.5 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer">
                      <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {uploadingHeroImage
                          ? isEn
                            ? 'Uploading image...'
                            : 'جاري رفع الصورة...'
                          : isEn
                            ? 'Change Salon Hero Image'
                            : 'تغيير صورة الصالون الفكري'}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        disabled={uploadingHeroImage}
                        onChange={handleUploadHeroImage}
                        className="hidden"
                      />
                    </label>

                    {heroImageId && (
                      <button
                        type="button"
                        disabled={uploadingHeroImage}
                        onClick={handleResetHeroImage}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-stone-300 text-xs font-medium text-stone-700 hover:border-[#9A6B2F] hover:text-[#1C1917] disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {isEn ? 'Restore Default' : 'استعادة الافتراضية'}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Hero Image Display Mode & Size Controls */}
                  <div className="pt-2.5 border-t border-stone-200/80 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1 p-0.5 bg-[#F2ECE1] border border-stone-200">
                        <button
                          type="button"
                          onClick={() => {
                            setHeroImageFit('contain');
                            persistHeroLayout('contain', heroImageSize);
                          }}
                          className={`px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                            heroImageFit === 'contain'
                              ? 'bg-[#1C1917] text-[#FAF7F2]'
                              : 'text-stone-700 hover:text-[#1C1917]'
                          }`}
                        >
                          {isEn ? 'Show Full Image' : 'إظهار الصورة كاملة'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setHeroImageFit('cover');
                            persistHeroLayout('cover', heroImageSize);
                          }}
                          className={`px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                            heroImageFit === 'cover'
                              ? 'bg-[#1C1917] text-[#FAF7F2]'
                              : 'text-stone-700 hover:text-[#1C1917]'
                          }`}
                        >
                          {isEn ? 'Fill Frame' : 'ملء الإطار'}
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5 text-[11px]">
                        {[60, 80, 100, 120, 140].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setHeroImageSize(preset);
                              persistHeroLayout(heroImageFit, preset);
                            }}
                            className={`px-2 py-0.5 border tabular-nums cursor-pointer transition-colors ${
                              heroImageSize === preset
                                ? 'border-[#9A6B2F] text-[#9A6B2F] font-semibold bg-[#FAF7F2]'
                                : 'border-stone-200 text-stone-600 hover:border-stone-400'
                            }`}
                          >
                            {preset}%
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <label
                        htmlFor="hero-image-size-range"
                        className="text-[11px] font-medium text-stone-600 whitespace-nowrap"
                      >
                        {isEn ? 'Image size' : 'حجم الصورة'}:
                      </label>
                      <input
                        id="hero-image-size-range"
                        type="range"
                        min={30}
                        max={140}
                        step={5}
                        value={heroImageSize}
                        onChange={(e) => {
                          const next = Number(e.target.value);
                          setHeroImageSize(next);
                          scheduleHeroLayoutSave(heroImageFit, next);
                        }}
                        className="flex-1 accent-[#9A6B2F] cursor-pointer"
                      />
                      <span className="text-[11px] font-semibold text-[#1C1917] tabular-nums w-9 text-end">
                        {heroImageSize}%
                      </span>
                      {savingHeroLayout && (
                        <span className="text-[11px] text-[#9A6B2F] whitespace-nowrap">
                          {isEn ? 'Saving...' : 'حفظ...'}
                        </span>
                      )}
                    </div>
                  </div>

                  {heroImageError && (
                    <p role="alert" className="text-xs text-red-800">
                      {heroImageError}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 4-Column Editorial Strip */}
          <div className="mt-10 pt-8 border-t border-stone-200 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div className="space-y-1">
              <p className="text-xs text-stone-500">
                {isEn ? 'Published Books' : 'إجمالي الكتب المنشورة'}
              </p>
              <p className="font-editorial text-2xl sm:text-3xl text-[#1C1917] tabular-nums">
                {authReady && !isVerifiedUser
                  ? isEn
                    ? 'After Sign-In'
                    : 'متاحة بعد الدخول'
                  : isEn
                    ? `${books.length} ${books.length === 1 ? 'Book' : 'Books'}`
                    : `${books.length} ${books.length === 1 ? 'كتاب' : 'كتب'}`}
              </p>
            </div>

            <div className="space-y-1">
              <p className="text-xs text-stone-500">
                {isEn ? 'Top Ranked Book' : 'الكتاب الأقوى تأثيراً'}
              </p>
              <p className="font-editorial text-xl sm:text-2xl text-[#1C1917] truncate">
                {authReady && !isVerifiedUser
                  ? isEn
                    ? 'Sign in to view'
                    : 'سجّل لعرض التصنيف'
                  : strongestBook
                    ? strongestBook.title
                    : isEn
                      ? 'In preparation'
                      : 'قيد الإعداد'}
              </p>
            </div>

            <div className="space-y-1">
              <p className="text-xs text-stone-500">
                {isEn ? 'Library Average Score' : 'متوسط قوة المكتبة'}
              </p>
              <p className="font-editorial text-2xl sm:text-3xl text-[#9A6B2F] tabular-nums">
                {authReady && !isVerifiedUser
                  ? '— / 100'
                  : `${averageStrength} / 100`}
              </p>
            </div>

            <div className="space-y-1">
              <p className="text-xs text-stone-500">
                {isEn ? 'Saved Notes' : 'الشروحات المحفوظة'}
              </p>
              <p className="font-editorial text-2xl sm:text-3xl text-[#1C1917] tabular-nums">
                {savedInsights.length}
              </p>
            </div>
          </div>
        </section>

        {/* Ranked Library Section */}
        <section
          id="library"
          className="py-14 lg:py-18 border-t border-stone-200/90 bg-[#F5F0E6]/60"
          aria-labelledby="library-heading"
        >
          <div className="max-w-7xl mx-auto px-6 lg:px-10 space-y-8">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-stone-200">
              <div className="space-y-2">
                <p className="text-xs tracking-wider text-[#9A6B2F] font-medium uppercase">
                  {isEn
                    ? 'Book Catalog & Impact Ranking'
                    : 'فهرس الكتب وتصنيف القوة'}
                </p>
                <h2
                  id="library-heading"
                  className="font-editorial text-3xl sm:text-4xl text-[#1C1917]"
                >
                  {isEn ? 'Curated Platform Library' : 'مكتبة المنصة المعتمدة'}
                </h2>
                <p className="text-sm text-stone-600">
                  {isAdmin
                    ? isEn
                      ? 'Signed in as Admin: you can add books, upload PDFs, adjust strength scores, or remove items.'
                      : 'أنت مسجل بصفتك المشرف؛ يمكنك إضافة الكتب ورفع ملفات PDF وتعديل ترتيب القوة أو حذف أي كتاب.'
                    : isEn
                      ? 'Explore Admin-curated books, read them in full PDF mode, and consult the Advisor on any passage.'
                      : 'استعرض الكتب المختارة من المشرف، واقرأها كاملة بصيغة PDF، واستعن بالمستشار لشرح أي نص.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                {isAdmin ? (
                  <>
                    <span className="text-xs font-medium text-[#9A6B2F]">
                      {isEn
                        ? `Admin (${user?.email})`
                        : `وضع المشرف (${user?.email})`}
                    </span>
                    {missingStarterBooks.length > 0 && (
                      <>
                        <span aria-hidden="true" className="text-stone-300">
                          ·
                        </span>
                        <button
                          type="button"
                          disabled={seedingStarter}
                          onClick={handleImportStarterBooks}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-[#9A6B2F] bg-white text-xs font-medium text-[#9A6B2F] hover:bg-[#9A6B2F] hover:text-white transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>
                            {seedingStarter
                              ? isEn
                                ? 'Restoring...'
                                : 'جاري الاستعادة...'
                              : isEn
                                ? `Restore Missing Books (${missingStarterBooks.length})`
                                : `استعادة الكتب الناقصة (${missingStarterBooks.length})`}
                          </span>
                        </button>
                      </>
                    )}
                    <span aria-hidden="true" className="text-stone-300">
                      ·
                    </span>
                    <a
                      href="#members"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1C1917] hover:text-[#9A6B2F] whitespace-nowrap"
                    >
                      <Users className="w-3.5 h-3.5 text-[#9A6B2F]" aria-hidden="true" />
                      <span>
                        {isEn
                          ? `Members (${platformMembers.length})`
                          : `الأعضاء المسجلون (${platformMembers.length})`}
                      </span>
                    </a>
                    <span aria-hidden="true" className="text-stone-300">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => signOutUser()}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 hover:text-[#1C1917] cursor-pointer whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isEn ? 'Sign Out' : 'تسجيل الخروج'}</span>
                    </button>
                  </>
                ) : user ? (
                  <>
                    <span className="text-xs text-stone-600">
                      {isEn
                        ? `Reader · ${user.displayName || user.email}`
                        : `وضع القارئ · ${user.displayName || user.email}`}
                    </span>
                    <span aria-hidden="true" className="text-stone-300">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => signOutUser()}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700 hover:text-[#1C1917] cursor-pointer whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isEn ? 'Sign Out' : 'تسجيل الخروج'}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleSignIn}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-white border border-stone-300 text-[#1C1917] hover:border-[#9A6B2F] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <LogIn className="w-3.5 h-3.5 text-[#9A6B2F]" aria-hidden="true" />
                    <span>
                      {isEn ? 'Sign in with Email' : 'تسجيل الدخول بالإيميل'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {authError && (
              <div
                role="alert"
                className="p-4 bg-red-50 border border-red-200 text-sm text-red-900"
              >
                {authError}
              </div>
            )}

            {/* Email Sign-In Gate when visitor hasn't signed in */}
            {authReady && !isVerifiedUser && (
              <div className="bg-white border border-stone-200 p-8 sm:p-12 text-center space-y-5">
                <div className="mx-auto w-12 h-12 border border-stone-200 bg-[#FAF7F2] flex items-center justify-center text-[#9A6B2F]">
                  <Mail className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="space-y-2 max-w-xl mx-auto">
                  <h3 className="font-editorial text-2xl sm:text-3xl text-[#1C1917]">
                    {isEn
                      ? 'Sign in with Email to Access the Library'
                      : 'سجّل دخولك بالإيميل لعرض كتب المكتبة'}
                  </h3>
                  <p className="text-sm text-stone-600 leading-relaxed">
                    {isEn
                      ? 'The Think Positive library is open to signed-in members. Sign in with Google to view all full books with multi-color highlights and text-to-speech read-aloud.'
                      : 'مكتبة «Think Positive» متاحة للأعضاء المسجلين بالبريد الإلكتروني. بمجرد تسجيل دخولك بحساب Google، ستظهر لك جميع الكتب كاملة مع ميزة التظليل بالألوان والاستماع الصوتي لأي نص داخل الكتاب.'}
                  </p>
                </div>
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleSignIn}
                    className="inline-flex items-center gap-2.5 px-6 py-3 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                  >
                    <LogIn className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Sign in with Email (Google)'
                        : 'تسجيل الدخول بالإيميل (Google)'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {(booksError || libraryActionError) && (
              <div
                role="alert"
                className="p-4 bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900 flex items-center justify-between gap-3"
              >
                <span>{libraryActionError || booksError}</span>
                {libraryActionError && (
                  <button
                    type="button"
                    onClick={() => setLibraryActionError(null)}
                    className="px-2.5 py-1 border border-red-300 bg-white text-xs text-red-800 hover:bg-red-100 cursor-pointer shrink-0"
                  >
                    {isEn ? 'Dismiss' : 'إغلاق'}
                  </button>
                )}
              </div>
            )}

            {/* Empty State when Admin hasn't published general books yet */}
            {authReady &&
              isVerifiedUser &&
              !booksLoading &&
              !booksError &&
              generalBooks.length === 0 && (
              <div className="bg-white border border-stone-200 p-8 sm:p-10 text-center space-y-5">
                {isAdmin ? (
                  <>
                    <h3 className="font-editorial text-2xl text-[#1C1917]">
                      {isEn
                        ? 'No General Books Published Yet'
                        : 'لم تقم بإضافة كتب عامة إلى هذا القسم بعد'}
                    </h3>
                    <p className="text-sm text-stone-600 max-w-xl mx-auto leading-relaxed">
                      {isEn
                        ? 'Once you add books or publish the curated starter set, signed-in visitors can read them here while religious books stay in their dedicated section below.'
                        : 'بمجرد إضافة كتبك هنا أو استيراد المجموعة التأسيسية، ستظهر فوراً لجميع زوار المنصة المسجلين بالإيميل دون اختلاط مع قسم الكتب الدينية المخصّص بالأسفل.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-4 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBook(null);
                          setDefaultBookCategory(undefined);
                          setIsAddModalOpen(true);
                        }}
                        className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                      >
                        <BookPlus className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {isEn
                            ? 'Add New Book (with PDF)'
                            : 'إضافة كتاب جديد (مع ملف PDF)'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={seedingStarter}
                        onClick={handleImportStarterBooks}
                        className="px-5 py-2.5 bg-white border border-stone-300 text-sm font-medium text-[#1C1917] hover:border-[#9A6B2F] transition-colors cursor-pointer disabled:opacity-60"
                      >
                        {seedingStarter
                          ? isEn
                            ? 'Restoring Books...'
                            : 'جاري استعادة الكتب...'
                          : isEn
                            ? `Restore Platform Books (${missingStarterBooks.length} Books)`
                            : `استعادة كتب المنصة (${missingStarterBooks.length} كتب)`}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h3 className="font-editorial text-2xl text-[#1C1917]">
                      {isEn ? 'Library In Preparation' : 'المكتبة قيد التجهيز'}
                    </h3>
                    <p className="text-sm text-stone-600 max-w-lg mx-auto leading-relaxed">
                      {isEn
                        ? 'The Admin has not published general books yet. You can still browse the Religious Books section or consult the Intellectual Advisor below anytime.'
                        : 'لم ينشر المشرف كتباً عامة في هذا القسم حتى الآن. يمكنك استعراض قسم الكتب الدينية أو تجربة المستشار الفكري أدناه في أي وقت.'}
                    </p>
                  </>
                )}
              </div>
            )}

            {generalBooks.length > 0 && (
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {[
                    'الكل',
                    ...BOOK_CATEGORIES.filter((cat) => cat !== 'الكتب الدينية'),
                  ].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setSelectedCategory(cat)}
                      className={`px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        selectedCategory === cat
                          ? 'bg-[#1C1917] text-[#FAF7F2]'
                          : 'bg-white text-stone-700 border border-stone-200 hover:border-stone-400'
                      }`}
                    >
                      {translateCategory(cat, lang)}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-3">
                  <div className="relative flex-1 sm:w-64">
                    <Search
                      className="w-4 h-4 text-stone-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        isEn
                          ? 'Search by title or author...'
                          : 'ابحث عن كتاب أو مؤلف...'
                      }
                      aria-label={
                        isEn
                          ? 'Search by title or author'
                          : 'ابحث عن كتاب أو مؤلف'
                      }
                      className="w-full ps-9 pe-3 py-2 bg-white border border-stone-300 text-xs text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setSortOrder((prev) =>
                        prev === 'strongest' ? 'weakest' : 'strongest'
                      )
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-stone-300 text-xs font-medium text-[#1C1917] hover:border-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {sortOrder === 'strongest' ? (
                      <>
                        <ArrowDownWideNarrow
                          className="w-4 h-4 text-[#9A6B2F]"
                          aria-hidden="true"
                        />
                        <span>
                          {isEn
                            ? 'Sort: Strongest First'
                            : 'الترتيب: من الأقوى للأضعف'}
                        </span>
                      </>
                    ) : (
                      <>
                        <ArrowUpNarrowWide
                          className="w-4 h-4 text-[#9A6B2F]"
                          aria-hidden="true"
                        />
                        <span>
                          {isEn
                            ? 'Sort: Lightest First'
                            : 'الترتيب: من الأضعف للأقوى'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {booksLoading && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="bg-white border border-stone-200 p-6 h-80 flex flex-col justify-between"
                  >
                    <div className="h-44 bg-stone-200/70" />
                    <div className="space-y-2">
                      <div className="h-4 w-2/3 bg-stone-200/70" />
                      <div className="h-3 w-1/2 bg-stone-200/70" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!booksLoading && sortedBooks.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                {sortedBooks.map((book, idx) => {
                  const isConfirmingDelete = pendingDeleteId === book.id;
                  const hasPdf = Boolean(book.pdfId);
                  return (
                    <article
                      key={book.id}
                      className="group bg-white border border-stone-200 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5"
                    >
                      <div>
                        <button
                          type="button"
                          onClick={() => setReadingBook(book)}
                          className="w-full text-start block cursor-pointer focus-visible:outline-2 focus-visible:outline-[#9A6B2F]"
                        >
                          <BookCoverArt
                            theme={book.coverTheme}
                            coverImageId={book.coverImageId}
                            title={book.title}
                            author={book.author}
                          />
                        </button>

                        <div className="p-6 space-y-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 tabular-nums">
                            <span className="font-semibold text-[#9A6B2F]">
                              {isEn
                                ? `Rank ${String(idx + 1).padStart(2, '0')}`
                                : `المرتبة ${String(idx + 1).padStart(2, '0')}`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{translateCategory(book.category, lang)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#1C1917] font-medium">
                              {isEn
                                ? `Score ${book.strengthScore}/100`
                                : `قوة ${book.strengthScore}/100`}
                            </span>
                            {hasPdf && book.totalPages ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {isEn
                                    ? `${book.totalPages} PDF pages`
                                    : `${book.totalPages} صفحة PDF`}
                                </span>
                              </>
                            ) : null}
                            {bookProgressMap[book.id]?.completed && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-800 font-medium">
                                  {isEn ? 'Completed' : 'تمت قراءته'}
                                </span>
                              </>
                            )}
                            {bookExamsMap[book.id] &&
                              evaluateExamAvailability(
                                bookExamsMap[book.id],
                                nowMs,
                                lang
                              ).isOpen && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <button
                                    type="button"
                                    onClick={() => setActiveContestBook(book)}
                                    className="text-[#9A6B2F] font-semibold hover:underline cursor-pointer"
                                  >
                                    {isEn ? 'Contest Open' : 'مسابقة مفتوحة'}
                                  </button>
                                </>
                              )}
                          </div>

                          <div
                            className="w-full h-1 bg-stone-200 overflow-hidden"
                            aria-label={
                              isEn
                                ? `Book impact score ${book.strengthScore} out of 100`
                                : `درجة قوة الكتاب ${book.strengthScore} من 100`
                            }
                          >
                            <div
                              className="h-full bg-[#9A6B2F] transition-all duration-300"
                              style={{ width: `${book.strengthScore}%` }}
                            />
                          </div>

                          <div>
                            <h3 className="font-editorial text-2xl text-[#1C1917] leading-snug line-clamp-1">
                              {book.title}
                            </h3>
                            <p className="text-xs text-stone-500 mt-0.5">
                              {book.author} ·{' '}
                              {getStrengthLabel(book.strengthScore, lang)}
                            </p>
                          </div>

                          <p className="text-sm text-stone-600 leading-relaxed line-clamp-2 min-h-[2.75rem]">
                            {book.summary ||
                              (isEn
                                ? 'Curated book in the positive mindset reading track.'
                                : 'كتاب مختار في مسار التفكير الإيجابي.')}
                          </p>
                        </div>
                      </div>

                      <div className="px-6 py-3.5 border-t border-stone-200/80 bg-[#FAF7F2]/60 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setReadingBook(book)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9A6B2F] hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {hasPdf
                                ? isEn
                                  ? 'Read & Listen'
                                  : 'قراءة واستماع'
                                : isEn
                                  ? 'Read & Listen'
                                  : 'قراءة واستماع'}
                            </span>
                          </button>
                          <span aria-hidden="true" className="text-stone-300">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => setDetailBook(book)}
                            className="text-xs font-medium text-[#1C1917] hover:text-[#9A6B2F] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {isEn ? 'Details' : 'التفاصيل'}
                          </button>
                          <span aria-hidden="true" className="text-stone-300">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => handleAskAdvisor(book)}
                            className="text-xs font-medium text-stone-600 hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {isEn ? 'Ask Advisor' : 'اسأل المستشار'}
                          </button>
                        </div>

                        {isAdmin && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!isConfirmingDelete ? (
                              <button
                                type="button"
                                aria-label={
                                  isEn
                                    ? `Delete ${book.title}`
                                    : `حذف كتاب ${book.title}`
                                }
                                onClick={() => setPendingDeleteId(book.id)}
                                className="p-1.5 text-stone-400 hover:text-red-800 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            ) : (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleDeleteBook(book.id).catch(
                                      () => undefined
                                    );
                                  }}
                                  className="px-2 py-1 text-[11px] font-medium bg-red-800 text-white hover:bg-red-900 cursor-pointer"
                                >
                                  {isEn ? 'Delete' : 'حذف'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteId(null)}
                                  className="px-2 py-1 text-[11px] text-stone-600 hover:text-[#1C1917] cursor-pointer"
                                >
                                  {isEn ? 'No' : 'لا'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {!booksLoading && generalBooks.length > 0 && sortedBooks.length === 0 && (
              <div className="bg-white border border-stone-200 p-8 text-center space-y-3">
                <p className="font-editorial text-2xl text-[#1C1917]">
                  {isEn
                    ? 'No books match your search'
                    : 'لا توجد كتب مطابقة لبحثك'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategory('الكل');
                  }}
                  className="text-xs font-medium text-[#9A6B2F] hover:underline underline-offset-4 cursor-pointer"
                >
                  {isEn ? 'Show All Books' : 'عرض جميع الكتب'}
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Dedicated Religious Books Section */}
        <section
          id="religion"
          className="py-14 lg:py-18 border-t border-stone-200/90 bg-[#FAF7F2]"
          aria-labelledby="religion-heading"
        >
          <div className="max-w-7xl mx-auto px-6 lg:px-10 space-y-8">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-stone-200">
              <div className="space-y-2">
                <p className="text-xs tracking-wider text-[#9A6B2F] font-medium uppercase">
                  {isEn
                    ? 'Spiritual Corner · Guidance & Serenity'
                    : 'القسم الديني · الهدي والسكينة'}
                </p>
                <h2
                  id="religion-heading"
                  className="font-editorial text-3xl sm:text-4xl text-[#1C1917]"
                >
                  {isEn ? 'Religious Books Section' : 'قسم الكتب الدينية'}
                </h2>
                <p className="text-sm text-stone-600 max-w-2xl">
                  {isEn
                    ? 'A dedicated space to upload and read religious and spiritual books in full PDF with color highlights, read-aloud audio, and page-by-page explanation via the Advisor.'
                    : 'ركن مخصّص لرفع وقراءة الكتب الدينية والروحانية كاملة بصيغة PDF، مع التحديد بالألوان، الاستماع الصوتي، وشرح الصفحات والمعاني عبر المستشار.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <span className="text-xs text-stone-500 tabular-nums">
                  {authReady && !isVerifiedUser
                    ? isEn
                      ? 'Available after sign-in'
                      : 'متاح بعد الدخول'
                    : isEn
                      ? `${religiousBooks.length} ${religiousBooks.length === 1 ? 'Religious Book' : 'Religious Books'}`
                      : `${religiousBooks.length} ${religiousBooks.length === 1 ? 'كتاب ديني' : 'كتب دينية'}`}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingBook(null);
                      setDefaultBookCategory('الكتب الدينية');
                      setIsAddModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <BookPlus className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Add Religious Book (PDF or Text)'
                        : 'إضافة كتاب ديني (PDF أو نص)'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {authReady && !isVerifiedUser ? (
              <div className="bg-white border border-stone-200 p-8 text-center space-y-4">
                <p className="font-editorial text-2xl text-[#1C1917]">
                  {isEn
                    ? 'Sign in with Email to Read Religious Books'
                    : 'سجّل دخولك بالإيميل لقراءة الكتب الدينية'}
                </p>
                <p className="text-sm text-stone-600 max-w-lg mx-auto leading-relaxed">
                  {isEn
                    ? 'Once signed in with Google, all uploaded religious books appear in full for reading and listening.'
                    : 'بمجرد تسجيل دخولك بحساب Google، تظهر لك جميع الكتب الدينية المرفوعة كاملة للقراءة والاستماع.'}
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isEn ? 'Sign in with Email' : 'تسجيل الدخول بالإيميل'}
                  </span>
                </button>
              </div>
            ) : !booksLoading && religiousBooks.length === 0 ? (
              <div className="bg-white border border-stone-200 p-8 sm:p-10 text-center space-y-4">
                <h3 className="font-editorial text-2xl text-[#1C1917]">
                  {isAdmin
                    ? isEn
                      ? 'No Religious Books Uploaded Yet'
                      : 'لم تقم برفع كتب دينية بعد'
                    : isEn
                      ? 'Religious Books Section In Preparation'
                      : 'قسم الكتب الدينية قيد التجهيز'}
                </h3>
                <p className="text-sm text-stone-600 max-w-lg mx-auto leading-relaxed">
                  {isAdmin
                    ? isEn
                      ? 'Click below to upload your first religious PDF book directly into this section for all signed-in readers.'
                      : 'اضغط على الزر أدناه لرفع أول كتاب ديني بصيغة PDF وسيُحفظ مباشرة في هذا القسم ليقرأه جميع الأعضاء.'
                    : isEn
                      ? 'Curated religious books will be published here soon for full reading inside the platform.'
                      : 'سيتم نشر الكتب الدينية المختارة هنا قريباً لتتمكن من قراءتها كاملة داخل المنصة.'}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingBook(null);
                      setDefaultBookCategory('الكتب الدينية');
                      setIsAddModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                  >
                    <BookPlus className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Upload First Religious Book (PDF)'
                        : 'رفع أول كتاب ديني (PDF)'}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                {religiousBooks.map((book, idx) => {
                  const isConfirmingDelete = pendingDeleteId === book.id;
                  const hasPdf = Boolean(book.pdfId);
                  return (
                    <article
                      key={`religion-${book.id}`}
                      className="group bg-white border border-stone-200 flex flex-col justify-between transition-transform duration-200 hover:-translate-y-0.5"
                    >
                      <div>
                        <button
                          type="button"
                          onClick={() => setReadingBook(book)}
                          className="w-full text-start block cursor-pointer focus-visible:outline-2 focus-visible:outline-[#9A6B2F]"
                        >
                          <BookCoverArt
                            theme={book.coverTheme}
                            coverImageId={book.coverImageId}
                            title={book.title}
                            author={book.author}
                          />
                        </button>

                        <div className="p-6 space-y-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 tabular-nums">
                            <span className="font-semibold text-[#9A6B2F]">
                              {isEn
                                ? `Religious Book ${String(idx + 1).padStart(2, '0')}`
                                : `كتاب ديني ${String(idx + 1).padStart(2, '0')}`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#1C1917] font-medium">
                              {isEn
                                ? `Score ${book.strengthScore}/100`
                                : `قوة ${book.strengthScore}/100`}
                            </span>
                            {hasPdf && book.totalPages ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {isEn
                                    ? `${book.totalPages} PDF pages`
                                    : `${book.totalPages} صفحة PDF`}
                                </span>
                              </>
                            ) : null}
                            {bookProgressMap[book.id]?.completed && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-800 font-medium">
                                  {isEn ? 'Completed' : 'تمت قراءته'}
                                </span>
                              </>
                            )}
                            {bookExamsMap[book.id] &&
                              evaluateExamAvailability(
                                bookExamsMap[book.id],
                                nowMs,
                                lang
                              ).isOpen && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <button
                                    type="button"
                                    onClick={() => setActiveContestBook(book)}
                                    className="text-[#9A6B2F] font-semibold hover:underline cursor-pointer"
                                  >
                                    {isEn ? 'Contest Open' : 'مسابقة مفتوحة'}
                                  </button>
                                </>
                              )}
                          </div>

                          <div>
                            <h3 className="font-editorial text-2xl text-[#1C1917] leading-snug line-clamp-1">
                              {book.title}
                            </h3>
                            <p className="text-xs text-stone-500 mt-0.5">
                              {book.author} ·{' '}
                              {getStrengthLabel(book.strengthScore, lang)}
                            </p>
                          </div>

                          <p className="text-sm text-stone-600 leading-relaxed line-clamp-2 min-h-[2.75rem]">
                            {book.summary ||
                              (isEn
                                ? 'Curated religious book for reflection and reading on the platform.'
                                : 'كتاب ديني مختار للقراءة والتدبر داخل المنصة.')}
                          </p>
                        </div>
                      </div>

                      <div className="px-6 py-3.5 border-t border-stone-200/80 bg-[#FAF7F2]/60 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setReadingBook(book)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9A6B2F] hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {isEn ? 'Read & Listen' : 'قراءة واستماع'}
                            </span>
                          </button>
                          <span aria-hidden="true" className="text-stone-300">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => setDetailBook(book)}
                            className="text-xs font-medium text-[#1C1917] hover:text-[#9A6B2F] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {isEn ? 'Details' : 'التفاصيل'}
                          </button>
                          <span aria-hidden="true" className="text-stone-300">
                            ·
                          </span>
                          <button
                            type="button"
                            onClick={() => handleAskAdvisor(book)}
                            className="text-xs font-medium text-stone-600 hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {isEn ? 'Ask Advisor' : 'اسأل المستشار'}
                          </button>
                        </div>

                        {isAdmin && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {!isConfirmingDelete ? (
                              <button
                                type="button"
                                aria-label={
                                  isEn
                                    ? `Delete ${book.title}`
                                    : `حذف كتاب ${book.title}`
                                }
                                onClick={() => setPendingDeleteId(book.id)}
                                className="p-1.5 text-stone-400 hover:text-red-800 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            ) : (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void handleDeleteBook(book.id).catch(
                                      () => undefined
                                    );
                                  }}
                                  className="px-2 py-1 text-[11px] font-medium bg-red-800 text-white hover:bg-red-900 cursor-pointer"
                                >
                                  {isEn ? 'Delete' : 'حذف'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteId(null)}
                                  className="px-2 py-1 text-[11px] text-stone-600 hover:text-[#1C1917] cursor-pointer"
                                >
                                  {isEn ? 'No' : 'لا'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Post-Reading Book Contests & Live Proctored Exams */}
        <section
          id="contests"
          className="py-14 lg:py-18 border-t border-stone-200/90 bg-[#F5F0E6]/45"
          aria-labelledby="contests-heading"
        >
          <div className="max-w-7xl mx-auto px-6 lg:px-10 space-y-8">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-stone-200">
              <div className="space-y-2">
                <p className="text-xs tracking-wider text-[#9A6B2F] font-medium uppercase">
                  {isEn
                    ? 'Post-Reading Challenges & Coin Rewards'
                    : 'مسابقات ما بعد القراءة · نظام الكوينز والمراقبة'}
                </p>
                <h2
                  id="contests-heading"
                  className="font-editorial text-3xl sm:text-4xl text-[#1C1917]"
                >
                  {isEn
                    ? 'Book Reading Contests & Proctored Exams'
                    : 'مسابقات الكتب والامتحانات المراقبة'}
                </h2>
                <p className="text-sm text-stone-600 max-w-2xl">
                  {isEn
                    ? 'Finish reading any book to unlock its scheduled full-screen exam, earn coins for every right answer, and remain focused while live screen monitoring is active.'
                    : 'بعد إتمام قراءة أي كتاب يمكنك دخول مسابقته في وضع ملء الشاشة وربح كوينز على كل إجابة صحيحة. الخروج من ملء الشاشة أو التبويب يغلق الامتحان حتى يأذن المشرف.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-4 shrink-0">
                {isVerifiedUser && (
                  <div className="bg-white border border-stone-200 px-4 py-2.5 flex items-center gap-4 text-xs tabular-nums">
                    <div className="flex items-center gap-1.5 text-[#1C1917] font-semibold">
                      <Coins
                        className="w-4 h-4 text-[#9A6B2F]"
                        aria-hidden="true"
                      />
                      <span>
                        {isEn
                          ? `${myWallet?.totalCoins ?? 0} Coins`
                          : `${myWallet?.totalCoins ?? 0} كوين`}
                      </span>
                    </div>
                    <span aria-hidden="true" className="text-stone-300">
                      |
                    </span>
                    <div className="flex items-center gap-1.5 text-stone-600">
                      <CheckCircle2
                        className="w-3.5 h-3.5 text-emerald-700"
                        aria-hidden="true"
                      />
                      <span>
                        {isEn
                          ? `${completedBooksCount} Completed`
                          : `${completedBooksCount} كتاب مكتمل`}
                      </span>
                    </div>
                  </div>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setContestBuilderBookId(books[0]?.id);
                      setIsContestBuilderOpen(true);
                    }}
                    disabled={books.length === 0}
                    className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Award className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Create / Edit Book Contest'
                        : 'إنشاء أو تعديل مسابقة كتاب'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {(contestActionError || quotaExhaustedBanner) && (
              <div
                role="alert"
                className="bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 leading-relaxed">
                  <p className="font-semibold">
                    {contestActionError || getQuotaErrorMessage(isEn)}
                  </p>
                  {quotaExhaustedBanner && (
                    <p className="text-red-800 flex flex-wrap items-center gap-4">
                      <a
                        href={FIRESTORE_CONSOLE_UPGRADE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline font-medium hover:text-red-950"
                      >
                        {isEn
                          ? 'Open Firestore Database Settings / Upgrade'
                          : 'فتح إعدادات قاعدة البيانات / الترقية في Firebase'}
                      </a>
                      <a
                        href={FIRESTORE_PRICING_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline font-medium hover:text-red-950"
                      >
                        {isEn
                          ? 'Firestore Quota Limits'
                          : 'حدود الباقة المجانية في Firebase'}
                      </a>
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
                  {quotaExhaustedBanner && (
                    <button
                      type="button"
                      onClick={() => resetFirestoreQuotaFlag()}
                      className="px-3 py-1 border border-red-300 bg-white text-red-900 hover:bg-red-100 cursor-pointer"
                    >
                      {isEn ? 'Retry' : 'إعادة الفحص'}
                    </button>
                  )}
                  {contestActionError && (
                    <button
                      type="button"
                      onClick={() => setContestActionError(null)}
                      className="px-3 py-1 border border-red-300 text-red-800 hover:bg-red-100 cursor-pointer"
                    >
                      {isEn ? 'Dismiss' : 'إغلاق'}
                    </button>
                  )}
                </div>
              </div>
            )}

            {authReady && !isVerifiedUser ? (
              <div className="bg-white border border-stone-200 p-8 text-center space-y-4">
                <p className="font-editorial text-2xl text-[#1C1917]">
                  {isEn
                    ? 'Sign in with Email to Join Book Contests'
                    : 'سجّل دخولك بالإيميل للمشاركة في المسابقات'}
                </p>
                <p className="text-sm text-stone-600 max-w-lg mx-auto leading-relaxed">
                  {isEn
                    ? 'Sign in to track completed books, enter live scheduled exams, and collect coin rewards.'
                    : 'بعد تسجيل الدخول يمكنك تتبع الكتب المكتملة، دخول الامتحانات في مواعيدها، وجمع نقاط الكوينز.'}
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isEn ? 'Sign in with Email' : 'تسجيل الدخول بالإيميل'}
                  </span>
                </button>
              </div>
            ) : booksWithContests.length === 0 ? (
              <div className="bg-white border border-stone-200 p-8 sm:p-10 text-center space-y-4">
                <h3 className="font-editorial text-2xl text-[#1C1917]">
                  {isAdmin
                    ? isEn
                      ? 'No Book Contests Created Yet'
                      : 'لم يتم إنشاء مسابقات للكتب بعد'
                    : isEn
                      ? 'Upcoming Contests Being Prepared'
                      : 'المسابقات قيد التجهيز'}
                </h3>
                <p className="text-sm text-stone-600 max-w-lg mx-auto leading-relaxed">
                  {isAdmin
                    ? isEn
                      ? 'Choose any book to write custom questions, set the opening/closing schedule, and monitor live examinee screens.'
                      : 'اختر أي كتاب لوضع أسئلة المسابقة والإجابات الصحيحة، تحديد وقت الفتح والإغلاق، ومراقبة شاشات المتسابقين لحظة بلحظة.'
                    : isEn
                      ? 'Read books across the library and religious section — once a contest opens, you can enter directly from here.'
                      : 'استمر في قراءة الكتب في المكتبة والقسم الديني — بمجرد فتح مسابقة لأي كتاب ستظهر هنا فوراً.'}
                </p>
                {isAdmin && books.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setContestBuilderBookId(books[0]?.id);
                      setIsContestBuilderOpen(true);
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                  >
                    <Award className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Create First Contest'
                        : 'إنشاء أول مسابقة كتاب'}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {booksWithContests.map((book) => {
                  const exam = bookExamsMap[book.id];
                  const availability = evaluateExamAvailability(
                    exam,
                    nowMs,
                    lang
                  );
                  const progress = bookProgressMap[book.id];
                  const attempt = myAttemptsByBookId[book.id];
                  const hasCompletedBook = Boolean(progress?.completed);
                  const isBusyStatus = quickExamStatusBusyId === book.id;

                  return (
                    <article
                      key={`contest-${book.id}`}
                      className="bg-white border border-stone-200 p-6 flex flex-col justify-between gap-5"
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                          <span
                            className={`font-semibold ${
                              availability.isOpen
                                ? 'text-emerald-700'
                                : 'text-stone-500'
                            }`}
                          >
                            {availability.label}
                          </span>
                          <span className="inline-flex items-center gap-1 font-semibold text-[#9A6B2F]">
                            <Coins className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>
                              {isEn
                                ? `${exam.pointsPerQuestion} / right answer`
                                : `${exam.pointsPerQuestion} كوين / إجابة`}
                            </span>
                          </span>
                        </div>

                        <div>
                          <p className="text-[11px] text-[#9A6B2F] font-medium truncate">
                            {book.title}
                          </p>
                          <h3 className="font-editorial text-2xl text-[#1C1917] leading-snug mt-0.5">
                            {exam.title}
                          </h3>
                        </div>

                        {exam.description && (
                          <p className="text-xs text-stone-600 leading-relaxed line-clamp-2">
                            {exam.description}
                          </p>
                        )}

                        <div className="text-xs text-stone-500 space-y-1 pt-1 border-t border-stone-100 tabular-nums">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span>
                              {isEn
                                ? `${exam.questions.length} Questions`
                                : `${exam.questions.length} سؤال`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock
                                className="w-3.5 h-3.5"
                                aria-hidden="true"
                              />
                              <span>
                                {isEn
                                  ? `${exam.durationMinutes} min`
                                  : `${exam.durationMinutes} دقيقة`}
                              </span>
                            </span>
                          </div>
                          {exam.statusMode === 'auto' &&
                            (exam.opensAtMs > 0 || exam.closesAtMs > 0) && (
                              <p className="text-[11px] text-stone-500">
                                {exam.opensAtMs > 0
                                  ? `${isEn ? 'Opens:' : 'يفتح:'} ${formatScheduleDateTime(exam.opensAtMs, lang)}`
                                  : ''}
                                {exam.opensAtMs > 0 && exam.closesAtMs > 0
                                  ? ' · '
                                  : ''}
                                {exam.closesAtMs > 0
                                  ? `${isEn ? 'Closes:' : 'يغلق:'} ${formatScheduleDateTime(exam.closesAtMs, lang)}`
                                  : ''}
                              </p>
                            )}
                        </div>

                        {/* Status line for this member */}
                        <div className="text-xs bg-[#FAF7F2] border border-stone-200 px-3 py-2 flex items-center justify-between gap-2">
                          <span className="text-stone-600">
                            {attempt
                              ? translateAttemptStatus(attempt.status, lang)
                              : hasCompletedBook
                                ? isEn
                                  ? 'Book finished — ready for exam'
                                  : 'تم إنهاء الكتاب — جاهز للامتحان'
                                : isEn
                                  ? 'Finish reading book to unlock'
                                  : 'أكمل قراءة الكتاب لفتح المسابقة'}
                          </span>
                          {attempt?.status === 'submitted' && (
                            <span className="font-semibold text-[#9A6B2F] tabular-nums">
                              +{attempt.coinsEarned}{' '}
                              {isEn ? 'Coins' : 'كوين'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2.5">
                        <button
                          type="button"
                          onClick={() => setActiveContestBook(book)}
                          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                        >
                          {attempt?.status === 'locked' ||
                          attempt?.status === 'permanently_closed' ? (
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <Maximize2
                              className="w-3.5 h-3.5"
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {attempt?.status === 'submitted'
                              ? isEn
                                ? 'View Result & Answers'
                                : 'عرض النتيجة والإجابات'
                              : attempt?.status === 'locked'
                                ? isEn
                                  ? 'Locked — Waiting for Admin'
                                  : 'مغلق — بانتظار إذن المشرف'
                                : attempt?.status === 'permanently_closed'
                                  ? isEn
                                    ? 'Closed by Admin'
                                    : 'مغلق نهائياً'
                                  : attempt?.status === 'reentry_granted'
                                    ? isEn
                                      ? 'Re-enter Exam (Full Screen)'
                                      : 'إعادة دخول الامتحان (ملء الشاشة)'
                                    : attempt?.status === 'in_progress'
                                      ? isEn
                                        ? 'Resume Exam (Full Screen)'
                                        : 'استكمال الامتحان (ملء الشاشة)'
                                      : isEn
                                        ? 'Enter Exam (Full Screen)'
                                        : 'بدء المسابقة بملء الشاشة'}
                          </span>
                        </button>

                        {isAdmin && (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stone-200 text-[11px]">
                            <button
                              type="button"
                              onClick={() => {
                                setContestBuilderBookId(book.id);
                                setIsContestBuilderOpen(true);
                              }}
                              className="text-[#9A6B2F] font-medium hover:underline cursor-pointer"
                            >
                              {isEn ? 'Edit Questions' : 'تعديل الأسئلة والوقت'}
                            </button>
                            <div className="flex items-center gap-2">
                              {exam.statusMode !== 'force_open' && (
                                <button
                                  type="button"
                                  disabled={isBusyStatus}
                                  onClick={() =>
                                    handleQuickExamStatus(exam, 'force_open')
                                  }
                                  className="px-2 py-1 border border-emerald-700 text-emerald-800 hover:bg-emerald-50 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {isEn ? 'Open Now' : 'فتح الآن'}
                                </button>
                              )}
                              {exam.statusMode !== 'force_closed' && (
                                <button
                                  type="button"
                                  disabled={isBusyStatus}
                                  onClick={() =>
                                    handleQuickExamStatus(exam, 'force_closed')
                                  }
                                  className="px-2 py-1 border border-red-700 text-red-800 hover:bg-red-50 transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {isEn ? 'Close Now' : 'إغلاق الآن'}
                                </button>
                              )}
                              {exam.statusMode !== 'auto' && (
                                <button
                                  type="button"
                                  disabled={isBusyStatus}
                                  onClick={() =>
                                    handleQuickExamStatus(exam, 'auto')
                                  }
                                  className="px-2 py-1 border border-stone-300 text-stone-700 hover:border-[#9A6B2F] transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {isEn ? 'Schedule' : 'حسب الوقت'}
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Admin Live Screen Monitoring & Control Console */}
            {isAdmin && user && (
              <div className="pt-4">
                <ContestProctorConsole
                  adminUser={user}
                  attempts={examAttemptsList}
                  wallets={walletsList}
                  examsByBookId={bookExamsMap}
                />
              </div>
            )}
          </div>
        </section>

        {/* Trained Gemini Advisor Section */}
        <AdvisorWorkspace
          books={books}
          selectedBookId={advisorBookId}
          onSelectBookId={setAdvisorBookId}
          prefillPrompt={advisorPrefill}
          onClearPrefill={() => setAdvisorPrefill('')}
          canSaveInsights={Boolean(user)}
          onSaveInsight={handleSaveInsight}
        />

        {/* Saved Intellectual Insights Archive */}
        <section
          id="insights"
          className="py-14 border-t border-stone-200/90 bg-[#F5F0E6]/50"
          aria-labelledby="insights-heading"
        >
          <div className="max-w-7xl mx-auto px-6 lg:px-10 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-stone-200">
              <div className="space-y-1.5">
                <p className="text-xs tracking-wider text-[#9A6B2F] font-medium uppercase">
                  {isEn
                    ? 'Reflections & Saved Explanations'
                    : 'دفتر التأملات والشروحات'}
                </p>
                <h2
                  id="insights-heading"
                  className="font-editorial text-3xl text-[#1C1917]"
                >
                  {isEn
                    ? 'Your Saved Advisor Notes'
                    : 'ملاحظاتك المحفوظة من المستشار'}
                </h2>
              </div>
              <p className="text-xs text-stone-500 tabular-nums">
                {isEn
                  ? `${savedInsights.length} saved notes`
                  : `${savedInsights.length} ملاحظة محفوظة`}
              </p>
            </div>

            {insightsActionError && (
              <div
                role="alert"
                className="p-3.5 bg-red-50 border border-red-200 text-xs text-red-900 flex items-center justify-between gap-3"
              >
                <span>{insightsActionError}</span>
                <button
                  type="button"
                  onClick={() => setInsightsActionError(null)}
                  className="px-2.5 py-1 border border-red-300 bg-white text-red-800 hover:bg-red-100 cursor-pointer shrink-0"
                >
                  {isEn ? 'Dismiss' : 'إغلاق'}
                </button>
              </div>
            )}

            {!user ? (
              <div className="bg-white border border-stone-200 p-8 text-center space-y-3">
                <p className="text-sm text-stone-600">
                  {isEn
                    ? 'Sign in with Google to save explanations of complex passages and curated deeper book recommendations in your personal notebook.'
                    : 'يمكنك تسجيل الدخول بحساب Google لحفظ شروحات النصوص الغامضة وترشيحات الكتب الأعمق في دفترك الشخصي.'}
                </p>
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="px-5 py-2 text-xs font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                >
                  {isEn ? 'Sign in with Google' : 'تسجيل الدخول بحساب Google'}
                </button>
              </div>
            ) : savedInsights.length === 0 ? (
              <div className="bg-white border border-stone-200 p-8 text-center">
                <p className="text-sm text-stone-600">
                  {isEn
                    ? 'No saved notes yet. Whenever the Intellectual Advisor explains a passage or suggests deeper reads, click "Save to My Notes" to keep it here.'
                    : 'لم تحفظ أي شرح بعد. عندما يوضح لك المستشار الفكري نصاً غامضاً أو يرشح لك كتباً أعمق، اضغط على «حفظ الشرح في ملاحظاتي» لتدوينه هنا.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {savedInsights.map((item) => (
                  <article
                    key={item.id}
                    className="bg-white border border-stone-200 p-6 space-y-4 flex flex-col justify-between"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-3 text-xs text-stone-500">
                        <span className="font-medium text-[#9A6B2F]">
                          {item.bookTitle}
                        </span>
                        <button
                          type="button"
                          aria-label={isEn ? 'Delete note' : 'حذف الملاحظة'}
                          onClick={() => handleDeleteInsight(item.id)}
                          className="p-1 text-stone-400 hover:text-red-800 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      <p className="text-xs font-medium text-stone-700 bg-[#FAF7F2] p-3 border border-stone-200/80 leading-relaxed">
                        {item.passage}
                      </p>

                      <div className="text-stone-700 max-h-60 overflow-y-auto pe-1">
                        <FormattedAdvisorText text={item.explanation} compact />
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* About Platform & Creator Section */}
        <section
          id="about"
          className="py-16 border-t border-stone-200/90 bg-[#FAF7F2]"
          aria-labelledby="about-heading"
        >
          <div className="max-w-7xl mx-auto px-6 lg:px-10">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-7 space-y-4">
                <p className="text-xs tracking-wider text-[#9A6B2F] font-medium uppercase">
                  {isEn ? 'About the Platform' : 'عن المنصة · About'}
                </p>
                <h2
                  id="about-heading"
                  className="font-editorial text-3xl sm:text-4xl text-[#1C1917] leading-tight text-balance"
                >
                  {isEn ? (
                    <>
                      The <span className="font-brand">Think Positive</span> Vision for Cultivating Positive Awareness
                    </>
                  ) : (
                    <>
                      رؤية <span dir="ltr" className="font-brand">Think Positive</span> لبناء الوعي الإيجابي
                    </>
                  )}
                </h2>
                <p className="text-sm sm:text-base text-stone-600 leading-8">
                  {isEn ? (
                    <>
                      <strong className="text-[#1C1917]">Think Positive</strong> was founded and curated by{' '}
                      <strong className="text-[#1C1917]">
                        {ownerName || 'Fady Hosne'}
                      </strong>{' '}
                      as a calm digital library bringing together the most impactful books on positive psychology and self-growth in a focused, bilingual reading experience.
                    </>
                  ) : (
                    <>
                      انطلقت منصة <strong className="text-[#1C1917]">Think Positive</strong> بمبادرة وإشراف{' '}
                      <strong className="text-[#1C1917]" dir="ltr">
                        {ownerName || 'Fady Hosne'}
                      </strong>{' '}
                      لتكون مكتبة رقمية هادئة تجمع أقوى كتب علم النفس الإيجابي وتطوير الذات في تجربة قراءة عربية واضحة وعميقة.
                    </>
                  )}
                </p>
                <p className="text-sm text-stone-600 leading-7">
                  {isEn
                    ? 'The platform lets you read full PDF books, highlight inspiring passages in multiple colors, listen to audio narration, and consult the Intellectual Advisor to break down any page or complex concept step by step.'
                    : 'تتيح لك المنصة قراءة الكتب كاملة بصيغة PDF، تمييز العبارات الملهمة بألوان متعددة، الاستماع الصوتي للنصوص، واستشارة المستشار الفكري لشرح أي صفحة أو فكرة غامضة خطوة بخطوة.'}
                </p>
              </div>

              <div className="lg:col-span-5">
                <div className="bg-white border border-stone-200 p-6 sm:p-8 space-y-5">
                  <div className="flex items-center gap-4">
                    <div
                      className="w-14 h-14 bg-[#F5F0E6] border border-stone-200 flex items-center justify-center font-brand text-xl font-semibold text-[#9A6B2F] shrink-0"
                      dir="ltr"
                      aria-hidden="true"
                    >
                      FH
                    </div>
                    <div className="min-w-0 space-y-1">
                      <p className="text-xs font-medium text-[#9A6B2F]">
                        {translateOwnerTitle(ownerTitle, lang)}
                      </p>
                      <h3
                        className="font-brand text-2xl font-semibold text-[#1C1917] tracking-tight"
                        dir="ltr"
                      >
                        {ownerName || 'Fady Hosne'}
                      </h3>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-stone-200 grid grid-cols-3 gap-4 text-center">
                    <div>
                      <p className="text-xs text-stone-500">
                        {isEn ? 'Library' : 'المكتبة'}
                      </p>
                      <p className="text-sm font-semibold text-[#1C1917] mt-0.5 tabular-nums">
                        {isEn
                          ? `${books.length} ${books.length === 1 ? 'Book' : 'Books'}`
                          : `${books.length} كتاب`}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-stone-500">
                        {isEn ? 'Reader' : 'القارئ'}
                      </p>
                      <p className="text-sm font-semibold text-[#1C1917] mt-0.5">
                        {isEn ? 'Marks & Audio' : 'تحديد وصوت'}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-stone-500">
                        {isEn ? 'Advisor' : 'المستشار'}
                      </p>
                      <p className="text-sm font-semibold text-[#1C1917] mt-0.5">
                        {isEn ? 'Instant Clarity' : 'شرح فوري'}
                      </p>
                    </div>
                  </div>

                  {isAdmin && (
                    <div className="pt-2 border-t border-stone-200 flex justify-end">
                      <button
                        type="button"
                        onClick={handleOpenOwnerEditor}
                        className="inline-flex items-center gap-1.5 text-xs text-[#9A6B2F] hover:text-[#1C1917] transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {isEn
                            ? 'Edit Founder Details'
                            : 'تعديل بيانات المؤسس'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Admin-Only Registered Members Directory */}
        {isAdmin && (
          <section
            id="members"
            className="py-14 border-t border-stone-200/90 bg-[#FAF7F2]"
            aria-labelledby="members-heading"
          >
            <div className="max-w-7xl mx-auto px-6 lg:px-10 space-y-6">
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-4 border-b border-stone-200">
                <div className="space-y-1.5">
                  <p className="text-xs tracking-wider text-[#9A6B2F] font-medium uppercase">
                    {isEn
                      ? 'Members Directory — Admin Only'
                      : 'سجل الأعضاء — خاص بالمشرف فقط'}
                  </p>
                  <h2
                    id="members-heading"
                    className="font-editorial text-3xl text-[#1C1917]"
                  >
                    {isEn
                      ? 'Registered Platform Members'
                      : 'الأعضاء المسجلون على المنصة'}
                  </h2>
                  <p className="text-xs text-stone-600">
                    {isEn
                      ? 'Every visitor who signs in with email to access the library is automatically logged here with their name, email, and activity timestamps.'
                      : 'كل زائر يسجل دخوله بالإيميل لعرض الكتب يُسجل اسمه وبريده الإلكتروني وتوقيت دخوله هنا تلقائياً.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <div className="relative w-64">
                    <Search
                      className="w-4 h-4 text-stone-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={membersSearch}
                      onChange={(e) => setMembersSearch(e.target.value)}
                      placeholder={
                        isEn
                          ? 'Search by name or email...'
                          : 'ابحث بالاسم أو البريد...'
                      }
                      aria-label={
                        isEn
                          ? 'Search registered members'
                          : 'ابحث في الأعضاء المسجلين'
                      }
                      className="w-full ps-9 pe-3 py-2 bg-white border border-stone-300 text-xs text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                    />
                  </div>
                  <p className="text-xs font-medium text-[#1C1917] tabular-nums">
                    {isEn
                      ? `Total: ${platformMembers.length} ${platformMembers.length === 1 ? 'member' : 'members'}`
                      : `الإجمالي: ${platformMembers.length} عضو`}
                  </p>
                </div>
              </div>

              {filteredMembers.length === 0 ? (
                <div className="bg-white border border-stone-200 p-8 text-center">
                  <p className="text-sm text-stone-600">
                    {platformMembers.length === 0
                      ? isEn
                        ? 'No members have signed in yet. Every person who signs in with email will appear here automatically.'
                        : 'لا يوجد أعضاء مسجلون حتى الآن. سيظهر كل شخص يسجل دخوله بالإيميل هنا فوراً.'
                      : isEn
                        ? 'No matching members found.'
                        : 'لا توجد نتائج مطابقة لبحثك في قائمة الأعضاء.'}
                  </p>
                </div>
              ) : (
                <div className="bg-white border border-stone-200 divide-y divide-stone-200">
                  {filteredMembers.map((member) => (
                    <div
                      key={member.uid}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        {member.photoUrl ? (
                          <img
                            src={member.photoUrl}
                            alt={member.displayName}
                            referrerPolicy="no-referrer"
                            className="w-11 h-11 object-cover border border-stone-200 shrink-0"
                          />
                        ) : (
                          <div className="w-11 h-11 bg-[#F5F0E6] border border-stone-200 flex items-center justify-center font-editorial text-lg text-[#9A6B2F] shrink-0">
                            {member.displayName.slice(0, 1)}
                          </div>
                        )}
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="text-sm font-semibold text-[#1C1917] truncate">
                              {member.displayName}
                            </p>
                            {member.email.toLowerCase() === 'hosnenapeh4@gmail.com' && (
                              <span className="text-[11px] font-medium text-[#9A6B2F]">
                                {isEn ? '· Admin' : '· المشرف'}
                              </span>
                            )}
                          </div>
                          <p
                            className="text-xs text-stone-600 truncate"
                            dir="ltr"
                          >
                            {member.email}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-stone-600 tabular-nums shrink-0">
                        <div>
                          <span className="text-stone-400">
                            {isEn ? 'Sign-ins: ' : 'مرات الدخول: '}
                          </span>
                          <span className="font-semibold text-[#1C1917]">
                            {member.signInCount}
                          </span>
                        </div>
                        <div>
                          <span className="text-stone-400">
                            {isEn ? 'First sign-in: ' : 'أول تسجيل: '}
                          </span>
                          <span>
                            {formatLocalizedDateTime(member.firstSignInAt, lang)}
                          </span>
                        </div>
                        <div>
                          <span className="text-stone-400">
                            {isEn ? 'Last active: ' : 'آخر نشاط: '}
                          </span>
                          <span className="text-[#9A6B2F] font-medium">
                            {formatLocalizedDateTime(member.lastSignInAt, lang)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      <footer className="border-t border-stone-200 bg-[#FAF7F2] py-10">
        <div className="max-w-7xl mx-auto px-6 lg:px-10 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-stone-500">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-brand text-lg font-semibold text-[#1C1917]" dir="ltr">
              Think Positive
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {isEn
                ? 'Deep Reading & Positive Mindset Platform'
                : 'منصة القراءة العميقة وبناء العقلية الإيجابية'}
            </span>
            {ownerName && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#1C1917] font-medium">
                  {translateOwnerTitle(ownerTitle, lang)}: {ownerName}
                </span>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-6">
            <a href="#library" className="hover:text-[#1C1917] transition-colors">
              {isEn ? 'Library' : 'مكتبة الكتب'}
            </a>
            <a href="#religion" className="hover:text-[#1C1917] transition-colors">
              {isEn ? 'Religious Books' : 'الكتب الدينية'}
            </a>
            <a href="#contests" className="hover:text-[#1C1917] transition-colors">
              {isEn ? 'Contests' : 'المسابقات'}
            </a>
            <a href="#advisor" className="hover:text-[#1C1917] transition-colors">
              {isEn ? 'Advisor' : 'المستشار الفكري'}
            </a>
            <a href="#insights" className="hover:text-[#1C1917] transition-colors">
              {isEn ? 'My Notes' : 'ملاحظاتي'}
            </a>
            <a href="#about" className="hover:text-[#1C1917] transition-colors">
              {isEn ? 'About' : 'عن المنصة'}
            </a>
          </div>
        </div>
      </footer>

      {/* Modals */}
      {isAdmin && (
        <AddBookModal
          isOpen={isAddModalOpen}
          initialBook={editingBook}
          defaultCategory={defaultBookCategory}
          onClose={() => {
            setIsAddModalOpen(false);
            setEditingBook(null);
            setDefaultBookCategory(undefined);
          }}
          onSave={handleSaveBook}
        />
      )}

      <BookDetailModal
        book={detailBook}
        rankIndex={
          detailBook
            ? detailBook.category === 'الكتب الدينية'
              ? Math.max(
                  0,
                  religiousBooks.findIndex((b) => b.id === detailBook.id)
                )
              : Math.max(
                  0,
                  sortedBooks.findIndex((b) => b.id === detailBook.id)
                )
            : 0
        }
        canModify={isAdmin}
        isSignedIn={isVerifiedUser}
        bookProgress={detailBook ? bookProgressMap[detailBook.id] ?? null : null}
        bookExam={detailBook ? bookExamsMap[detailBook.id] ?? null : null}
        examAttempt={
          detailBook ? myAttemptsByBookId[detailBook.id] ?? null : null
        }
        onClose={() => setDetailBook(null)}
        onEdit={(book) => {
          setEditingBook(book);
          setIsAddModalOpen(true);
        }}
        onUpdateScore={handleUpdateScore}
        onDelete={handleDeleteBook}
        onAskAdvisor={handleAskAdvisor}
        onOpenReader={(book) => setReadingBook(book)}
        onAttachPdf={handleAttachPdfToBook}
        onUpdateCover={handleUpdateBookCover}
        onToggleCompleted={handleToggleBookCompleted}
        onOpenContest={(book) => {
          setDetailBook(null);
          setActiveContestBook(book);
        }}
        onManageContest={(book) => {
          setDetailBook(null);
          setContestBuilderBookId(book.id);
          setIsContestBuilderOpen(true);
        }}
      />

      <PdfReaderModal
        book={readingBook}
        allBooks={books}
        userId={uid}
        canModify={isAdmin}
        canSaveInsights={Boolean(user)}
        userBookProgress={
          readingBook ? bookProgressMap[readingBook.id] ?? null : null
        }
        hasOpenExam={
          readingBook && bookExamsMap[readingBook.id]
            ? evaluateExamAvailability(
                bookExamsMap[readingBook.id],
                nowMs,
                lang
              ).isOpen
            : false
        }
        onClose={() => setReadingBook(null)}
        onSaveProgress={handleSaveReadingProgress}
        onSaveUserProgress={handleSaveUserBookProgress}
        onOpenBookContest={(book) => {
          setReadingBook(null);
          setActiveContestBook(book);
        }}
        onSaveInsight={handleSaveInsight}
        onAttachPdf={handleAttachPdfToBook}
      />

      {isAdmin && uid && (
        <ContestBuilderModal
          isOpen={isContestBuilderOpen}
          adminUid={uid}
          books={books}
          examsByBookId={bookExamsMap}
          initialBookId={contestBuilderBookId}
          onClose={() => setIsContestBuilderOpen(false)}
        />
      )}

      <ProctoredExamModal
        isOpen={Boolean(activeContestBook)}
        user={user}
        book={activeContestBook}
        exam={
          activeContestBook
            ? bookExamsMap[activeContestBook.id] ?? null
            : null
        }
        progress={
          activeContestBook
            ? bookProgressMap[activeContestBook.id] ?? null
            : null
        }
        attempt={
          activeContestBook
            ? myAttemptsByBookId[activeContestBook.id] ?? null
            : null
        }
        wallet={myWallet}
        onClose={() => setActiveContestBook(null)}
        onMarkBookCompleted={
          isAdmin || activeContestBook
            ? async (bookId) => {
                await handleToggleBookCompleted(bookId, true);
              }
            : undefined
        }
      />
    </div>
  );
}
