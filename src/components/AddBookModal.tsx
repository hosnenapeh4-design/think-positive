import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  FileUp,
  FileText,
  Trash2,
  ImagePlus,
  Sparkles,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { BOOK_CATEGORIES } from '../data/curatedBooks';
import {
  extractCoverBlobFromPdfId,
  normalizeImageFileToCoverBlob,
  uploadCoverBlob,
} from '../lib/coverStorage';
import {
  FIRESTORE_CONSOLE_UPGRADE_URL,
  FIRESTORE_PRICING_URL,
  formatFirestoreUiError,
  isQuotaExceededError,
  retryFirestoreConnection,
} from '../lib/firebase';
import { translateCategory, useLanguage } from '../lib/i18n';
import { formatPdfSize, uploadBookPdf } from '../lib/pdfStorage';
import { BookCoverArt } from './BookCoverArt';
import {
  getStrengthLabel,
  type BookFormInput,
  type BookRecord,
  type CoverTheme,
} from '../types';

interface AddBookModalProps {
  isOpen: boolean;
  initialBook?: BookRecord | null;
  defaultCategory?: string;
  onClose: () => void;
  onSave: (input: BookFormInput, existingId?: string) => Promise<void>;
}

const COVER_OPTIONS: { id: CoverTheme; ar: string; en: string }[] = [
  { id: 'positivity', ar: 'إصدار العاج والبرونز', en: 'Ivory & Bronze Edition' },
  { id: 'mindset', ar: 'إصدار الزمرد والذهب', en: 'Emerald & Gold Edition' },
  { id: 'resilience', ar: 'إصدار الأوبسيديان والذهب', en: 'Obsidian & Gold Edition' },
  { id: 'classic', ar: 'إصدار طباعي كلاسيكي', en: 'Classic Typographic Edition' },
];

