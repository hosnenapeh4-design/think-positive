import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Coins,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  db,
  FIRESTORE_CONSOLE_UPGRADE_URL,
  FIRESTORE_PRICING_URL,
  formatFirestoreUiError,
  isQuotaExceededError,
  markFirestoreQuotaExhausted,
  raceWriteWithTimeout,
  resetFirestoreQuotaFlag,
  retryFirestoreConnection,
} from '../lib/firebase';
import {
  fromDatetimeLocalValue,
  toDatetimeLocalValue,
} from '../lib/examUtils';
import { useLanguage } from '../lib/i18n';
import type {
  BookExamRecord,
  BookRecord,
  ExamQuestion,
  ExamStatusMode,
} from '../types';

interface ContestBuilderModalProps {
  isOpen: boolean;
  adminUid: string;
  books: BookRecord[];
  examsByBookId: Record<string, BookExamRecord>;
  initialBookId?: string;
  onClose: () => void;
}

function makeQuestion(idx: number, isEn: boolean): ExamQuestion {
  return {
    id: `q_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    prompt: '',
    options: isEn ? ['', '', '', ''] : ['', '', '', ''],
    correctIndex: 0,
  };
}

export const ContestBuilderModal: React.FC<ContestBuilderModalProps> = ({
  isOpen,
  adminUid,
  books,
  examsByBookId,
  initialBookId,
  onClose,
}) => {
  const { lang, dir } = useLanguage();
  const isEn = lang === 'en';

  const [selectedBookId, setSelectedBookId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [statusMode, setStatusMode] = useState<ExamStatusMode>('auto');
  const [opensAtLocal, setOpensAtLocal] = useState('');
  const [closesAtLocal, setClosesAtLocal] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(15);
  const [pointsPerQuestion, setPointsPerQuestion] = useState(5);
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [retryingAction, setRetryingAction] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorIsQuota, setErrorIsQuota] = useState(false);
  const lastFailedActionRef = useRef<(() => Promise<void>) | null>(null);

  const loadBookExamIntoForm = (bookId: string) => {
    const book = books.find((b) => b.id === bookId);
    const existing = examsByBookId[bookId];
    setConfirmDelete(false);
    setError(null);
    setErrorIsQuota(false);
    lastFailedActionRef.current = null;
    if (existing) {
      setTitle(existing.title);
      setDescription(existing.description);
      setStatusMode(existing.statusMode);
      setOpensAtLocal(toDatetimeLocalValue(existing.opensAtMs));
      setClosesAtLocal(toDatetimeLocalValue(existing.closesAtMs));
      setDurationMinutes(existing.durationMinutes);
      setPointsPerQuestion(existing.pointsPerQuestion);
      setQuestions(
        existing.questions.length > 0
          ? existing.questions.map((q) => ({
              ...q,
              options: [...q.options],
            }))
          : [makeQuestion(0, isEn)]
      );
    } else {
      setTitle(
        book
          ? isEn
            ? `Contest: ${book.title}`
            : `مسابقة كتاب: ${book.title}`
          : ''
      );
      setDescription(
        isEn
          ? 'Answer each question carefully after finishing the book. Leaving full-screen locks the exam automatically.'
          : 'أجب عن الأسئلة بعد إتمام قراءة الكتاب. الخروج من وضع ملء الشاشة أو مغادرة المنصة يغلق الامتحان تلقائياً.'
      );
      setStatusMode('force_open');
      setOpensAtLocal('');
      setClosesAtLocal('');
      setDurationMinutes(15);
      setPointsPerQuestion(5);
      setQuestions([makeQuestion(0, isEn)]);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const defaultId = initialBookId || books[0]?.id || '';
    if (!defaultId) return;
    setSelectedBookId(defaultId);
    loadBookExamIntoForm(defaultId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialBookId, books.length]);

  if (!isOpen) return null;

  const selectedBook = books.find((b) => b.id === selectedBookId) || null;
  const existingExam = selectedBookId ? examsByBookId[selectedBookId] : null;

  const handleBookChange = (nextBookId: string) => {
    setSelectedBookId(nextBookId);
    loadBookExamIntoForm(nextBookId);
  };

  const updateQuestion = (index: number, patch: Partial<ExamQuestion>) => {
    setQuestions((prev) =>
      prev.map((q, idx) => (idx === index ? { ...q, ...patch } : q))
    );
  };

  const updateOption = (qIdx: number, optIdx: number, value: string) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIdx) return q;
        const nextOpts = [...q.options];
        nextOpts[optIdx] = value;
        return { ...q, options: nextOpts };
      })
    );
  };

  const addOption = (qIdx: number) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIdx || q.options.length >= 6) return q;
        return { ...q, options: [...q.options, ''] };
      })
    );
  };

  const removeOption = (qIdx: number, optIdx: number) => {
    setQuestions((prev) =>
      prev.map((q, idx) => {
        if (idx !== qIdx || q.options.length <= 2) return q;
        const nextOpts = q.options.filter((_, i) => i !== optIdx);
        let nextCorrect = q.correctIndex;
        if (q.correctIndex === optIdx) nextCorrect = 0;
        else if (q.correctIndex > optIdx) nextCorrect = q.correctIndex - 1;
        return { ...q, options: nextOpts, correctIndex: nextCorrect };
      })
    );
  };

  const moveQuestion = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= questions.length) return;
    setQuestions((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const applyQuickSchedule = (hoursDuration: number) => {
    const now = Date.now();
    setStatusMode('auto');
    setOpensAtLocal(toDatetimeLocalValue(now));
    setClosesAtLocal(toDatetimeLocalValue(now + hoursDuration * 3600 * 1000));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBook) {
      setError(
        isEn ? 'Please select a book first.' : 'يرجى اختيار الكتاب أولاً.'
      );
      return;
    }

    const cleanTitle = title.trim().slice(0, 160);
    if (!cleanTitle) {
      setError(
        isEn ? 'Contest title is required.' : 'يرجى كتابة عنوان للمسابقة.'
      );
      return;
    }

    const cleanedQuestions: ExamQuestion[] = [];
    for (let i = 0; i < questions.length; i += 1) {
      const q = questions[i];
      const prompt = q.prompt.trim().slice(0, 500);
      if (!prompt) {
        setError(
          isEn
            ? `Question ${i + 1} text cannot be empty.`
            : `نص السؤال رقم ${i + 1} لا يمكن أن يكون فارغاً.`
        );
        return;
      }
      const opts = q.options
        .map((o) => o.trim().slice(0, 240))
        .filter((o) => o.length > 0);
      if (opts.length < 2) {
        setError(
          isEn
            ? `Question ${i + 1} must have at least 2 filled options.`
            : `السؤال رقم ${i + 1} يجب أن يحتوي على اختيارين على الأقل.`
        );
        return;
      }
      const origCorrectText = (q.options[q.correctIndex] || '').trim();
      let mappedCorrect = opts.findIndex((o) => o === origCorrectText);
      if (mappedCorrect < 0) mappedCorrect = 0;

      cleanedQuestions.push({
        id: q.id || `q_${Date.now()}_${i}`,
        prompt,
        options: opts.slice(0, 6),
        correctIndex: mappedCorrect,
      });
    }

    if (cleanedQuestions.length === 0 || cleanedQuestions.length > 50) {
      setError(
        isEn
          ? 'Add between 1 and 50 questions.'
          : 'أضف من ١ إلى ٥٠ سؤالاً في المسابقة.'
      );
      return;
    }

    const opensAtMs = fromDatetimeLocalValue(opensAtLocal);
    const closesAtMs = fromDatetimeLocalValue(closesAtLocal);
    if (opensAtMs > 0 && closesAtMs > 0 && closesAtMs <= opensAtMs) {
      setError(
        isEn
          ? 'Closing time must be after opening time.'
          : 'وقت إغلاق المسابقة يجب أن يكون بعد وقت الفتح.'
      );
      return;
    }

    const safeDuration = Math.max(
      1,
      Math.min(180, Math.round(durationMinutes || 15))
    );
    const safePoints = Math.max(
      1,
      Math.min(100, Math.round(pointsPerQuestion || 1))
    );

    setError(null);
    setErrorIsQuota(false);

    const runSave = async () => {
      setSaving(true);
      setError(null);
      setErrorIsQuota(false);
      try {
        const timeoutMsg = isEn
          ? 'Saving timed out because the database is busy or daily quota is exceeded.'
          : 'انتهت مهلة الحفظ بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.';

        if (existingExam) {
          await raceWriteWithTimeout(
            updateDoc(doc(db, 'bookExams', selectedBook.id), {
              bookTitle: selectedBook.title.slice(0, 160),
              title: cleanTitle,
              description: description.trim().slice(0, 1000),
              statusMode,
              opensAtMs,
              closesAtMs,
              durationMinutes: safeDuration,
              pointsPerQuestion: safePoints,
              questions: cleanedQuestions,
              updatedBy: adminUid,
              updatedAt: serverTimestamp(),
            }),
            12000,
            timeoutMsg
          );
        } else {
          await raceWriteWithTimeout(
            setDoc(doc(db, 'bookExams', selectedBook.id), {
              bookId: selectedBook.id,
              bookTitle: selectedBook.title.slice(0, 160),
              title: cleanTitle,
              description: description.trim().slice(0, 1000),
              statusMode,
              opensAtMs,
              closesAtMs,
              durationMinutes: safeDuration,
              pointsPerQuestion: safePoints,
              questions: cleanedQuestions,
              updatedBy: adminUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }),
            12000,
            timeoutMsg
          );
        }
        resetFirestoreQuotaFlag();
        lastFailedActionRef.current = null;
        onClose();
      } catch (err) {
        lastFailedActionRef.current = runSave;
        const quotaErr = isQuotaExceededError(err);
        if (quotaErr) {
          markFirestoreQuotaExhausted(err);
        }
        setErrorIsQuota(quotaErr);
        setError(
          formatFirestoreUiError(
            err,
            isEn,
            isEn ? 'Could not save contest.' : 'تعذر حفظ المسابقة.'
          )
        );
      } finally {
        setSaving(false);
      }
    };

    await runSave();
  };

  const handleDeleteExam = async () => {
    if (!selectedBook || !existingExam) return;
    setDeleting(true);
    setError(null);
    setErrorIsQuota(false);
    try {
      await raceWriteWithTimeout(
        deleteDoc(doc(db, 'bookExams', selectedBook.id)),
        12000,
        isEn
          ? 'Deleting timed out. Please try again.'
          : 'انتهت مهلة الحذف. يرجى المحاولة مجدداً.'
      );
      resetFirestoreQuotaFlag();
      lastFailedActionRef.current = null;
      onClose();
    } catch (err) {
      lastFailedActionRef.current = handleDeleteExam;
      const quotaErr = isQuotaExceededError(err);
      if (quotaErr) {
        markFirestoreQuotaExhausted(err);
      }
      setErrorIsQuota(quotaErr);
      setError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Could not delete contest.' : 'تعذر حذف المسابقة.'
        )
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleRetryContestAction = async () => {
    setRetryingAction(true);
    try {
      await retryFirestoreConnection(isEn);
      if (lastFailedActionRef.current) {
        await lastFailedActionRef.current();
      } else {
        setError(null);
        setErrorIsQuota(false);
      }
    } finally {
      setRetryingAction(false);
    }
  };

  return (
    <div
      dir={dir}
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="contest-builder-heading"
    >
      <div className="bg-[#FAF7F2] border border-stone-300 w-full max-w-4xl my-6 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="flex items-center justify-between px-6 py-4 bg-white border-b border-stone-200 shrink-0">
          <div>
            <p className="text-[11px] font-medium text-[#9A6B2F] uppercase tracking-wider">
              {isEn
                ? 'Admin Contest & Exam Designer'
                : 'لوحة المشرف · إعداد المسابقة والأسئلة'}
            </p>
            <h2
              id="contest-builder-heading"
              className="font-editorial text-2xl text-[#1C1917]"
            >
              {existingExam
                ? isEn
                  ? 'Edit Book Contest & Questions'
                  : 'تعديل مسابقة الكتاب والأسئلة'
                : isEn
                  ? 'Create Book Contest & Questions'
                  : 'إنشاء مسابقة جديدة للكتاب'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close' : 'إغلاق'}
            className="p-1.5 text-stone-500 hover:text-[#1C1917] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={handleSave}
          className="flex-1 overflow-y-auto p-6 space-y-6"
        >
          {/* Book & Basic Contest Settings */}
          <div className="bg-white border border-stone-200 p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="contest-book-select"
                  className="block text-xs font-medium text-[#1C1917]"
                >
                  {isEn ? 'Target Book' : 'الكتاب المربوط بالمسابقة'}
                </label>
                <select
                  id="contest-book-select"
                  value={selectedBookId}
                  onChange={(e) => handleBookChange(e.target.value)}
                  className="w-full px-3 py-2.5 bg-[#FAF7F2] border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                >
                  {books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title} ({b.category})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="contest-title-input"
                  className="block text-xs font-medium text-[#1C1917]"
                >
                  {isEn ? 'Contest Title' : 'عنوان المسابقة'}
                </label>
                <input
                  id="contest-title-input"
                  type="text"
                  required
                  maxLength={160}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={
                    isEn ? 'e.g. Final Book Challenge' : 'مثال: تحدي إتمام الكتاب'
                  }
                  className="w-full px-3 py-2.5 bg-[#FAF7F2] border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="contest-desc-input"
                className="block text-xs font-medium text-[#1C1917]"
              >
                {isEn
                  ? 'Instructions shown before entering Full Screen'
                  : 'تعليمات المسابقة (تظهر للمتسابق قبل الدخول)'}
              </label>
              <textarea
                id="contest-desc-input"
                rows={2}
                maxLength={1000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 bg-[#FAF7F2] border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-stone-200">
              <div className="space-y-1.5">
                <label
                  htmlFor="contest-points-input"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1C1917]"
                >
                  <Coins className="w-3.5 h-3.5 text-[#9A6B2F]" />
                  <span>
                    {isEn
                      ? 'Coins / Points per Correct Answer'
                      : 'الكوينز / النقاط لكل إجابة صحيحة'}
                  </span>
                </label>
                <input
                  id="contest-points-input"
                  type="number"
                  min={1}
                  max={100}
                  value={pointsPerQuestion}
                  onChange={(e) =>
                    setPointsPerQuestion(Math.max(1, Number(e.target.value)))
                  }
                  className="w-full px-3 py-2 bg-[#FAF7F2] border border-stone-300 text-sm text-[#1C1917] tabular-nums focus:outline-none focus:border-[#9A6B2F]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="contest-duration-input"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1C1917]"
                >
                  <Clock className="w-3.5 h-3.5 text-[#9A6B2F]" />
                  <span>
                    {isEn
                      ? 'Exam Duration (Minutes)'
                      : 'مدة الامتحان بالدقائق'}
                  </span>
                </label>
                <input
                  id="contest-duration-input"
                  type="number"
                  min={1}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) =>
                    setDurationMinutes(Math.max(1, Number(e.target.value)))
                  }
                  className="w-full px-3 py-2 bg-[#FAF7F2] border border-stone-300 text-sm text-[#1C1917] tabular-nums focus:outline-none focus:border-[#9A6B2F]"
                />
              </div>
            </div>
          </div>

          {/* Open / Close Schedule Control */}
          <div className="bg-white border border-stone-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-editorial text-xl text-[#1C1917]">
                {isEn
                  ? 'Contest Open / Close Schedule Control'
                  : 'التحكم في وقت فتح وإغلاق المسابقة'}
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => applyQuickSchedule(1)}
                  className="px-2.5 py-1 text-[11px] border border-stone-300 hover:border-[#9A6B2F] cursor-pointer whitespace-nowrap"
                >
                  {isEn ? 'Open 1 Hour' : 'فتح لمدة ساعة'}
                </button>
                <button
                  type="button"
                  onClick={() => applyQuickSchedule(24)}
                  className="px-2.5 py-1 text-[11px] border border-stone-300 hover:border-[#9A6B2F] cursor-pointer whitespace-nowrap"
                >
                  {isEn ? 'Open 24 Hours' : 'فتح ٢٤ ساعة'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  {
                    id: 'force_open',
                    ar: 'مفتوحة الآن يدوياً',
                    en: 'Force Open Now',
                  },
                  {
                    id: 'auto',
                    ar: 'تفتح وتُغلق بالموعد المحدد',
                    en: 'Scheduled Open & Close',
                  },
                  {
                    id: 'force_closed',
                    ar: 'مغلقة الآن يدوياً',
                    en: 'Force Closed Now',
                  },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusMode(opt.id)}
                  className={`px-3 py-2.5 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                    statusMode === opt.id
                      ? 'bg-[#1C1917] text-[#FAF7F2] border-[#1C1917]'
                      : 'bg-[#FAF7F2] text-[#1C1917] border-stone-300 hover:border-[#9A6B2F]'
                  }`}
                >
                  {isEn ? opt.en : opt.ar}
                </button>
              ))}
            </div>

            {statusMode === 'auto' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="opens-at-input"
                    className="block text-xs font-medium text-stone-700"
                  >
                    {isEn
                      ? 'Opening Date & Time (empty = open immediately)'
                      : 'تاريخ ووقت فتح المسابقة (اتركه فارغاً للفتح فوراً)'}
                  </label>
                  <input
                    id="opens-at-input"
                    type="datetime-local"
                    value={opensAtLocal}
                    onChange={(e) => setOpensAtLocal(e.target.value)}
                    dir="ltr"
                    className="w-full px-3 py-2 bg-[#FAF7F2] border border-stone-300 text-xs text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="closes-at-input"
                    className="block text-xs font-medium text-stone-700"
                  >
                    {isEn
                      ? 'Closing Date & Time (empty = stays open)'
                      : 'تاريخ ووقت إغلاق المسابقة (اتركه فارغاً بلا نهاية)'}
                  </label>
                  <input
                    id="closes-at-input"
                    type="datetime-local"
                    value={closesAtLocal}
                    onChange={(e) => setClosesAtLocal(e.target.value)}
                    dir="ltr"
                    className="w-full px-3 py-2 bg-[#FAF7F2] border border-stone-300 text-xs text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Questions & Answers Builder */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-editorial text-xl text-[#1C1917]">
                  {isEn
                    ? `Exam Questions (${questions.length})`
                    : `أسئلة المسابقة والإجابات (${questions.length})`}
                </h3>
                <p className="text-xs text-stone-500">
                  {isEn
                    ? 'Select the correct answer for each question. Each correct answer awards the configured coins.'
                    : 'حدد الإجابة الصحيحة لكل سؤال؛ يحصل المتسابق على الكوينز المحددة عن كل إجابة صحيحة.'}
                </p>
              </div>
              <button
                type="button"
                disabled={questions.length >= 50}
                onClick={() =>
                  setQuestions((prev) => [
                    ...prev,
                    makeQuestion(prev.length, isEn),
                  ])
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#9A6B2F] text-white text-xs font-medium hover:bg-[#1C1917] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>{isEn ? 'Add Question' : 'إضافة سؤال'}</span>
              </button>
            </div>

            <div className="space-y-4">
              {questions.map((q, qIdx) => (
                <div
                  key={q.id}
                  className="bg-white border border-stone-200 p-5 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-stone-100 pb-3">
                    <span className="text-xs font-semibold text-[#9A6B2F] tabular-nums">
                      {isEn
                        ? `Question ${String(qIdx + 1).padStart(2, '0')}`
                        : `السؤال ${String(qIdx + 1).padStart(2, '0')}`}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={qIdx === 0}
                        onClick={() => moveQuestion(qIdx, -1)}
                        aria-label={isEn ? 'Move up' : 'تحريك لأعلى'}
                        className="p-1.5 border border-stone-200 disabled:opacity-35 hover:border-[#9A6B2F] cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={qIdx === questions.length - 1}
                        onClick={() => moveQuestion(qIdx, 1)}
                        aria-label={isEn ? 'Move down' : 'تحريك لأسفل'}
                        className="p-1.5 border border-stone-200 disabled:opacity-35 hover:border-[#9A6B2F] cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      {questions.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setQuestions((prev) =>
                              prev.filter((_, i) => i !== qIdx)
                            )
                          }
                          aria-label={isEn ? 'Delete question' : 'حذف السؤال'}
                          className="p-1.5 text-stone-400 hover:text-red-800 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-stone-700">
                      {isEn ? 'Question Text' : 'نص السؤال'}
                    </label>
                    <input
                      type="text"
                      maxLength={500}
                      value={q.prompt}
                      onChange={(e) =>
                        updateQuestion(qIdx, { prompt: e.target.value })
                      }
                      placeholder={
                        isEn
                          ? 'Write the question about the book here...'
                          : 'اكتب سؤالاً حول مضمون الكتاب هنا...'
                      }
                      className="w-full px-3 py-2.5 bg-[#FAF7F2] border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
                    />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-stone-700">
                        {isEn
                          ? 'Options (click circle to mark correct answer)'
                          : 'الاختيارات (اضغط الدائرة لتحديد الإجابة الصحيحة)'}
                      </span>
                      {q.options.length < 6 && (
                        <button
                          type="button"
                          onClick={() => addOption(qIdx)}
                          className="text-[11px] font-medium text-[#9A6B2F] hover:underline cursor-pointer"
                        >
                          {isEn ? '+ Add Option' : '+ إضافة اختيار'}
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {q.options.map((opt, optIdx) => {
                        const isCorrect = q.correctIndex === optIdx;
                        return (
                          <div
                            key={`${q.id}-opt-${optIdx}`}
                            className={`flex items-center gap-2 p-2 border transition-colors ${
                              isCorrect
                                ? 'border-emerald-700 bg-emerald-50/40'
                                : 'border-stone-200 bg-[#FAF7F2]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                updateQuestion(qIdx, { correctIndex: optIdx })
                              }
                              aria-label={
                                isEn
                                  ? `Mark option ${optIdx + 1} as correct`
                                  : `تحديد الاختيار ${optIdx + 1} كإجابة صحيحة`
                              }
                              className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 cursor-pointer ${
                                isCorrect
                                  ? 'bg-emerald-700 border-emerald-700 text-white'
                                  : 'bg-white border-stone-400 text-transparent hover:border-[#9A6B2F]'
                              }`}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>

                            <input
                              type="text"
                              maxLength={240}
                              value={opt}
                              onChange={(e) =>
                                updateOption(qIdx, optIdx, e.target.value)
                              }
                              placeholder={
                                isEn
                                  ? `Option ${optIdx + 1}`
                                  : `الاختيار ${optIdx + 1}`
                              }
                              className="flex-1 min-w-0 bg-transparent text-xs text-[#1C1917] focus:outline-none"
                            />

                            {q.options.length > 2 && (
                              <button
                                type="button"
                                onClick={() => removeOption(qIdx, optIdx)}
                                aria-label={
                                  isEn ? 'Remove option' : 'حذف الاختيار'
                                }
                                className="p-1 text-stone-400 hover:text-red-700 cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3.5 bg-red-50 border border-red-300 text-xs text-red-950 space-y-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">{error}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {lastFailedActionRef.current && (
                    <button
                      type="button"
                      disabled={retryingAction || saving || deleting}
                      onClick={() => void handleRetryContestAction()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${retryingAction ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {retryingAction
                          ? isEn
                            ? 'Retrying...'
                            : 'جاري المحاولة...'
                          : isEn
                            ? 'Retry'
                            : 'إعادة المحاولة'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setErrorIsQuota(false);
                    }}
                    className="px-2 py-1 border border-red-200 bg-white text-[11px] text-red-900 hover:bg-red-100 cursor-pointer whitespace-nowrap"
                  >
                    {isEn ? 'Dismiss' : 'إغلاق'}
                  </button>
                </div>
              </div>
              {errorIsQuota && (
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

          <div className="pt-3 border-t border-stone-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              {existingExam && (
                <>
                  {!confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="px-3.5 py-2 text-xs text-red-800 border border-red-200 bg-white hover:bg-red-50 cursor-pointer"
                    >
                      {isEn ? 'Delete Contest' : 'حذف المسابقة'}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={handleDeleteExam}
                        className="px-3.5 py-2 text-xs font-medium bg-red-800 text-white hover:bg-red-900 cursor-pointer"
                      >
                        {deleting
                          ? isEn
                            ? 'Deleting...'
                            : 'جاري الحذف...'
                          : isEn
                            ? 'Confirm Delete'
                            : 'تأكيد الحذف'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="px-2.5 py-2 text-xs text-stone-600 cursor-pointer"
                      >
                        {isEn ? 'Cancel' : 'إلغاء'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 text-xs font-medium border border-stone-300 bg-white text-[#1C1917] hover:border-stone-500 cursor-pointer"
              >
                {isEn ? 'Cancel' : 'إلغاء'}
              </button>
              <button
                type="submit"
                disabled={saving || !selectedBook}
                className="px-6 py-2.5 text-xs sm:text-sm font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {saving
                  ? isEn
                    ? 'Saving Contest...'
                    : 'جاري الحفظ...'
                  : isEn
                    ? 'Save Contest & Questions'
                    : 'حفظ المسابقة والأسئلة'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
