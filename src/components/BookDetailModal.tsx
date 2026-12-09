import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  MessageSquare,
  Trash2,
  Pencil,
  BookOpen,
  FileUp,
  ImagePlus,
  Sparkles,
  Award,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import {
  extractCoverBlobFromPdfId,
  normalizeImageFileToCoverBlob,
  uploadCoverBlob,
} from '../lib/coverStorage';
import { evaluateExamAvailability } from '../lib/examUtils';
import {
  FIRESTORE_CONSOLE_UPGRADE_URL,
  FIRESTORE_PRICING_URL,
  formatFirestoreUiError,
  isQuotaExceededError,
  retryFirestoreConnection,
} from '../lib/firebase';
import { translateCategory, useLanguage } from '../lib/i18n';
import { formatPdfSize } from '../lib/pdfStorage';
import { BookCoverArt } from './BookCoverArt';
import {
  getStrengthLabel,
  type BookExamRecord,
  type BookProgressRecord,
  type BookRecord,
  type ExamAttemptRecord,
} from '../types';

interface BookDetailModalProps {
  book: BookRecord | null;
  rankIndex: number;
  canModify: boolean;
  isSignedIn: boolean;
  bookProgress?: BookProgressRecord | null;
  bookExam?: BookExamRecord | null;
  examAttempt?: ExamAttemptRecord | null;
  onClose: () => void;
  onEdit: (book: BookRecord) => void;
  onUpdateScore: (bookId: string, newScore: number) => Promise<void>;
  onDelete: (bookId: string) => Promise<void>;
  onAskAdvisor: (book: BookRecord, prefillPassage?: string) => void;
  onOpenReader: (book: BookRecord) => void;
  onAttachPdf: (book: BookRecord, file: File) => Promise<void>;
  onUpdateCover: (book: BookRecord, coverImageId: string) => Promise<void>;
  onToggleCompleted?: (bookId: string, completed: boolean) => Promise<void>;
  onOpenContest?: (book: BookRecord) => void;
  onManageContest?: (book: BookRecord) => void;
}