export const AddBookModal: React.FC<AddBookModalProps> = ({
  isOpen,
  initialBook,
  defaultCategory,
  onClose,
  onSave,
}) => {
  const { lang } = useLanguage();
  const isEn = lang === 'en';

  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [category, setCategory] = useState<string>(
    defaultCategory || BOOK_CATEGORIES[0]
  );
  const [strengthScore, setStrengthScore] = useState<number>(88);
  const [summary, setSummary] = useState('');
  const [favoriteQuote, setFavoriteQuote] = useState('');
  const [coverTheme, setCoverTheme] = useState<CoverTheme>('positivity');
  const [coverImageId, setCoverImageId] = useState('');
  const [customCoverChosen, setCustomCoverChosen] = useState(false);

  const [pdfId, setPdfId] = useState('');
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfSizeBytes, setPdfSizeBytes] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [lastReadPage, setLastReadPage] = useState(0);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadingCover, setUploadingCover] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [retryingSave, setRetryingSave] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorIsQuota, setErrorIsQuota] = useState(false);
  const lastRetryActionRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (initialBook) {
        setTitle(initialBook.title);
        setAuthor(initialBook.author);
        setCategory(initialBook.category);
        setStrengthScore(initialBook.strengthScore);
        setSummary(initialBook.summary);
        setFavoriteQuote(initialBook.favoriteQuote);
        setCoverTheme(initialBook.coverTheme);
        setCoverImageId(initialBook.coverImageId || '');
        setCustomCoverChosen(Boolean(initialBook.coverImageId));
        setPdfId(initialBook.pdfId || '');
        setPdfFileName(initialBook.pdfFileName || '');
        setPdfSizeBytes(initialBook.pdfSizeBytes || 0);
        setTotalPages(initialBook.totalPages || 0);
        setLastReadPage(initialBook.lastReadPage || 0);
      } else {
        setTitle('');
        setAuthor('');
        setCategory(defaultCategory || BOOK_CATEGORIES[0]);
        setStrengthScore(88);
        setSummary('');
        setFavoriteQuote('');
        setCoverTheme('positivity');
        setCoverImageId('');
        setCustomCoverChosen(false);
        setPdfId('');
        setPdfFileName('');
        setPdfSizeBytes(0);
        setTotalPages(0);
        setLastReadPage(0);
      }
      setErrorMsg(null);
      setErrorIsQuota(false);
      lastRetryActionRef.current = null;
      setUploadingPdf(false);
      setUploadingCover(false);
      setUploadProgress(0);
    }
  }, [isOpen, initialBook, defaultCategory]);

  if (!isOpen) return null;

  const extractAndUploadPdfCover = async (targetPdfId: string) => {
    setUploadingCover(true);
    try {
      const coverBlob = await extractCoverBlobFromPdfId(targetPdfId);
      const uploadedCoverId = await uploadCoverBlob(coverBlob);
      setCoverImageId(uploadedCoverId);
    } finally {
      setUploadingCover(false);
    }
  };

  const handlePdfSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadingPdf(true);
    setUploadProgress(0);

    try {
      const uploaded = await uploadBookPdf(file, (pct) => setUploadProgress(pct));
      setPdfId(uploaded.pdfId);
      setPdfFileName(uploaded.pdfFileName);
      setPdfSizeBytes(uploaded.pdfSizeBytes);
      setTotalPages(uploaded.totalPages);
      setLastReadPage(1);

      if (!title.trim()) {
        const cleanName = file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
        setTitle(cleanName.slice(0, 160));
      }

      if (!customCoverChosen && !coverImageId) {
        try {
          await extractAndUploadPdfCover(uploaded.pdfId);
        } catch {
          // Non-fatal if page 1 snapshot fails
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
            ? 'Failed to upload PDF file.'
            : 'تعذر رفع ملف PDF.'
      );
    } finally {
      setUploadingPdf(false);
      e.target.value = '';
    }
  };

  const handleCustomCoverSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setUploadingCover(true);

    try {
      const normalized = await normalizeImageFileToCoverBlob(file);
      const uploadedCoverId = await uploadCoverBlob(normalized);
      setCoverImageId(uploadedCoverId);
      setCustomCoverChosen(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
            ? 'Failed to upload cover image.'
            : 'تعذر رفع صورة الغلاف.'
      );
    } finally {
      setUploadingCover(false);
      e.target.value = '';
    }
  };

  const handleExtractFromPdfClick = async () => {
    if (!pdfId || uploadingCover) return;
    setErrorMsg(null);
    try {
      await extractAndUploadPdfCover(pdfId);
      setCustomCoverChosen(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
            ? 'Could not extract cover from PDF page 1.'
            : 'تعذر استخراج الغلاف من الصفحة الأولى للـ PDF.'
      );
    }
  };

  const executeSavePayload = async (
    payload: BookFormInput,
    existingId?: string
  ) => {
    setErrorMsg(null);
    setErrorIsQuota(false);
    setSubmitting(true);
    try {
      await onSave(payload, existingId);
      lastRetryActionRef.current = null;
      onClose();
    } catch (err) {
      lastRetryActionRef.current = () => executeSavePayload(payload, existingId);
      setErrorIsQuota(isQuotaExceededError(err));
      setErrorMsg(
        formatFirestoreUiError(
          err,
          isEn,
          isEn
            ? 'Could not save the book. Please try again.'
            : 'تعذر حفظ الكتاب. يرجى المحاولة مجدداً.'
        )
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetrySave = async () => {
    setRetryingSave(true);
    try {
      await retryFirestoreConnection(isEn);
      if (lastRetryActionRef.current) {
        await lastRetryActionRef.current();
      } else {
        setErrorMsg(null);
        setErrorIsQuota(false);
      }
    } finally {
      setRetryingSave(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setErrorIsQuota(false);

    const trimmedTitle = title.trim();
    const trimmedAuthor = author.trim();
    const trimmedCategory = category.trim();
    const trimmedSummary = summary.trim();
    const trimmedQuote = favoriteQuote.trim();
    const clampedScore = Math.max(1, Math.min(100, Math.round(Number(strengthScore) || 1)));

    if (!trimmedTitle || trimmedTitle.length > 160) {
      setErrorMsg(
        isEn
          ? 'Please enter a book title (max 160 characters).'
          : 'يرجى إدخال اسم الكتاب (بحد أقصى ١٦٠ حرفاً).'
      );
      return;
    }
    if (!trimmedAuthor || trimmedAuthor.length > 120) {
      setErrorMsg(
        isEn
          ? 'Please enter the author name (max 120 characters).'
          : 'يرجى إدخال اسم المؤلف (بحد أقصى ١٢٠ حرفاً).'
      );
      return;
    }
    if (!trimmedCategory || trimmedCategory.length > 60) {
      setErrorMsg(
        isEn
          ? 'Please select a category (max 60 characters).'
          : 'يرجى تحديد مجال الكتاب (بحد أقصى ٦٠ حرفاً).'
      );
      return;
    }
    if (trimmedSummary.length > 2000) {
      setErrorMsg(
        isEn
          ? 'Summary cannot exceed 2000 characters.'
          : 'الملخص يجب ألا يتجاوز ٢٠٠٠ حرف.'
      );
      return;
    }
    if (trimmedQuote.length > 1000) {
      setErrorMsg(
        isEn
          ? 'Quote cannot exceed 1000 characters.'
          : 'الاقتباس يجب ألا يتجاوز ١٠٠٠ حرف.'
      );
      return;
    }

    await executeSavePayload(
      {
        title: trimmedTitle,
        author: trimmedAuthor,
        category: trimmedCategory,
        strengthScore: clampedScore,
        summary: trimmedSummary,
        favoriteQuote: trimmedQuote,
        coverTheme,
        coverImageId,
        pdfId,
        pdfFileName,
        pdfSizeBytes,
        lastReadPage,
        totalPages,
      },
      initialBook?.id
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-book-modal-title"
    >
      <div className="bg-[#FAF7F2] border border-stone-300 w-full max-w-2xl p-6 sm:p-8 my-8 shadow-2xl">
        <div className="flex items-start justify-between gap-4 pb-5 border-b border-stone-200">
          <div>
            <p className="text-xs tracking-wider text-[#9A6B2F] font-medium mb-1 uppercase">
              {isEn ? 'Curated Library' : 'مكتبتك الخاصة'}
            </p>
            <h2
              id="add-book-modal-title"
              className="font-editorial text-3xl text-[#1C1917]"
            >
              {initialBook
                ? isEn
                  ? 'Edit Book Details & Ranking'
                  : 'تعديل بيانات الكتاب وتصنيفه'
                : isEn
                  ? 'Add New Book (with PDF)'
                  : 'إضافة كتاب جديد (مع ملف PDF)'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close modal' : 'إغلاق النافذة'}
            className="p-2 text-stone-500 hover:text-[#1C1917] hover:bg-stone-200/60 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="p-3.5 bg-red-50 border border-red-300 text-red-950 text-xs sm:text-sm space-y-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">{errorMsg}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {lastRetryActionRef.current && (
                    <button
                      type="button"
                      disabled={retryingSave || submitting}
                      onClick={() => void handleRetrySave()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${retryingSave ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {retryingSave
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
                      setErrorMsg(null);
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

          {/* Full Book PDF Upload */}
          <div className="p-4 bg-white border border-dashed border-stone-300 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[#1C1917]">
                  {isEn ? 'Full Book Copy (PDF)' : 'نسخة الكتاب الكاملة (PDF)'}
                </p>
                <p className="text-xs text-stone-500 mt-0.5">
                  {isEn
                    ? 'Page 1 will automatically become the cover image, or you can upload your own custom cover below.'
                    : 'عند رفع الـ PDF سيتم التقاط غلافه من الصفحة الأولى تلقائياً، أو يمكنك اختيار صورة غلاف خاصة بك أدناه'}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 py-2 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums">
                <FileUp className="w-4 h-4" aria-hidden="true" />
                <span>
                  {uploadingPdf
                    ? isEn
                      ? `Uploading ${uploadProgress}%`
                      : `جاري الرفع ${uploadProgress}%`
                    : pdfId
                      ? isEn
                        ? 'Replace File'
                        : 'استبدال الملف'
                      : isEn
                        ? 'Choose PDF File'
                        : 'اختيار ملف PDF'}
                </span>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={uploadingPdf}
                  onChange={handlePdfSelect}
                  className="hidden"
                />
              </label>
            </div>

            {pdfId && (
              <div className="pt-2 border-t border-stone-200 flex items-center justify-between gap-3 text-xs text-stone-700">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-4 h-4 text-[#9A6B2F] shrink-0" aria-hidden="true" />
                  <span className="truncate font-medium">{pdfFileName}</span>
                  {totalPages > 0 && (
                    <span className="text-stone-500 tabular-nums shrink-0">
                      · {isEn ? `${totalPages} pages` : `${totalPages} صفحة`}
                    </span>
                  )}
                  {pdfSizeBytes > 0 && (
                    <span className="text-stone-500 tabular-nums shrink-0">
                      · {formatPdfSize(pdfSizeBytes)}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setPdfId('');
                    setPdfFileName('');
                    setPdfSizeBytes(0);
                    setTotalPages(0);
                    setLastReadPage(0);
                  }}
                  aria-label={isEn ? 'Remove PDF file' : 'إزالة ملف PDF'}
                  className="p-1 text-stone-400 hover:text-red-800 cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Book Cover Picker */}
          <div className="p-4 bg-white border border-stone-200 flex flex-col sm:flex-row items-start gap-4">
            <div className="w-24 sm:w-28 shrink-0 border border-stone-200 overflow-hidden bg-[#EFE9DD]">
              <BookCoverArt
                theme={coverTheme}
                coverImageId={coverImageId}
                title={title || (isEn ? 'Book Title' : 'عنوان الكتاب')}
                author={author || (isEn ? 'Author Name' : 'اسم المؤلف')}
              />
            </div>

            <div className="flex-1 space-y-3 w-full">
              <div>
                <p className="text-sm font-medium text-[#1C1917]">
                  {isEn
                    ? 'Book Cover Displayed in Library'
                    : 'صورة غلاف الكتاب الظاهرة في المكتبة'}
                </p>
                <p className="text-xs text-stone-500 mt-0.5 leading-relaxed">
                  {coverImageId
                    ? isEn
                      ? 'The real cover image is currently displayed on the library card.'
                      : 'يظهر الغلاف الحقيقي للكتاب حالياً في بطاقة المكتبة.'
                    : isEn
                      ? 'Upload a cover image from your device or extract it directly from page 1 of the PDF.'
                      : 'يمكنك رفع صورة غلاف من جهازك، أو استخراجها مباشرة من أول صفحة في ملف الـ PDF.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1C1917] text-[#FAF7F2] text-xs font-medium hover:bg-[#9A6B2F] transition-colors cursor-pointer">
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {uploadingCover
                      ? isEn
                        ? 'Processing...'
                        : 'جاري التجهيز...'
                      : isEn
                        ? 'Upload Custom Cover'
                        : 'إضافة صورة غلاف من جهازك'}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={uploadingCover}
                    onChange={handleCustomCoverSelect}
                    className="hidden"
                  />
                </label>

                {pdfId && (
                  <button
                    type="button"
                    disabled={uploadingCover || uploadingPdf}
                    onClick={handleExtractFromPdfClick}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-stone-300 bg-[#FAF7F2] text-[#1C1917] text-xs font-medium hover:border-[#9A6B2F] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#9A6B2F]" aria-hidden="true" />
                    <span>
                      {isEn
                        ? 'Use PDF Page 1 as Cover'
                        : 'استخدام أول صفحة من الـ PDF كغلاف'}
                    </span>
                  </button>
                )}

                {coverImageId && (
                  <button
                    type="button"
                    onClick={() => {
                      setCoverImageId('');
                      setCustomCoverChosen(false);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs text-stone-600 hover:text-red-800 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isEn ? 'Remove Cover' : 'إزالة الصورة'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label
                htmlFor="book-title-input"
                className="block text-sm font-medium text-[#1C1917] mb-1.5"
              >
                {isEn ? 'Book Title' : 'عنوان الكتاب'}
              </label>
              <input
                id="book-title-input"
                type="text"
                required
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isEn ? 'e.g. The Power of Now' : 'مثال: قوة الآن'}
                className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
              />
            </div>

            <div>
              <label
                htmlFor="book-author-input"
                className="block text-sm font-medium text-[#1C1917] mb-1.5"
              >
                {isEn ? 'Author Name' : 'اسم المؤلف'}
              </label>
              <input
                id="book-author-input"
                type="text"
                required
                maxLength={120}
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder={isEn ? 'e.g. Eckhart Tolle' : 'مثال: إيكهارت تول'}
                className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label
                htmlFor="book-category-input"
                className="block text-sm font-medium text-[#1C1917] mb-1.5"
              >
                {isEn ? 'Category' : 'المجال الفكري'}
              </label>
              <select
                id="book-category-input"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
              >
                {BOOK_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {translateCategory(cat, lang)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="book-cover-input"
                className="block text-sm font-medium text-[#1C1917] mb-1.5"
              >
                {isEn
                  ? 'Fallback Cover Style (when no image)'
                  : 'طراز الغلاف البديل (عند عدم وجود صورة)'}
              </label>
              <select
                id="book-cover-input"
                value={coverTheme}
                onChange={(e) => setCoverTheme(e.target.value as CoverTheme)}
                className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
              >
                {COVER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {isEn ? opt.en : opt.ar}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="p-4 bg-[#F2ECE1] border border-stone-200 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <label
                htmlFor="book-strength-range"
                className="text-sm font-medium text-[#1C1917]"
              >
                {isEn
                  ? 'Impact Score (for strongest-to-lightest ranking)'
                  : 'تصنيف قوة التأثير (لترتيب الكتب من الأقوى للأضعف)'}
              </label>
              <div className="flex items-center gap-2 text-sm tabular-nums">
                <span className="font-semibold text-[#9A6B2F]">
                  {strengthScore} / 100
                </span>
                <span className="text-stone-400">·</span>
                <span className="text-xs text-stone-700">
                  {getStrengthLabel(strengthScore, lang)}
                </span>
              </div>
            </div>
            <input
              id="book-strength-range"
              type="range"
              min={1}
              max={100}
              value={strengthScore}
              onChange={(e) => setStrengthScore(Number(e.target.value))}
              className="w-full accent-[#9A6B2F] cursor-pointer"
            />
            <div className="flex justify-between text-[11px] text-stone-500 tabular-nums">
              <span>{isEn ? '1 (Introductory / Lightest)' : '1 (تمهيدي / أضعف)'}</span>
              <span>{isEn ? '50 (Balanced)' : '50 (متوازن)'}</span>
              <span>{isEn ? '100 (Strongest Impact)' : '100 (أقوى أثر فكري)'}</span>
            </div>
          </div>

          <div>
            <label
              htmlFor="book-summary-input"
              className="block text-sm font-medium text-[#1C1917] mb-1.5"
            >
              {isEn
                ? 'Core Idea or Summary (Optional)'
                : 'الفكرة المحورية أو ملخصك الشخصي (اختياري)'}
            </label>
            <textarea
              id="book-summary-input"
              rows={2}
              maxLength={2000}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder={
                isEn
                  ? 'Write a brief summary or why you ranked this book...'
                  : 'اكتب خلاصة ما تعلمته من الكتاب أو سبب تقييمك لقوته...'
              }
              className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F] leading-relaxed"
            />
          </div>

          <div>
            <label
              htmlFor="book-quote-input"
              className="block text-sm font-medium text-[#1C1917] mb-1.5"
            >
              {isEn
                ? 'Favorite Quote or Key Passage (Optional)'
                : 'اقتباس أو نص ملهم من الكتاب (اختياري)'}
            </label>
            <textarea
              id="book-quote-input"
              rows={2}
              maxLength={1000}
              value={favoriteQuote}
              onChange={(e) => setFavoriteQuote(e.target.value)}
              placeholder={
                isEn
                  ? 'You can ask the Intellectual Advisor to unpack any passage later...'
                  : 'يمكنك لاحقاً إرسال أي نص غامض للمستشار الفكري لشرحه...'
              }
              className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F] leading-relaxed"
            />
          </div>

          <div className="pt-4 border-t border-stone-200 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 text-sm font-medium text-stone-700 hover:text-[#1C1917] border border-stone-300 bg-white hover:bg-stone-50 transition-colors cursor-pointer"
            >
              {isEn ? 'Cancel' : 'إلغاء'}
            </button>
            <button
              type="submit"
              disabled={submitting || uploadingPdf || uploadingCover}
              className="px-6 py-2.5 text-sm font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting
                ? isEn
                  ? 'Saving...'
                  : 'جاري الحفظ...'
                : initialBook
                  ? isEn
                    ? 'Save Changes'
                    : 'حفظ التعديلات'
                  : isEn
                    ? 'Add to Library'
                    : 'إضافة إلى المكتبة'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
