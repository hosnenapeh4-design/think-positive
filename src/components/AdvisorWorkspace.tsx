import React, { useState, useRef, useEffect } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  X,
} from 'lucide-react';
import { requestAdvisorStream } from '../lib/advisorClient';
import type {
  AdvisorIntent,
  BookRecord,
  ChatMessage,
} from '../types';
import { FormattedAdvisorText } from './FormattedAdvisorText';
import { useLanguage } from '../lib/i18n';

interface AdvisorWorkspaceProps {
  books: BookRecord[];
  selectedBookId: string;
  onSelectBookId: (id: string) => void;
  prefillPrompt: string;
  onClearPrefill: () => void;
  canSaveInsights: boolean;
  onSaveInsight: (bookTitle: string, passage: string, explanation: string) => Promise<void>;
}

const INTENT_TABS_BY_LANG: Record<
  'ar' | 'en',
  { id: AdvisorIntent; label: string; placeholder: string }[]
> = {
  ar: [
    {
      id: 'explain',
      label: 'شرح نص غامض',
      placeholder:
        'انسخ أو اكتب الفقرة أو الفكرة التي لم تفهمها من الكتاب وسأفكك لك معناها وأبعادها العملية...',
    },
    {
      id: 'recommend',
      label: 'ترشيح كتب أعمق',
      placeholder:
        'أخبرني عن الكتاب الذي أنهيته أو الموضوع الذي تريد التعمق فيه وسأرشح لك كتباً أعمق...',
    },
    {
      id: 'apply',
      label: 'تطبيق عملي',
      placeholder:
        'اكتب الفكرة الإيجابية التي تريد تحويلها إلى تمرين يومي ملموس...',
    },
  ],
  en: [
    {
      id: 'explain',
      label: 'Explain a Passage',
      placeholder:
        'Paste or write any paragraph or idea from the book that feels unclear, and I will break down its meaning and practical lessons...',
    },
    {
      id: 'recommend',
      label: 'Recommend Deeper Books',
      placeholder:
        'Tell me which book you finished or topic you want to explore, and I will recommend deeper reads...',
    },
    {
      id: 'apply',
      label: 'Practical Application',
      placeholder:
        'Write a positive mindset idea you want to turn into a concrete daily practice...',
    },
  ],
};

const STARTER_PROMPTS_BY_LANG: Record<
  'ar' | 'en',
  { intent: AdvisorIntent; label: string; text: string }[]
> = {
  ar: [
    {
      intent: 'explain',
      label: 'شرح مفهوم الحرية الداخلية',
      text: 'لم أفهم تماماً كيف يمكن للإنسان أن يختار موقفه الداخلي حتى في أصعب الظروف كما يقول فيكتور فرانكل؛ هل يمكنك شرح المعنى وتطبيقه؟',
    },
    {
      intent: 'recommend',
      label: 'ترشيح كتب أعمق بعد قوة التفكير الإيجابي',
      text: 'قرأت كتاب قوة التفكير الإيجابي وأبحث عن ٣ كتب أعمق منه علمياً وفلسفياً في بناء العقلية الإيجابية.',
    },
    {
      intent: 'apply',
      label: 'تحويل فكرة عقلية النمو لعادة',
      text: 'كيف أطبق فكرة عقلية النمو لكارول دويك عندما أواجه إخفاقاً أو إحباطاً يومياً؟',
    },
  ],
  en: [
    {
      intent: 'explain',
      label: 'Explain inner freedom (Viktor Frankl)',
      text: 'I want to understand clearly how a person can choose their inner attitude even in the hardest circumstances, as Viktor Frankl explains, and how to practice it.',
    },
    {
      intent: 'recommend',
      label: 'Deeper books after The Power of Positive Thinking',
      text: 'I read The Power of Positive Thinking and I am looking for 3 scientifically and philosophically deeper books to build a resilient positive mindset.',
    },
    {
      intent: 'apply',
      label: 'Turn Growth Mindset into a daily habit',
      text: 'How can I apply Carol Dweck’s growth mindset idea when I face a daily setback or frustration?',
    },
  ],
};