export const BookDetailModal: React.FC<BookDetailModalProps> = ({
  book,
  rankIndex,
  canModify,
  isSignedIn,
  bookProgress,
  bookExam,
  examAttempt,
  onClose,
  onEdit,
  onUpdateScore,
  onDelete,
  onAskAdvisor,
  onOpenReader,
  onAttachPdf,
  onUpdateCover,
  onToggleCompleted,
  onOpenContest,
  onManageContest,
}) => {
  const { lang } = useLanguage();
  const isEn = lang === 'en';
  const [togglingDone, setTogglingDone] = useState(false);

  const [scoreDraft, setScoreDraft] = useState(80);
  const [savingScore, setSavingScore] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attachingPdf, setAttachingPdf] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [updatingCover, setUpdatingCover] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [detailActionError, setDetailActionError] = useState<string | null>(null);
  const [detailErrorIsQuota, setDetailErrorIsQuota] = useState(false);
  const [retryingDetailAction, setRetryingDetailAction] = useState(false);
  const lastDetailRetryRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (book) {
      setScoreDraft(book.strengthScore);
      setConfirmDelete(false);
      setAttachError(null);
      setCoverError(null);
      setDetailActionError(null);
      setDetailErrorIsQuota(false);
      lastDetailRetryRef.current = null;
    }
  }, [book]);

  if (!book) return null;

  const handleSaveScore = async () => {
    if (!canModify || scoreDraft === book.strengthScore) return;
    setSavingScore(true);
    setDetailActionError(null);
    setDetailErrorIsQuota(false);
    try {
      await onUpdateScore(book.id, scoreDraft);
      lastDetailRetryRef.current = null;
    } catch (err) {
      lastDetailRetryRef.current = handleSaveScore;
      setDetailErrorIsQuota(isQuotaExceededError(err));
      setDetailActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Failed to update score.' : 'تعذر تحديث التقييم.'
        )
      );
    } finally {
      setSavingScore(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!canModify) return;
    setDeleting(true);
    setDetailActionError(null);
    setDetailErrorIsQuota(false);
    try {
      await onDelete(book.id);
      lastDetailRetryRef.current = null;
      onClose();
    } catch (err) {
      lastDetailRetryRef.current = handleConfirmDelete;
      setDetailErrorIsQuota(isQuotaExceededError(err));
      setDetailActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Failed to delete book.' : 'تعذر حذف الكتاب.'
        )
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttachError(null);
    setAttachingPdf(true);
    try {
      await onAttachPdf(book, file);
    } catch (err) {
      setAttachError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Failed to attach PDF file.' : 'تعذر إرفاق ملف PDF.'
        )
      );
    } finally {
      setAttachingPdf(false);
      e.target.value = '';
    }
  };

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !canModify) return;
    setCoverError(null);
    setUpdatingCover(true);
    try {
      const blob = await normalizeImageFileToCoverBlob(file);
      const newCoverId = await uploadCoverBlob(blob);
      await onUpdateCover(book, newCoverId);
    } catch (err) {
      setCoverError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Failed to update cover image.' : 'تعذر تحديث صورة الغلاف.'
        )
      );
    } finally {
      setUpdatingCover(false);
      e.target.value = '';
    }
  };

  const handleExtractCoverFromPdf = async () => {
    if (!book.pdfId || !canModify || updatingCover) return;
    setCoverError(null);
    setUpdatingCover(true);
    try {
      const blob = await extractCoverBlobFromPdfId(book.pdfId);
      const newCoverId = await uploadCoverBlob(blob);
      await onUpdateCover(book, newCoverId);
    } catch (err) {
      setCoverError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn
            ? 'Could not extract cover from PDF page 1.'
            : 'تعذر استخراج الغلاف من الصفحة الأولى للـ PDF.'
        )
      );
    } finally {
      setUpdatingCover(false);
    }
  };

  const handleToggleCompletedAction = async (targetCompleted: boolean) => {
    if (!onToggleCompleted) return;
    setTogglingDone(true);
    setDetailActionError(null);
    setDetailErrorIsQuota(false);
    try {
      await onToggleCompleted(book.id, targetCompleted);
      lastDetailRetryRef.current = null;
    } catch (err) {
      lastDetailRetryRef.current = () =>
        handleToggleCompletedAction(targetCompleted);
      setDetailErrorIsQuota(isQuotaExceededError(err));
      setDetailActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn
            ? 'Could not update reading status.'
            : 'تعذر تحديث حالة إتمام القراءة.'
        )
      );
    } finally {
      setTogglingDone(false);
    }
  };

  const handleRetryDetailAction = async () => {
    setRetryingDetailAction(true);
    try {
      await retryFirestoreConnection(isEn);
      if (lastDetailRetryRef.current) {
        await lastDetailRetryRef.current();
      } else {
        setDetailActionError(null);
        setDetailErrorIsQuota(false);
      }
    } finally {
      setRetryingDetailAction(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-detail-title"
    >
      <div className="bg-[#FAF7F2] border border-stone-300 w-full max-w-3xl my-8 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-stone-200 bg-white">
          <div className="flex items-center gap-2 text-xs text-stone-600 tabular-nums">
            <span className="font-semibold text-[#9A6B2F]">
              {isEn
                ? `Rank #${String(rankIndex + 1).padStart(2, '0')}`
                : `الترتيب #${String(rankIndex + 1).padStart(2, '0')}`}
            </span>
            <span aria-hidden="true">·</span>
            <span>{translateCategory(book.category, lang)}</span>
            <span aria-hidden="true">·</span>
            <span>{getStrengthLabel(book.strengthScore, lang)}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close book details' : 'إغلاق تفاصيل الكتاب'}
            className="p-1.5 text-stone-500 hover:text-[#1C1917] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 sm:p-8 grid grid-cols-1 md:grid-cols-12 gap-8">
          <div className="md:col-span-4 space-y-4">
            <BookCoverArt
              theme={book.coverTheme}
              coverImageId={book.coverImageId}
              title={book.title}
              author={book.author}
            />

            {canModify && (
              <div className="space-y-1.5">
                <label className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 border border-stone-300 bg-white text-xs font-medium text-[#1C1917] hover:border-[#9A6B2F] transition-colors cursor-pointer">
                  <ImagePlus className="w-3.5 h-3.5 text-[#9A6B2F]" />
                  <span>
                    {updatingCover
                      ? isEn
                        ? 'Updating...'
                        : 'جاري التحديث...'
                      : isEn
                        ? 'Upload Custom Cover'
                        : 'رفع صورة غلاف مخصصة'}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={updatingCover}
                    onChange={handleCoverUpload}
                    className="hidden"
                  />
                </label>

                {book.pdfId && (
                  <button
                    type="button"
                    disabled={updatingCover}
                    onClick={handleExtractCoverFromPdf}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 border border-stone-300 bg-[#FAF7F2] text-xs font-medium text-[#1C1917] hover:border-[#9A6B2F] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#9A6B2F]" />
                    <span>
                      {isEn
                        ? 'Use PDF Page 1 as Cover'
                        : 'اعتماد أول صفحة PDF كغلاف'}
                    </span>
                  </button>
                )}

                {coverError && (
                  <div
                    role="alert"
                    className="p-2 bg-red-50 border border-red-200 text-[11px] text-red-900 flex items-start justify-between gap-2"
                  >
                    <span>{coverError}</span>
                    <button
                      type="button"
                      onClick={() => setCoverError(null)}
                      className="text-red-800 hover:underline cursor-pointer shrink-0"
                    >
                      {isEn ? 'Dismiss' : 'إغلاق'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {book.pdfId ? (
              <div className="p-3.5 bg-white border border-stone-200 space-y-2.5">
                <p className="text-xs font-medium text-[#1C1917] truncate">
                  {book.pdfFileName || (isEn ? 'Book PDF File' : 'ملف الكتاب PDF')}
                </p>
                <p className="text-[11px] text-stone-500 tabular-nums">
                  {book.totalPages
                    ? isEn
                      ? `${book.totalPages} pages`
                      : `${book.totalPages} صفحة`
                    : isEn
                      ? 'Full PDF'
                      : 'PDF كامل'}
                  {book.pdfSizeBytes ? ` · ${formatPdfSize(book.pdfSizeBytes)}` : ''}
                  {book.lastReadPage && book.totalPages
                    ? isEn
                      ? ` · At page ${book.lastReadPage}`
                      : ` · وصلت لصفحة ${book.lastReadPage}`
                    : ''}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenReader(book);
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#9A6B2F] text-white text-xs font-medium hover:bg-[#1C1917] transition-colors cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>{isEn ? 'Open Wide Reader' : 'قراءة في شاشة واسعة'}</span>
                </button>
              </div>
            ) : (
              <div className="p-3.5 bg-white border border-stone-200 space-y-2.5 text-center">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenReader(book);
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#9A6B2F] text-white text-xs font-medium hover:bg-[#1C1917] transition-colors cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>
                    {isEn ? 'Read & Listen Aloud' : 'القراءة والاستماع الصوتي'}
                  </span>
                </button>
                {canModify && (
                  <>
                    <p className="text-[11px] text-stone-500 pt-1">
                      {isEn
                        ? 'Optionally attach a full PDF copy:'
                        : 'يمكنك أيضاً إرفاق نسخة PDF كاملة:'}
                    </p>
                    <label className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer w-full">
                      <FileUp className="w-3.5 h-3.5" />
                      <span>
                        {attachingPdf
                          ? isEn
                            ? 'Uploading...'
                            : 'جاري الرفع...'
                          : isEn
                            ? 'Upload PDF File'
                            : 'رفع ملف PDF'}
                      </span>
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        disabled={attachingPdf}
                        onChange={handleFileAttach}
                        className="hidden"
                      />
                    </label>
                    {attachError && (
                      <div
                        role="alert"
                        className="p-2 bg-red-50 border border-red-200 text-[11px] text-red-900 flex items-start justify-between gap-2 text-start"
                      >
                        <span>{attachError}</span>
                        <button
                          type="button"
                          onClick={() => setAttachError(null)}
                          className="text-red-800 hover:underline cursor-pointer shrink-0"
                        >
                          {isEn ? 'Dismiss' : 'إغلاق'}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="md:col-span-8 flex flex-col justify-between space-y-6">
            <div className="space-y-4">
              <div>
                <h2
                  id="book-detail-title"
                  className="font-editorial text-3xl text-[#1C1917] leading-tight text-balance"
                >
                  {book.title}
                </h2>
                <p className="text-sm text-stone-600 mt-1">{book.author}</p>
              </div>

              {book.summary ? (
                <p className="text-sm sm:text-base leading-relaxed text-stone-700">
                  {book.summary}
                </p>
              ) : (
                <p className="text-sm text-stone-500">
                  {isEn
                    ? 'No summary has been added for this book yet.'
                    : 'لم يُضف ملخص بعد لهذا الكتاب.'}
                </p>
              )}

              {book.favoriteQuote && (
                <blockquote className="py-4 border-y border-stone-200 space-y-2">
                  <p className="font-editorial text-lg leading-relaxed text-[#1C1917]">
                    {isEn ? `"${book.favoriteQuote}"` : `«${book.favoriteQuote}»`}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onAskAdvisor(book, book.favoriteQuote);
                      onClose();
                    }}
                    className="text-xs font-medium text-[#9A6B2F] hover:underline underline-offset-4 cursor-pointer"
                  >
                    {isEn
                      ? 'Ask Advisor to explain this quote deeply →'
                      : 'اطلب من المستشار شرح هذا الاقتباس بعمق ←'}
                  </button>
                </blockquote>
              )}

              <div className="p-4 bg-[#F2ECE1] border border-stone-200 space-y-2.5">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium text-[#1C1917]">
                    {isEn ? 'Impact & Strength Score' : 'درجة القوة والأثر الفكري'}
                  </span>
                  <span className="font-semibold text-[#9A6B2F] tabular-nums">
                    {scoreDraft} / 100
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={100}
                  disabled={!canModify}
                  value={scoreDraft}
                  onChange={(e) => setScoreDraft(Number(e.target.value))}
                  aria-label={isEn ? 'Adjust book score' : 'تعديل درجة قوة الكتاب'}
                  className="w-full accent-[#9A6B2F] cursor-pointer disabled:opacity-50"
                />
                {canModify && scoreDraft !== book.strengthScore && (
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      disabled={savingScore}
                      onClick={handleSaveScore}
                      className="px-3.5 py-1.5 text-xs font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                    >
                      {savingScore
                        ? isEn
                          ? 'Updating...'
                          : 'جاري التحديث...'
                        : isEn
                          ? 'Save New Score'
                          : 'اعتماد التقييم الجديد'}
                    </button>
                  </div>
                )}
              </div>

              {/* Reading Completion & Post-Book Contest Callout */}
              {isSignedIn && (
                <div className="p-4 bg-white border border-stone-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#1C1917]">
                      <Award className="w-4 h-4 text-[#9A6B2F]" />
                      <span>
                        {isEn
                          ? 'Book Completion & Contest'
                          : 'إتمام القراءة ومسابقة الكتاب'}
                      </span>
                    </div>
                    {bookExam && (
                      <span className="text-[11px] font-medium text-[#9A6B2F] tabular-nums">
                        {
                          evaluateExamAvailability(bookExam, Date.now(), lang)
                            .label
                        }{' '}
                        ·{' '}
                        {isEn
                          ? `+${bookExam.pointsPerQuestion} coins/Q`
                          : `+${bookExam.pointsPerQuestion} كوين/سؤال`}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    {onToggleCompleted && (
                      <button
                        type="button"
                        disabled={togglingDone}
                        onClick={() =>
                          void handleToggleCompletedAction(!bookProgress?.completed)
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border transition-colors cursor-pointer ${
                          bookProgress?.completed
                            ? 'bg-emerald-900 text-white border-emerald-900'
                            : 'bg-[#FAF7F2] text-[#1C1917] border-stone-300 hover:border-[#9A6B2F]'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          {bookProgress?.completed
                            ? isEn
                              ? 'Book Completed ✓'
                              : 'أتممت قراءة الكتاب ✓'
                            : isEn
                              ? 'Mark Book Completed'
                              : 'تحديد كـ «تمت القراءة»'}
                        </span>
                      </button>
                    )}

                    {bookExam && onOpenContest && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenContest(book);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#9A6B2F] text-white text-xs font-medium hover:bg-[#1C1917] transition-colors cursor-pointer"
                      >
                        <Award className="w-3.5 h-3.5" />
                        <span>
                          {examAttempt?.status === 'submitted'
                            ? isEn
                              ? `Contest Score: ${examAttempt.coinsEarned} Coins`
                              : `نتيجة المسابقة: ${examAttempt.coinsEarned} كوين`
                            : isEn
                              ? 'Enter Book Contest'
                              : 'دخول مسابقة الكتاب'}
                        </span>
                      </button>
                    )}

                    {canModify && onManageContest && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onManageContest(book);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-stone-300 bg-white text-xs font-medium text-[#1C1917] hover:border-[#9A6B2F] cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5 text-[#9A6B2F]" />
                        <span>
                          {bookExam
                            ? isEn
                              ? 'Edit Contest & Questions'
                              : 'تعديل المسابقة والأسئلة'
                            : isEn
                              ? 'Create Contest for Book'
                              : 'إنشاء مسابقة لهذا الكتاب'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {detailActionError && (
              <div
                role="alert"
                className="p-3 bg-red-50 border border-red-300 text-xs text-red-950 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                    <span>{detailActionError}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {lastDetailRetryRef.current && (
                      <button
                        type="button"
                        disabled={retryingDetailAction}
                        onClick={() => void handleRetryDetailAction()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${retryingDetailAction ? 'animate-spin' : ''}`}
                        />
                        <span>
                          {retryingDetailAction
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
                        setDetailActionError(null);
                        setDetailErrorIsQuota(false);
                      }}
                      className="px-2 py-1 border border-red-200 bg-white text-[11px] text-red-900 hover:bg-red-100 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {isEn ? 'Dismiss' : 'إغلاق'}
                    </button>
                  </div>
                </div>
                {detailErrorIsQuota && (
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

            <div className="pt-4 border-t border-stone-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenReader(book);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-[#9A6B2F] text-white hover:bg-[#1C1917] transition-colors cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {book.pdfId
                      ? isEn
                        ? 'Open Reader'
                        : 'افتح للقراءة'
                      : isEn
                        ? 'Read & Listen'
                        : 'قراءة واستماع'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onAskAdvisor(book);
                    onClose();
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] transition-colors cursor-pointer"
                >
                  <MessageSquare className="w-4 h-4" aria-hidden="true" />
                  <span>{isEn ? 'Ask Advisor' : 'اسأل المستشار'}</span>
                </button>
              </div>

              {canModify && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onEdit(book);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm text-stone-700 border border-stone-300 bg-white hover:bg-stone-50 transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isEn ? 'Edit' : 'تعديل'}</span>
                  </button>

                  {!confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm text-red-800 border border-red-200 bg-white hover:bg-red-50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isEn ? 'Delete' : 'حذف'}</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={handleConfirmDelete}
                        className="px-3.5 py-2 text-xs font-medium bg-red-800 text-white hover:bg-red-900 transition-colors cursor-pointer"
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
                        className="px-3 py-2 text-xs text-stone-600 hover:text-[#1C1917] cursor-pointer"
                      >
                        {isEn ? 'Cancel' : 'تراجع'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