export const AdvisorWorkspace: React.FC<AdvisorWorkspaceProps> = ({
  books,
  selectedBookId,
  onSelectBookId,
  prefillPrompt,
  onClearPrefill,
  canSaveInsights,
  onSaveInsight,
}) => {
  const { lang } = useLanguage();
  const isEn = lang === 'en';
  const [intent, setIntent] = useState<AdvisorIntent>('explain');
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryingOp, setRetryingOp] = useState(false);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastFailedOpRef = useRef<(() => Promise<void>) | null>(null);

  const intentTabs = INTENT_TABS_BY_LANG[lang];
  const starterPrompts = STARTER_PROMPTS_BY_LANG[lang];
  const selectedBook = books.find((b) => b.id === selectedBookId) || null;
  const activeTab = intentTabs.find((t) => t.id === intent) || intentTabs[0];

  useEffect(() => {
    if (prefillPrompt) {
      setIntent('explain');
      setInput(prefillPrompt);
      onClearPrefill();
    }
  }, [prefillPrompt, onClearPrefill]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streaming]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const stopStreaming = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setMessages((prev) =>
      prev.filter((m) => m.role !== 'assistant' || m.content.trim().length > 0)
    );
  };

  const sendMessage = async (
    overrideText?: string,
    overrideIntent?: AdvisorIntent,
    overrideBaseHistory?: ChatMessage[]
  ) => {
    const textToSend = (overrideText ?? input).trim();
    const activeIntent = overrideIntent ?? intent;
    if (!textToSend || streaming) return;

    setErrorMsg(null);
    lastFailedOpRef.current = null;
    const baseHistory = overrideBaseHistory ?? messages;
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: textToSend,
      bookTitle: selectedBook?.title,
      intent: activeIntent,
    };

    const nextHistory = [...baseHistory, userMsg];
    const assistantId = `assistant-${Date.now()}`;
    setMessages([
      ...nextHistory,
      {
        id: assistantId,
        role: 'assistant',
        content: '',
        bookTitle: selectedBook?.title,
      },
    ]);
    if (!overrideText) setInput('');

    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);

    try {
      await requestAdvisorStream(
        {
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          selectedBook: selectedBook
            ? {
                title: selectedBook.title,
                author: selectedBook.author,
                category: selectedBook.category,
                strengthScore: selectedBook.strengthScore,
                summary: selectedBook.summary,
              }
            : null,
          libraryBooks: books.map((b) => ({
            title: b.title,
            author: b.author,
            category: b.category,
            strengthScore: b.strengthScore,
          })),
          intent: activeIntent,
          language: lang,
        },
        (fullText) => {
          setMessages((prev) =>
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
      const msg =
        err instanceof Error
          ? err.message
          : isEn
            ? 'An error occurred while connecting to the Advisor.'
            : 'حدث خطأ أثناء الاتصال بالمستشار.';
      lastFailedOpRef.current = () =>
        sendMessage(textToSend, activeIntent, baseHistory);
      setErrorMsg(msg);
      setMessages((prev) =>
        prev.filter((m) => m.id !== assistantId || m.content.trim().length > 0)
      );
    } finally {
      abortRef.current = null;
      setStreaming(false);
    }
  };

  const handleBookmark = async (assistantMsg: ChatMessage, index: number) => {
    if (!canSaveInsights || savedIds[assistantMsg.id]) return;
    setErrorMsg(null);
    lastFailedOpRef.current = null;
    const prevUserMsg = [...messages]
      .slice(0, index)
      .reverse()
      .find((m) => m.role === 'user');

    try {
      await onSaveInsight(
        assistantMsg.bookTitle ||
          selectedBook?.title ||
          (isEn ? 'General Intellectual Consultation' : 'استشارة فكرية عامة'),
        prevUserMsg?.content || (isEn ? 'Reading question' : 'سؤال فكري'),
        assistantMsg.content
      );
      setSavedIds((prev) => ({ ...prev, [assistantMsg.id]: true }));
    } catch (err) {
      lastFailedOpRef.current = () => handleBookmark(assistantMsg, index);
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isEn
            ? 'Could not save this explanation to your notes.'
            : 'تعذر حفظ هذا الشرح في ملاحظاتك.'
      );
    }
  };

  const handleRetryError = async () => {
    if (!lastFailedOpRef.current) return;
    setRetryingOp(true);
    try {
      await lastFailedOpRef.current();
    } finally {
      setRetryingOp(false);
    }
  };

  return (
    <section
      id="advisor"
      className="py-16 lg:py-20 border-t border-stone-200/90"
      aria-labelledby="advisor-heading"
    >
      <div className="max-w-7xl mx-auto px-6 lg:px-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {/* Context & Instructions */}
          <div className="lg:col-span-4 space-y-6">
            <div className="space-y-3">
              <p className="text-xs tracking-wider text-[#9A6B2F] font-medium">
                {isEn ? 'Trained Intellectual Advisor' : 'المستشار الفكري المدرب'}
              </p>
              <h2
                id="advisor-heading"
                className="font-editorial text-3xl sm:text-4xl text-[#1C1917] leading-tight text-balance"
              >
                {isEn
                  ? 'Your companion for unpacking deep passages and finding your next read'
                  : 'رفيقك لفهم النصوص العميقة واكتشاف القراءة التالية'}
              </h2>
              <p className="text-sm leading-relaxed text-stone-600">
                {isEn
                  ? 'Send any paragraph or concept that paused you, and the Advisor will unpack its core meaning and psychological depth—or ask for deeper book recommendations tailored to your library.'
                  : 'أرسل أي فقرة أو مصطلح استوقفك في كتابك ليفكّك المستشار معناه الجوهري وخلفيته النفسية، أو اطلب ترشيح كتب أعمق متصلة بمستواك ومكتبتك الحالية.'}
              </p>
            </div>

            {/* Book Context Selector */}
            <div className="space-y-2 pt-2 border-t border-stone-200">
              <label
                htmlFor="advisor-book-select"
                className="block text-xs font-medium text-stone-700"
              >
                {isEn ? 'Current book context' : 'سياق الكتاب الحالي'}
              </label>
              <select
                id="advisor-book-select"
                value={selectedBookId}
                onChange={(e) => onSelectBookId(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
              >
                <option value="">
                  {isEn
                    ? 'General Consultation (Full Library)'
                    : 'استشارة عامة (كل المكتبة)'}
                </option>
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.title} — {b.author} ({b.strengthScore}/100)
                  </option>
                ))}
              </select>
            </div>

            {/* Quick Prompt Starters */}
            <div className="space-y-2.5 pt-2 border-t border-stone-200">
              <p className="text-xs font-medium text-stone-700">
                {isEn ? 'Quick starter prompts' : 'نماذج سريعة للبدء'}
              </p>
              <div className="space-y-2">
                {starterPrompts.map((starter) => (
                  <button
                    key={starter.label}
                    type="button"
                    disabled={streaming}
                    onClick={() => {
                      setIntent(starter.intent);
                      sendMessage(starter.text, starter.intent);
                    }}
                    className="w-full text-start p-3 bg-white border border-stone-200 hover:border-[#9A6B2F] text-xs text-stone-700 hover:text-[#1C1917] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {starter.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Interactive Chat Canvas */}
          <div className="lg:col-span-8 bg-white border border-stone-200 flex flex-col min-h-[460px] max-h-[75dvh] sm:min-h-[540px] sm:max-h-[680px]">
            {/* Mode Tabs + Reset */}
            <div className="px-4 sm:px-5 py-3 border-b border-stone-200 bg-[#F7F3EC] flex flex-wrap items-center justify-between gap-2.5">
              <div
                role="tablist"
                aria-label={isEn ? 'Consultation mode' : 'نوع الاستشارة'}
                className="flex items-center gap-1 p-1 bg-[#EAE3D7] overflow-x-auto max-w-full"
              >
                {intentTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={intent === tab.id}
                    onClick={() => setIntent(tab.id)}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      intent === tab.id
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-stone-600 hover:text-[#1C1917]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setMessages([]);
                    setErrorMsg(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs text-stone-600 hover:text-[#1C1917] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isEn ? 'New Session' : 'جلسة جديدة'}</span>
                </button>
              )}
            </div>

            {/* Conversation Messages */}
            <div
              ref={scrollRef}
              className="flex-1 overflow-y-auto p-6 space-y-6"
            >
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto py-12 space-y-3">
                  <p className="font-editorial text-2xl text-[#1C1917]">
                    {isEn
                      ? 'Which passage or idea would you like to unpack?'
                      : 'ما النص أو الفكرة التي تود تفكيكها الآن؟'}
                  </p>
                  <p className="text-sm text-stone-500 leading-relaxed">
                    {selectedBook
                      ? isEn
                        ? `The Advisor is ready to discuss "${selectedBook.title}", clarify any dense passage, or recommend deeper reads in the same direction.`
                        : `المستشار مستعد الآن للحديث حول كتاب «${selectedBook.title}» وشرح أي مقطع غير واضح منه أو ترشيح كتب أعمق في نفس الاتجاه.`
                      : isEn
                        ? 'Choose a book from the list or write any line from your current reading.'
                        : 'اختر كتاباً من القائمة أو اكتب أي عبارة لم تفهمها من قراءتك الحالية.'}
                  </p>
                </div>
              ) : (
                messages.map((msg, idx) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${
                      msg.role === 'user' ? 'items-start' : 'items-end'
                    }`}
                  >
                    <div
                      className={`max-w-[90%] sm:max-w-[85%] p-4 sm:p-5 text-sm leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-[#F2ECE1] text-[#1C1917] border border-stone-200'
                          : 'bg-[#FAF7F2] text-[#1C1917] border border-stone-200/90'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-4 mb-2 text-[11px] text-stone-500">
                        <span className="font-medium text-[#9A6B2F]">
                          {msg.role === 'user'
                            ? isEn
                              ? 'Reader'
                              : 'القارئ'
                            : isEn
                              ? 'Intellectual Advisor'
                              : 'المستشار الفكري'}
                        </span>
                        {msg.bookTitle && <span>{msg.bookTitle}</span>}
                      </div>
                      {msg.role === 'assistant' ? (
                        msg.content ? (
                          <FormattedAdvisorText text={msg.content} />
                        ) : (
                          <p className="text-sm text-stone-500">
                            {isEn
                              ? 'Reading the passage and preparing an explanation...'
                              : 'يقرأ النص ويجهز الشرح...'}
                          </p>
                        )
                      ) : (
                        <div className="whitespace-pre-wrap leading-7">
                          {msg.content}
                        </div>
                      )}

                      {msg.role === 'assistant' &&
                        msg.content.trim().length > 0 &&
                        !streaming && (
                          <div className="mt-4 pt-3 border-t border-stone-200/80 flex items-center justify-between gap-3">
                            <span className="text-[11px] text-stone-400">
                              Think Positive Advisor
                            </span>
                            {canSaveInsights ? (
                              <button
                                type="button"
                                disabled={Boolean(savedIds[msg.id])}
                                onClick={() => handleBookmark(msg, idx)}
                                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9A6B2F] hover:text-[#1C1917] disabled:text-emerald-800 transition-colors cursor-pointer"
                              >
                                {savedIds[msg.id] ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>
                                      {isEn ? 'Saved to My Notes' : 'تم الحفظ في ملاحظاتي'}
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                                    <span>
                                      {isEn ? 'Save to My Notes' : 'حفظ الشرح في ملاحظاتي'}
                                    </span>
                                  </>
                                )}
                              </button>
                            ) : (
                              <span className="text-[11px] text-stone-500">
                                {isEn
                                  ? 'Sign in to save explanations'
                                  : 'سجّل الدخول لحفظ الشروحات'}
                              </span>
                            )}
                          </div>
                        )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mx-5 mb-3 p-3 bg-red-50 border border-red-300 text-xs text-red-950 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {lastFailedOpRef.current && (
                    <button
                      type="button"
                      disabled={retryingOp || streaming}
                      onClick={() => void handleRetryError()}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-900 text-white text-[11px] font-medium hover:bg-[#1C1917] disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${retryingOp ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {retryingOp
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
                    onClick={() => setErrorMsg(null)}
                    aria-label={isEn ? 'Dismiss' : 'إغلاق'}
                    className="p-1 border border-red-200 bg-white text-red-900 hover:bg-red-100 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Input Form */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (streaming) {
                  stopStreaming();
                } else {
                  sendMessage();
                }
              }}
              className="p-3 sm:p-4 border-t border-stone-200 bg-[#FAF7F2]"
            >
              <div className="flex items-end gap-2 sm:gap-3">
                <textarea
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      sendMessage();
                    }
                  }}
                  placeholder={activeTab.placeholder}
                  className="flex-1 min-w-0 px-3 sm:px-3.5 py-2.5 bg-white border border-stone-300 text-sm text-[#1C1917] focus:outline-none focus:border-[#9A6B2F] resize-none leading-relaxed"
                />
                {streaming ? (
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 sm:gap-2 px-4 sm:px-5 py-3 bg-red-800 text-white text-sm font-medium hover:bg-red-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
                  >
                    <Square className="w-4 h-4" aria-hidden="true" />
                    <span>{isEn ? 'Stop' : 'إيقاف'}</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!input.trim()}
                    className="inline-flex items-center gap-1.5 sm:gap-2 px-4 sm:px-5 py-3 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#9A6B2F] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer touch-manipulation"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>{isEn ? 'Send' : 'إرسال'}</span>
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      </div>
    </section>
  );
};
