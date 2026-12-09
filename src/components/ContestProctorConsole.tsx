import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Coins,
  Eye,
  Lock,
  Maximize2,
  Monitor,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  Smartphone,
  Unlock,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  increment,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  db,
  FIRESTORE_CONSOLE_UPGRADE_URL,
  FIRESTORE_PRICING_URL,
  formatFirestoreUiError,
  getQuotaErrorMessage,
  isQuotaExceededError,
  logFirestoreError,
  markFirestoreQuotaExhausted,
  OperationType,
  raceWriteWithTimeout,
  resetFirestoreQuotaFlag,
  retryFirestoreConnection,
} from '../lib/firebase';
import {
  getProctorWebSocketUrl,
  translateAttemptStatus,
} from '../lib/examUtils';
import { formatLocalizedDateTime, useLanguage } from '../lib/i18n';
import type {
  BookExamRecord,
  ExamAttemptRecord,
  LiveProctorSession,
  UserWalletRecord,
} from '../types';

interface ContestProctorConsoleProps {
  adminUser: User;
  attempts: ExamAttemptRecord[];
  wallets: UserWalletRecord[];
  examsByBookId: Record<string, BookExamRecord>;
  onRetrySync?: () => Promise<void> | void;
}

interface LiveExamineeScreenMirrorProps {
  attempt: ExamAttemptRecord;
  exam?: BookExamRecord;
  live?: LiveProctorSession;
  expanded?: boolean;
  isEn: boolean;
}

const LiveExamineeScreenMirror: React.FC<LiveExamineeScreenMirrorProps> = ({
  attempt,
  exam,
  live,
  expanded = false,
  isEn,
}) => {
  const activeIdx = Math.max(
    0,
    Math.min(
      Math.max(0, (exam?.questions.length || attempt.totalQuestions || 1) - 1),
      live?.currentQuestionIndex ?? attempt.currentQuestionIndex ?? 0
    )
  );
  const currentQ = exam?.questions[activeIdx];
  const chosenOption = currentQ ? attempt.answers?.[currentQ.id] : undefined;
  const answeredCount =
    live?.answeredCount ?? Object.keys(attempt.answers || {}).length;
  const totalQ = exam?.questions.length || attempt.totalQuestions || 1;
  const isLocked = attempt.status === 'locked';
  const isPermClosed = attempt.status === 'permanently_closed';
  const isSubmitted = attempt.status === 'submitted';

  const cursorX = Math.max(0.03, Math.min(0.97, live?.cursorX ?? 0.5));
  const cursorY = Math.max(0.06, Math.min(0.95, live?.cursorY ?? 0.5));

  return (
    <div
      className={`relative w-full h-full bg-[#FAF7F2] text-[#1C1917] flex flex-col justify-between overflow-hidden select-none ${
        expanded ? 'min-h-[460px]' : ''
      }`}
    >
      {/* Live Touch / Mouse Pointer Indicator when connected */}
      {live?.connected && attempt.status === 'in_progress' && (
        <div
          aria-hidden="true"
          style={{
            left: `${cursorX * 100}%`,
            top: `${cursorY * 100}%`,
          }}
          className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 transition-all duration-150"
        >
          <span className="block w-5 h-5 rounded-full bg-red-600/20 flex items-center justify-center">
            <span className="block w-2.5 h-2.5 rounded-full bg-red-600 ring-2 ring-white" />
          </span>
        </div>
      )}

      {/* Simulated Examinee Top Exam Bar */}
      <div className="px-3 py-2 bg-[#1C1917] text-[#FAF7F2] flex items-center justify-between gap-2 text-[11px] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Smartphone className="w-3.5 h-3.5 text-[#9A6B2F] shrink-0" />
          <span className="truncate font-medium">{attempt.bookTitle}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0 tabular-nums">
          <span
            className={
              live?.leftPlatform || isLocked || isPermClosed
                ? 'text-red-400 font-semibold'
                : (live?.fullscreenActive ?? attempt.fullscreenActive)
                  ? 'text-emerald-400 font-medium'
                  : 'text-amber-300'
            }
          >
            {live?.leftPlatform || isLocked || isPermClosed
              ? isEn
                ? 'Exited Platform'
                : 'خرج من المنصة'
              : (live?.fullscreenActive ?? attempt.fullscreenActive)
                ? isEn
                  ? 'FullScreen ON'
                  : 'ملء الشاشة مفعّل'
                : isEn
                  ? 'Fullscreen OFF'
                  : 'بدون ملء الشاشة'}
          </span>
          <span className="text-stone-400">|</span>
          <span>
            {activeIdx + 1}/{totalQ}
          </span>
        </div>
      </div>

      {/* Question Index Progress Strip */}
      {exam && exam.questions.length > 0 && (
        <div className="px-3 py-1.5 bg-[#F2ECE1] border-b border-stone-200 flex items-center gap-1 overflow-x-auto shrink-0">
          {exam.questions.map((q, idx) => {
            const isCur = idx === activeIdx;
            const isDone = attempt.answers?.[q.id] !== undefined;
            return (
              <span
                key={q.id}
                className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1 text-[10px] font-semibold tabular-nums border ${
                  isCur
                    ? 'bg-[#1C1917] text-[#FAF7F2] border-[#1C1917]'
                    : isDone
                      ? 'bg-[#9A6B2F]/15 text-[#9A6B2F] border-[#9A6B2F]/40'
                      : 'bg-white text-stone-500 border-stone-200'
                }`}
              >
                {idx + 1}
              </span>
            );
          })}
          <span className="ms-auto text-[10px] text-stone-600 tabular-nums whitespace-nowrap ps-2">
            {isEn
              ? `Answered ${answeredCount}/${totalQ}`
              : `أجاب ${answeredCount}/${totalQ}`}
          </span>
        </div>
      )}

      {/* Main Question & Options Viewport */}
      <div
        className={`flex-1 overflow-y-auto ${
          expanded ? 'p-5 sm:p-6 space-y-4' : 'p-3 space-y-2'
        }`}
      >
        {(isLocked || isPermClosed) && (
          <div className="p-2 bg-red-50 border border-red-300 text-[11px] text-red-900 font-medium flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {attempt.lockReason ||
                (isEn
                  ? 'Exam locked after exiting screen'
                  : 'تم قفل الامتحان بسبب الخروج من الشاشة')}
            </span>
          </div>
        )}

        {isSubmitted ? (
          <div className="space-y-2">
            <div className="p-2.5 bg-emerald-50 border border-emerald-300 text-xs text-emerald-900 font-semibold flex items-center justify-between gap-2">
              <span>
                {isEn
                  ? `Submitted: ${attempt.correctCount}/${attempt.totalQuestions} correct`
                  : `أتم التسليم: ${attempt.correctCount} من ${attempt.totalQuestions} صحيحة`}
              </span>
              <span className="text-[#9A6B2F] tabular-nums">
                +{attempt.coinsEarned} {isEn ? 'Coins' : 'كوين'}
              </span>
            </div>
            {exam && (
              <div className="space-y-1.5">
                {(expanded
                  ? exam.questions
                  : exam.questions.slice(0, 2)
                ).map((q, idx) => {
                  const chosen = attempt.answers?.[q.id];
                  const ok = chosen === q.correctIndex;
                  return (
                    <div
                      key={q.id}
                      className="p-2 bg-white border border-stone-200 text-[11px] space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2 font-medium text-[#1C1917]">
                        <span className="truncate">
                          {idx + 1}. {q.prompt}
                        </span>
                        {ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-700 shrink-0" />
                        )}
                      </div>
                      <p className="text-[10px] text-stone-600 truncate">
                        {isEn ? 'Chosen: ' : 'اختياره: '}
                        {chosen !== undefined && q.options[chosen]
                          ? q.options[chosen]
                          : isEn
                            ? 'Skipped'
                            : 'لم يُجب'}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : currentQ ? (
          <div className="bg-white border border-stone-200 p-3 space-y-2">
            <p
              dir="auto"
              className={`font-semibold text-[#1C1917] leading-snug ${
                expanded ? 'text-base sm:text-lg' : 'text-xs line-clamp-2'
              }`}
            >
              {activeIdx + 1}. {currentQ.prompt}
            </p>
            <div className="space-y-1">
              {currentQ.options.map((opt, oIdx) => {
                const isSelected = chosenOption === oIdx;
                const isCorrectKey = currentQ.correctIndex === oIdx;
                return (
                  <div
                    key={`${currentQ.id}-${oIdx}`}
                    dir="auto"
                    className={`flex items-center justify-between gap-2 px-2.5 border ${
                      expanded ? 'py-2 text-xs' : 'py-1 text-[11px]'
                    } ${
                      isSelected
                        ? 'border-[#9A6B2F] bg-[#FBF5EA] font-semibold text-[#1C1917]'
                        : 'border-stone-200 bg-[#FAF7F2]/60 text-stone-700'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2.5 h-2.5 rounded-full border shrink-0 ${
                          isSelected
                            ? 'bg-[#9A6B2F] border-[#9A6B2F]'
                            : 'border-stone-400'
                        }`}
                      />
                      <span className="truncate">{opt}</span>
                    </div>
                    {isSelected && (
                      <span
                        className={`text-[10px] font-semibold shrink-0 ${
                          isCorrectKey ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {isCorrectKey
                          ? isEn
                            ? '✓ Correct'
                            : '✓ صح'
                          : isEn
                            ? '✕ Chosen'
                            : '✕ اختياره'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="p-4 text-center text-xs text-stone-500">
            {isEn
              ? 'Loading exam questions...'
              : 'جاري عرض شاشة أسئلة المتسابق...'}
          </div>
        )}
      </div>
    </div>
  );
};

export const ContestProctorConsole: React.FC<ContestProctorConsoleProps> = ({
  adminUser,
  attempts,
  wallets,
  examsByBookId,
  onRetrySync,
}) => {
  const { lang, dir } = useLanguage();
  const isEn = lang === 'en';

  const [wsConnected, setWsConnected] = useState(false);
  const [liveMap, setLiveMap] = useState<Record<string, LiveProctorSession>>(
    {}
  );
  const [focusedAttemptId, setFocusedAttemptId] = useState<string | null>(null);
  const [preferDeviceCapture, setPreferDeviceCapture] = useState(true);
  const [postExitSnapshots, setPostExitSnapshots] = useState<
    Record<string, { atMs: number; frameDataUrl: string }[]>
  >({});
  const [selectedSnapshotUrl, setSelectedSnapshotUrl] = useState<string | null>(
    null
  );
  const [busyAttemptId, setBusyAttemptId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);
  const [retryingAction, setRetryingAction] = useState(false);
  const [activeTab, setActiveTab] = useState<'proctor' | 'roster' | 'coins'>(
    'proctor'
  );
  const [searchTerm, setSearchTerm] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const attemptsStatusRef = useRef<Record<string, string>>({});
  const lastFailedActionRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const a of attempts) {
      map[a.id] = a.status;
    }
    attemptsStatusRef.current = map;
  }, [attempts]);

  useEffect(() => {
    let unmounted = false;
    let pingTimer: number | null = null;

    const connectProctorWs = async () => {
      if (unmounted) return;
      if (
        wsRef.current &&
        (wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      try {
        const token = await adminUser.getIdToken();
        if (unmounted) return;

        const ws = new WebSocket(getProctorWebSocketUrl());
        wsRef.current = ws;

        ws.onopen = () => {
          if (unmounted) {
            ws.close();
            return;
          }
          ws.send(
            JSON.stringify({
              type: 'auth',
              token,
              role: 'proctor',
            })
          );
          if (pingTimer) window.clearInterval(pingTimer);
          pingTimer = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ping' }));
            }
          }, 20000);
        };

        ws.onmessage = (event) => {
          try {
            const payload = JSON.parse(String(event.data || '{}')) as {
              type?: string;
              sessions?: LiveProctorSession[];
              session?: LiveProctorSession;
              attemptId?: string;
              frameDataUrl?: string;
              frameSource?: 'display' | 'viewport';
              lastFrameAtMs?: number;
            };

            if (payload.type === 'pong') return;

            if (payload.type === 'snapshot' && Array.isArray(payload.sessions)) {
              setWsConnected(true);
              const next: Record<string, LiveProctorSession> = {};
              for (const s of payload.sessions) {
                next[s.attemptId] = s;
              }
              setLiveMap(next);
            } else if (
              payload.type === 'session_removed' &&
              payload.attemptId
            ) {
              const removedId = payload.attemptId;
              setLiveMap((prev) => {
                if (!(removedId in prev)) return prev;
                const next = { ...prev };
                delete next[removedId];
                return next;
              });
              setPostExitSnapshots((prev) => {
                if (!(removedId in prev)) return prev;
                const next = { ...prev };
                delete next[removedId];
                return next;
              });
              setFocusedAttemptId((prev) => (prev === removedId ? null : prev));
            } else if (payload.type === 'session_update' && payload.session) {
              const incoming = payload.session;
              setLiveMap((prev) => ({
                ...prev,
                [incoming.attemptId]: {
                  ...incoming,
                  latestFrameDataUrl:
                    incoming.latestFrameDataUrl ||
                    prev[incoming.attemptId]?.latestFrameDataUrl ||
                    '',
                },
              }));
            } else if (
              payload.type === 'session_frame' &&
              payload.attemptId &&
              payload.frameDataUrl
            ) {
              const aid = payload.attemptId;
              const frameUrl = payload.frameDataUrl;
              const nowMs = payload.lastFrameAtMs || Date.now();
              let isLockedForAid = attemptsStatusRef.current[aid] === 'locked';

              setLiveMap((prev) => {
                const cur = prev[aid];
                if (cur?.status === 'locked') isLockedForAid = true;
                if (!cur) {
                  return {
                    ...prev,
                    [aid]: {
                      attemptId: aid,
                      bookId: '',
                      bookTitle: '',
                      uid: '',
                      userEmail: '',
                      userName: '',
                      status: isLockedForAid ? 'locked' : 'in_progress',
                      currentQuestionIndex: 0,
                      totalQuestions: 1,
                      answeredCount: 0,
                      violationCount: 0,
                      lockReason: '',
                      screenShareActive: payload.frameSource === 'display',
                      fullscreenActive: true,
                      cursorX: 0.5,
                      cursorY: 0.5,
                      frameSource: payload.frameSource || 'viewport',
                      latestFrameDataUrl: frameUrl,
                      lastFrameAtMs: nowMs,
                      connected: true,
                      lastSeenMs: nowMs,
                      recentEvents: [],
                    },
                  };
                }
                return {
                  ...prev,
                  [aid]: {
                    ...cur,
                    latestFrameDataUrl: frameUrl,
                    frameSource: payload.frameSource || cur.frameSource,
                    lastFrameAtMs: nowMs,
                  },
                };
              });

              if (payload.frameSource === 'display' && isLockedForAid) {
                setPostExitSnapshots((prev) => {
                  const list = prev[aid] || [];
                  const latest = list[0];
                  if (latest && nowMs - latest.atMs < 1100) {
                    return prev;
                  }
                  return {
                    ...prev,
                    [aid]: [{ atMs: nowMs, frameDataUrl: frameUrl }, ...list].slice(
                      0,
                      6
                    ),
                  };
                });
              }
            }
          } catch {
            // Ignore malformed WS message
          }
        };

        ws.onclose = () => {
          setWsConnected(false);
          if (pingTimer) {
            window.clearInterval(pingTimer);
            pingTimer = null;
          }
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (!unmounted) {
            reconnectTimerRef.current = window.setTimeout(
              connectProctorWs,
              2500
            );
          }
        };

        ws.onerror = () => {
          setWsConnected(false);
        };
      } catch {
        setWsConnected(false);
        if (!unmounted) {
          reconnectTimerRef.current = window.setTimeout(
            connectProctorWs,
            3000
          );
        }
      }
    };

    connectProctorWs();

    return () => {
      unmounted = true;
      if (pingTimer) window.clearInterval(pingTimer);
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [adminUser]);

  const sendWsCommand = (
    targetAttemptId: string,
    action: 'force_lock' | 'allow_reentry' | 'permanently_close' | 'reset_attempt',
    reason?: string
  ) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'command',
          targetAttemptId,
          action,
          reason: reason || '',
        })
      );
    }
  };

  const attemptExistsOnServer = async (attemptId: string): Promise<boolean> => {
    if (attempts.some((a) => a.id === attemptId)) return true;
    try {
      const snap = await raceWriteWithTimeout(
        getDoc(doc(db, 'examAttempts', attemptId)),
        4000
      );
      return snap.exists();
    } catch {
      return false;
    }
  };

  const handleAllowReentry = async (attempt: ExamAttemptRecord) => {
    setBusyAttemptId(attempt.id);
    setActionError(null);
    setActionSuccess(null);
    lastFailedActionRef.current = () => handleAllowReentry(attempt);
    try {
      const hasDoc = await attemptExistsOnServer(attempt.id);
      if (hasDoc) {
        await raceWriteWithTimeout(
          updateDoc(doc(db, 'examAttempts', attempt.id), {
            status: 'reentry_granted',
            reentryGrantedCount: increment(1),
            lockReason: '',
            updatedAt: serverTimestamp(),
          }),
          12000,
          isEn
            ? 'Action timed out. Database may be busy or quota exceeded.'
            : 'انتهت مهلة تنفيذ الأمر بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.'
        );
      } else {
        setLiveMap((prev) =>
          prev[attempt.id]
            ? {
                ...prev,
                [attempt.id]: {
                  ...prev[attempt.id],
                  status: 'reentry_granted',
                  lockReason: '',
                },
              }
            : prev
        );
      }
      resetFirestoreQuotaFlag();
      lastFailedActionRef.current = null;
      sendWsCommand(attempt.id, 'allow_reentry');
      setActionSuccess(
        isEn
          ? 'Re-entry approved. The examinee can resume now.'
          : 'تمت الموافقة على إعادة دخول الطالب للامتحان.'
      );
    } catch (err) {
      logFirestoreError(
        err,
        OperationType.UPDATE,
        `examAttempts/${attempt.id}`
      );
      setActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Failed to grant re-entry.' : 'تعذر السماح بإعادة الدخول.'
        )
      );
    } finally {
      setBusyAttemptId(null);
    }
  };

  const handlePermanentlyClose = async (attempt: ExamAttemptRecord) => {
    setBusyAttemptId(attempt.id);
    setActionError(null);
    setActionSuccess(null);
    lastFailedActionRef.current = () => handlePermanentlyClose(attempt);
    try {
      const hasDoc = await attemptExistsOnServer(attempt.id);
      const closeReason =
        attempt.lockReason ||
        (isEn
          ? 'Permanently closed by Admin'
          : 'تم رفض إعادة الدخول وإغلاق الامتحان نهائياً من المشرف');
      if (hasDoc) {
        await raceWriteWithTimeout(
          updateDoc(doc(db, 'examAttempts', attempt.id), {
            status: 'permanently_closed',
            lockReason: closeReason,
            updatedAt: serverTimestamp(),
          }),
          12000,
          isEn
            ? 'Action timed out. Database may be busy or quota exceeded.'
            : 'انتهت مهلة تنفيذ الأمر بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.'
        );
      } else {
        setLiveMap((prev) =>
          prev[attempt.id]
            ? {
                ...prev,
                [attempt.id]: {
                  ...prev[attempt.id],
                  status: 'permanently_closed',
                  lockReason: closeReason,
                },
              }
            : prev
        );
      }
      resetFirestoreQuotaFlag();
      lastFailedActionRef.current = null;
      sendWsCommand(attempt.id, 'permanently_close');
      setActionSuccess(
        isEn
          ? 'Exam attempt permanently closed.'
          : 'تم إغلاق محاولة الامتحان نهائياً.'
      );
    } catch (err) {
      logFirestoreError(
        err,
        OperationType.UPDATE,
        `examAttempts/${attempt.id}`
      );
      setActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn
            ? 'Failed to permanently close attempt.'
            : 'تعذر إغلاق المحاولة نهائياً.'
        )
      );
    } finally {
      setBusyAttemptId(null);
    }
  };

  const handleForceLock = async (attempt: ExamAttemptRecord) => {
    setBusyAttemptId(attempt.id);
    setActionError(null);
    setActionSuccess(null);
    lastFailedActionRef.current = () => handleForceLock(attempt);
    const reason = isEn
      ? 'Manually locked by Admin proctor'
      : 'تم إغلاق الامتحان فوراً بواسطة المشرف المراقب';
    try {
      const hasDoc = await attemptExistsOnServer(attempt.id);
      if (hasDoc) {
        await raceWriteWithTimeout(
          updateDoc(doc(db, 'examAttempts', attempt.id), {
            status: 'locked',
            lockReason: reason,
            updatedAt: serverTimestamp(),
          }),
          12000,
          isEn
            ? 'Action timed out. Database may be busy or quota exceeded.'
            : 'انتهت مهلة تنفيذ الأمر بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.'
        );
      } else {
        setLiveMap((prev) =>
          prev[attempt.id]
            ? {
                ...prev,
                [attempt.id]: {
                  ...prev[attempt.id],
                  status: 'locked',
                  lockReason: reason,
                },
              }
            : prev
        );
      }
      resetFirestoreQuotaFlag();
      lastFailedActionRef.current = null;
      sendWsCommand(attempt.id, 'force_lock', reason);
      setActionSuccess(
        isEn ? 'Exam locked immediately.' : 'تم إغلاق الامتحان فوراً.'
      );
    } catch (err) {
      logFirestoreError(
        err,
        OperationType.UPDATE,
        `examAttempts/${attempt.id}`
      );
      setActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn ? 'Failed to lock exam.' : 'تعذر إغلاق الامتحان.'
        )
      );
    } finally {
      setBusyAttemptId(null);
    }
  };

  const clearLiveAttemptLocalAndWs = (attemptId: string) => {
    sendWsCommand(attemptId, 'reset_attempt');
    setLiveMap((prev) => {
      if (!(attemptId in prev)) return prev;
      const next = { ...prev };
      delete next[attemptId];
      return next;
    });
    setPostExitSnapshots((prev) => {
      if (!(attemptId in prev)) return prev;
      const next = { ...prev };
      delete next[attemptId];
      return next;
    });
    setFocusedAttemptId((prev) => (prev === attemptId ? null : prev));
  };

  const handleDeleteAttempt = async (attempt: ExamAttemptRecord) => {
    setBusyAttemptId(attempt.id);
    setActionError(null);
    setActionSuccess(null);
    lastFailedActionRef.current = () => handleDeleteAttempt(attempt);

    const attemptRef = doc(db, 'examAttempts', attempt.id);
    let serverAttemptData: Partial<ExamAttemptRecord> | null = attempts.find(
      (a) => a.id === attempt.id
    ) || null;
    try {
      if (!serverAttemptData) {
        const probe = await raceWriteWithTimeout(getDoc(attemptRef), 4000).catch(
          () => null
        );
        if (probe && probe.exists()) {
          serverAttemptData = probe.data() as Partial<ExamAttemptRecord>;
        }
      }

      if (serverAttemptData) {
        const targetUid = serverAttemptData.uid || attempt.uid;
        let freshWallet: UserWalletRecord | null = null;
        if (serverAttemptData.status === 'submitted' && targetUid) {
          const walletSnap = await raceWriteWithTimeout(
            getDoc(doc(db, 'userWallets', targetUid)),
            5000
          ).catch(() => null);
          if (walletSnap && walletSnap.exists()) {
            const wData = walletSnap.data() as UserWalletRecord;
            if (
              Array.isArray(wData.claimedAttemptIds) &&
              wData.claimedAttemptIds.includes(attempt.id)
            ) {
              freshWallet = wData;
            }
          }
        }

        if (freshWallet) {
          const batch = writeBatch(db);
          const remainingClaimed = freshWallet.claimedAttemptIds.filter(
            (id) => id !== attempt.id
          );
          batch.delete(attemptRef);
          batch.update(doc(db, 'userWallets', freshWallet.uid), {
            totalCoins: Math.max(
              0,
              freshWallet.totalCoins -
                Math.max(0, serverAttemptData.coinsEarned ?? attempt.coinsEarned ?? 0)
            ),
            examsCompleted: Math.max(0, freshWallet.examsCompleted - 1),
            totalCorrectAnswers: Math.max(
              0,
              freshWallet.totalCorrectAnswers -
                Math.max(0, serverAttemptData.correctCount ?? attempt.correctCount ?? 0)
            ),
            claimedAttemptIds: remainingClaimed,
            lastAttemptId:
              remainingClaimed[remainingClaimed.length - 1] || 'reset',
            updatedAt: serverTimestamp(),
          });
          await raceWriteWithTimeout(
            batch.commit(),
            12000,
            isEn
              ? 'Reset timed out. Database may be busy or quota exceeded.'
              : 'انتهت مهلة إعادة التعيين بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.'
          );
        } else {
          await raceWriteWithTimeout(
            deleteDoc(attemptRef),
            12000,
            isEn
              ? 'Reset timed out. Database may be busy or quota exceeded.'
              : 'انتهت مهلة إعادة التعيين بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.'
          );
        }
        resetFirestoreQuotaFlag();
      }

      lastFailedActionRef.current = null;
      clearLiveAttemptLocalAndWs(attempt.id);
      setActionSuccess(
        isEn
          ? `Exam attempt reset for ${attempt.studentName || attempt.userName || 'examinee'}. They can now start fresh.`
          : `تمت إعادة تعيين محاولة «${attempt.studentName || attempt.userName || 'الممتحن'}» بنجاح، ويمكنه الآن بدء الامتحان من جديد.`
      );
    } catch (err) {
      logFirestoreError(
        err,
        OperationType.DELETE,
        `examAttempts/${attempt.id}`
      );
      if (isQuotaExceededError(err)) {
        markFirestoreQuotaExhausted(err);
        if (!serverAttemptData) {
          clearLiveAttemptLocalAndWs(attempt.id);
        }
        setActionError(getQuotaErrorMessage(isEn));
      } else {
        setActionError(
          formatFirestoreUiError(
            err,
            isEn,
            isEn ? 'Failed to reset attempt.' : 'تعذر إعادة تعيين المحاولة.'
          )
        );
      }
    } finally {
      setBusyAttemptId(null);
    }
  };

  const handleResetAllAttempts = async () => {
    if (resettingAll) return;
    setResettingAll(true);
    setActionError(null);
    setActionSuccess(null);
    lastFailedActionRef.current = () => handleResetAllAttempts();

    try {
      if (attempts.length > 0) {
        const uniqueSubmittedUids = Array.from(
          new Set(
            attempts
              .filter((att) => att.status === 'submitted' && att.uid)
              .map((att) => att.uid)
          )
        );

        const freshWalletsByUid = new Map<string, UserWalletRecord>();
        await Promise.all(
          uniqueSubmittedUids.map(async (uid) => {
            try {
              const wSnap = await raceWriteWithTimeout(
                getDoc(doc(db, 'userWallets', uid)),
                5000
              );
              if (wSnap.exists()) {
                freshWalletsByUid.set(uid, wSnap.data() as UserWalletRecord);
              }
            } catch {
              const fallback = wallets.find((w) => w.uid === uid);
              if (fallback) freshWalletsByUid.set(uid, fallback);
            }
          })
        );

        const walletAdjustments = new Map<
          string,
          {
            wallet: UserWalletRecord;
            removedIds: Set<string>;
            coinsDeduct: number;
            examsDeduct: number;
            correctDeduct: number;
          }
        >();

        for (const att of attempts) {
          if (att.status === 'submitted') {
            const matched = freshWalletsByUid.get(att.uid);
            if (
              matched &&
              Array.isArray(matched.claimedAttemptIds) &&
              matched.claimedAttemptIds.includes(att.id)
            ) {
              const cur = walletAdjustments.get(matched.uid) || {
                wallet: matched,
                removedIds: new Set<string>(),
                coinsDeduct: 0,
                examsDeduct: 0,
                correctDeduct: 0,
              };
              cur.removedIds.add(att.id);
              cur.coinsDeduct += Math.max(0, att.coinsEarned || 0);
              cur.examsDeduct += 1;
              cur.correctDeduct += Math.max(0, att.correctCount || 0);
              walletAdjustments.set(matched.uid, cur);
            }
          }
        }

        type BatchOp =
          | { kind: 'delete_attempt'; id: string }
          | {
              kind: 'update_wallet';
              uid: string;
              data: Record<string, unknown>;
            };

        const ops: BatchOp[] = [];
        for (const att of attempts) {
          ops.push({ kind: 'delete_attempt', id: att.id });
        }
        for (const adj of walletAdjustments.values()) {
          const remaining = adj.wallet.claimedAttemptIds.filter(
            (id) => !adj.removedIds.has(id)
          );
          ops.push({
            kind: 'update_wallet',
            uid: adj.wallet.uid,
            data: {
              totalCoins: Math.max(0, adj.wallet.totalCoins - adj.coinsDeduct),
              examsCompleted: Math.max(
                0,
                adj.wallet.examsCompleted - adj.examsDeduct
              ),
              totalCorrectAnswers: Math.max(
                0,
                adj.wallet.totalCorrectAnswers - adj.correctDeduct
              ),
              claimedAttemptIds: remaining,
              lastAttemptId: remaining[remaining.length - 1] || 'reset',
              updatedAt: serverTimestamp(),
            },
          });
        }

        const CHUNK_SIZE = 400;
        const timeoutMsg = isEn
          ? 'Reset all timed out. Database may be busy or quota exceeded.'
          : 'انتهت مهلة إعادة تعيين جميع المحاولات بسبب انشغال قاعدة البيانات أو استهلاك الحصة اليومية.';

        for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
          const chunk = ops.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);
          for (const op of chunk) {
            if (op.kind === 'delete_attempt') {
              batch.delete(doc(db, 'examAttempts', op.id));
            } else {
              batch.update(doc(db, 'userWallets', op.uid), op.data);
            }
          }
          await raceWriteWithTimeout(batch.commit(), 15000, timeoutMsg);
        }
        resetFirestoreQuotaFlag();
      }

      lastFailedActionRef.current = null;
      for (const row of mergedRows) {
        clearLiveAttemptLocalAndWs(row.attempt.id);
      }
      setConfirmResetAll(false);
      setActionSuccess(
        isEn
          ? 'All exam attempts were reset. Examinees can start fresh now.'
          : 'تمت إعادة تعيين جميع محاولات الامتحان بنجاح، ويمكن للطلاب البدء من جديد.'
      );
    } catch (err) {
      logFirestoreError(err, OperationType.WRITE, 'examAttempts');
      setActionError(
        formatFirestoreUiError(
          err,
          isEn,
          isEn
            ? 'Could not reset all attempts.'
            : 'تعذر إعادة تعيين جميع المحاولات.'
        )
      );
    } finally {
      setResettingAll(false);
      setConfirmResetAll(false);
    }
  };

  const handleRetryLastProctorAction = async () => {
    setRetryingAction(true);
    try {
      const conn = await retryFirestoreConnection(isEn);
      if (onRetrySync) {
        await onRetrySync();
      }
      if (!conn.ok) {
        if (conn.message) setActionError(conn.message);
        return;
      }
      const fn = lastFailedActionRef.current;
      if (fn) {
        await fn();
      } else {
        setActionError(null);
      }
    } finally {
      setRetryingAction(false);
    }
  };

  // Merge Firestore attempts + any live WS sessions not yet flushed
  const mergedRows = useMemo(() => {
    const byId = new Map<
      string,
      { attempt: ExamAttemptRecord; live?: LiveProctorSession }
    >();

    for (const att of attempts) {
      byId.set(att.id, { attempt: att, live: liveMap[att.id] });
    }

    for (const [id, live] of Object.entries(liveMap)) {
      if (!byId.has(id)) {
        byId.set(id, {
          attempt: {
            id,
            bookId: live.bookId,
            bookTitle: live.bookTitle,
            uid: live.uid,
            userEmail: live.userEmail,
            userName: live.userName,
            studentName: live.userName,
            studentPhone: live.studentPhone || '',
            status:
              (live.status as ExamAttemptRecord['status']) || 'in_progress',
            answers: {},
            currentQuestionIndex: live.currentQuestionIndex,
            correctCount: 0,
            totalQuestions: live.totalQuestions,
            pointsPerQuestion: 1,
            coinsEarned: 0,
            violationCount: live.violationCount,
            reentryGrantedCount: 0,
            lockReason: live.lockReason,
            screenShareActive: live.screenShareActive,
            fullscreenActive: live.fullscreenActive,
            startedAtMs: live.lastSeenMs,
            submittedAtMs: 0,
            lastHeartbeatMs: live.lastSeenMs,
          },
          live,
        });
      }
    }

    // Sort: in_progress / locked first, then reentry_granted, then recent
    const priority: Record<string, number> = {
      in_progress: 0,
      locked: 1,
      reentry_granted: 2,
      permanently_closed: 3,
      submitted: 4,
    };

    return Array.from(byId.values()).sort((a, b) => {
      const pa = priority[a.attempt.status] ?? 5;
      const pb = priority[b.attempt.status] ?? 5;
      if (pa !== pb) return pa - pb;
      return (b.attempt.lastHeartbeatMs || 0) - (a.attempt.lastHeartbeatMs || 0);
    });
  }, [attempts, liveMap]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return mergedRows;
    return mergedRows.filter(({ attempt, live }) => {
      const name = (attempt.studentName || attempt.userName || '').toLowerCase();
      const phone = (attempt.studentPhone || live?.studentPhone || '').toLowerCase();
      const email = (attempt.userEmail || '').toLowerCase();
      const book = (attempt.bookTitle || '').toLowerCase();
      return (
        name.includes(q) ||
        phone.includes(q) ||
        email.includes(q) ||
        book.includes(q)
      );
    });
  }, [mergedRows, searchTerm]);

  const activeCount = mergedRows.filter(
    (r) => r.attempt.status === 'in_progress'
  ).length;
  const lockedCount = mergedRows.filter(
    (r) => r.attempt.status === 'locked'
  ).length;

  const focusedRow = focusedAttemptId
    ? mergedRows.find((r) => r.attempt.id === focusedAttemptId) || null
    : null;

  return (
    <div className="bg-white border border-stone-200 p-5 sm:p-6 space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-stone-200">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-[#9A6B2F] font-semibold">
            <Monitor className="w-4 h-4" />
            <span>
              {isEn
                ? 'Live Exam Proctoring & Re-entry Control'
                : 'غرفة المراقبة الحية والتحكم بدخول الطلاب'}
            </span>
          </div>
          <p className="text-xs text-stone-600 tabular-nums">
            {isEn
              ? `Live Monitor: ${wsConnected ? 'Connected' : 'Connecting...'} · Active Now: ${activeCount} · Locked Awaiting Decision: ${lockedCount}`
              : `بث المراقبة: ${wsConnected ? 'متصل مباشرة' : 'جاري الاتصال...'} · يمتحنون الآن: ${activeCount} · بانتظار قرار إعادة الدخول: ${lockedCount}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('proctor')}
            className={`px-3.5 py-2 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'proctor'
                ? 'bg-[#1C1917] text-[#FAF7F2] border-[#1C1917]'
                : 'bg-[#FAF7F2] text-[#1C1917] border-stone-300 hover:border-[#9A6B2F]'
            }`}
          >
            {isEn
              ? `Live Proctoring (${mergedRows.length})`
              : `المراقبة والمحاولات (${mergedRows.length})`}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('roster')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'roster'
                ? 'bg-[#1C1917] text-[#FAF7F2] border-[#1C1917]'
                : 'bg-[#FAF7F2] text-[#1C1917] border-stone-300 hover:border-[#9A6B2F]'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              {isEn
                ? `Registered Examinees (${mergedRows.length})`
                : `سجل المسجلين (${mergedRows.length})`}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('coins')}
            className={`px-3.5 py-2 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'coins'
                ? 'bg-[#1C1917] text-[#FAF7F2] border-[#1C1917]'
                : 'bg-[#FAF7F2] text-[#1C1917] border-stone-300 hover:border-[#9A6B2F]'
            }`}
          >
            {isEn
              ? `Member Coins (${wallets.length})`
              : `رصيد الكوينز (${wallets.length})`}
          </button>

          {mergedRows.length > 0 && (
            confirmResetAll ? (
              <div className="inline-flex items-center gap-1.5 border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs">
                <button
                  type="button"
                  disabled={resettingAll}
                  onClick={handleResetAllAttempts}
                  className="font-semibold text-red-800 hover:underline cursor-pointer disabled:opacity-50"
                >
                  {resettingAll
                    ? isEn
                      ? 'Resetting...'
                      : 'جاري التعيين...'
                    : isEn
                      ? 'Confirm Reset All'
                      : 'تأكيد إعادة تعيين الكل'}
                </button>
                <span className="text-stone-400">|</span>
                <button
                  type="button"
                  disabled={resettingAll}
                  onClick={() => setConfirmResetAll(false)}
                  className="text-stone-600 hover:text-[#1C1917] cursor-pointer"
                >
                  {isEn ? 'Cancel' : 'إلغاء'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmResetAll(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-red-300 bg-white text-red-800 hover:bg-red-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{isEn ? 'Reset All' : 'إعادة تعيين الكل'}</span>
              </button>
            )
          )}
        </div>
      </div>

      {(activeTab === 'proctor' || activeTab === 'roster') &&
        mergedRows.length > 0 && (
          <div className="relative">
            <Search className="w-4 h-4 text-stone-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={
                isEn
                  ? 'Search by examinee name, phone number, email, or book...'
                  : 'ابحث باسم الممتحن أو رقم الهاتف أو البريد أو الكتاب...'
              }
              className="w-full ps-9 pe-3 py-2 bg-[#FAF7F2] border border-stone-200 text-xs text-[#1C1917] focus:outline-none focus:border-[#9A6B2F]"
            />
          </div>
        )}

      {actionSuccess && (
        <div
          role="status"
          className="p-3 bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-3"
        >
          <span>{actionSuccess}</span>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-emerald-800 hover:underline cursor-pointer shrink-0"
          >
            {isEn ? 'Dismiss' : 'إغلاق'}
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="p-3.5 bg-red-50 border border-red-200 text-xs text-red-900 space-y-2"
        >
          <div className="flex items-start justify-between gap-3">
            <span className="font-medium leading-relaxed">{actionError}</span>
            <button
              type="button"
              onClick={() => {
                lastFailedActionRef.current = null;
                setActionError(null);
              }}
              className="text-red-800 hover:underline cursor-pointer shrink-0 whitespace-nowrap"
            >
              {isEn ? 'Dismiss' : 'إغلاق'}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-red-800">
            <button
              type="button"
              disabled={retryingAction}
              onClick={() => void handleRetryLastProctorAction()}
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 border border-red-300 bg-white text-red-900 hover:bg-red-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3 h-3 ${retryingAction ? 'animate-spin' : ''}`} />
              <span>{isEn ? 'Retry' : 'إعادة المحاولة'}</span>
            </button>
            {(actionError.includes('quota') ||
              actionError.includes('الحصة') ||
              isQuotaExceededError({ message: actionError })) && (
              <>
                <a
                  href={FIRESTORE_CONSOLE_UPGRADE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-medium hover:text-red-950"
                >
                  {isEn
                    ? 'Open Firebase Console / Upgrade'
                    : 'فتح لوحة Firebase / الترقية'}
                </a>
                <a
                  href={FIRESTORE_PRICING_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-medium hover:text-red-950"
                >
                  {isEn ? 'Quota Limits' : 'تفاصيل الحصة اليومية'}
                </a>
              </>
            )}
          </div>
        </div>
      )}

      {activeTab === 'proctor' ? (
        filteredRows.length === 0 ? (
          <div className="py-10 text-center space-y-2 text-stone-500">
            <Eye className="w-6 h-6 mx-auto text-[#9A6B2F]" />
            <p className="text-sm font-medium text-[#1C1917]">
              {searchTerm.trim()
                ? isEn
                  ? 'No examinees match your search'
                  : 'لا توجد نتائج مطابقة للبحث'
                : isEn
                  ? 'No exam sessions recorded yet'
                  : 'لا توجد محاولات امتحان نشطة أو مسجلة حتى الآن'}
            </p>
            {!searchTerm.trim() && (
              <p className="text-xs max-w-md mx-auto leading-relaxed">
                {isEn
                  ? 'As soon as a reader completes a book and starts its contest, their registered name, phone number, live screen view, and any exit alerts will appear here in real time.'
                  : 'بمجرد أن يسجّل القارئ اسمه ورقمه ويبدأ مسابقة كتاب، سيظهر اسمه ورقم هاتفه وشاشته المباشرة هنا لحظة بلحظة.'}
              </p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {filteredRows.map(({ attempt, live }) => {
              const isLocked = attempt.status === 'locked';
              const isInProgress = attempt.status === 'in_progress';
              const isPermanentlyClosed =
                attempt.status === 'permanently_closed';
              const isSubmitted = attempt.status === 'submitted';
              const isBusy = busyAttemptId === attempt.id;
              const liveFrame = live?.latestFrameDataUrl || '';
              const displayStudentName =
                attempt.studentName || attempt.userName || live?.userName || '';
              const displayStudentPhone =
                attempt.studentPhone || live?.studentPhone || '';
              const hasExitedPlatform =
                isLocked || isPermanentlyClosed || Boolean(live?.leftPlatform);
              const isFullscreenNow =
                !hasExitedPlatform &&
                Boolean(live?.fullscreenActive ?? attempt.fullscreenActive);
              const exitTimeLabel =
                live?.lastExitAtMs || (hasExitedPlatform ? attempt.lastHeartbeatMs : 0);

              return (
                <div
                  key={attempt.id}
                  className={`border p-4 space-y-3.5 ${
                    hasExitedPlatform
                      ? 'border-red-400 bg-red-50/40'
                      : isInProgress
                        ? 'border-[#9A6B2F] bg-[#FAF7F2]/60'
                        : 'border-stone-200 bg-white'
                  }`}
                >
                  {/* Explicit Live Platform Presence & Fullscreen Indicator */}
                  <div
                    className={`px-3 py-1.5 text-xs font-semibold flex flex-wrap items-center justify-between gap-2 ${
                      isSubmitted
                        ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                        : hasExitedPlatform
                          ? 'bg-red-800 text-white'
                          : isFullscreenNow
                            ? 'bg-emerald-800 text-white'
                            : 'bg-amber-100 text-amber-950 border border-amber-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      {isSubmitted ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : hasExitedPlatform ? (
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {isSubmitted
                          ? isEn
                            ? 'Submitted Inside Platform'
                            : 'أتم التسليم بنجاح داخل المنصة'
                          : hasExitedPlatform
                            ? isEn
                              ? 'EXITED PLATFORM / FULLSCREEN!'
                              : 'خرج من المنصة أو من وضع ملء الشاشة!'
                            : isFullscreenNow
                              ? isEn
                                ? 'Inside Platform · Full Screen ON'
                                : 'داخل المنصة · وضع ملء الشاشة مفعّل'
                              : isEn
                                ? 'Inside Platform · Awaiting Full Screen'
                                : 'داخل المنصة · بانتظار تفعيل ملء الشاشة'}
                      </span>
                    </div>
                    {hasExitedPlatform && exitTimeLabel ? (
                      <span className="text-[10px] tabular-nums opacity-95">
                        {new Date(exitTimeLabel).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-semibold text-[#1C1917] truncate">
                        {displayStudentName}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-stone-600">
                        {displayStudentPhone ? (
                          <a
                            href={`tel:${displayStudentPhone.replace(/\s+/g, '')}`}
                            dir="ltr"
                            className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#F5F0E6] border border-[#9A6B2F]/35 text-[#1C1917] font-semibold tabular-nums hover:border-[#9A6B2F]"
                          >
                            <Phone className="w-3 h-3 text-[#9A6B2F]" />
                            <span>{displayStudentPhone}</span>
                          </a>
                        ) : (
                          <span className="text-stone-400">
                            {isEn ? 'No phone registered' : 'بدون رقم مسجل'}
                          </span>
                        )}
                        <span className="truncate text-stone-500" dir="ltr">
                          {attempt.userEmail}
                        </span>
                      </div>
                      <p className="text-xs text-[#9A6B2F] font-medium truncate">
                        {attempt.bookTitle}
                      </p>
                    </div>

                    <div className="text-end shrink-0 space-y-1">
                      <p
                        className={`text-xs font-semibold ${
                          isLocked || isPermanentlyClosed
                            ? 'text-red-800'
                            : isSubmitted
                              ? 'text-emerald-800'
                              : 'text-[#9A6B2F]'
                        }`}
                      >
                        {translateAttemptStatus(attempt.status, lang)}
                      </p>
                      <p className="text-[11px] text-stone-500 tabular-nums">
                        {live?.connected
                          ? isEn
                            ? 'Screen Stream Live'
                            : 'متصل بالبث المباشر'
                          : isInProgress &&
                              attempt.lastHeartbeatMs &&
                              Date.now() - attempt.lastHeartbeatMs < 45000
                            ? isEn
                              ? 'Live Sync Active'
                              : 'نشط الآن (مزامنة حية)'
                            : isEn
                              ? 'Offline / Idle'
                              : 'غير متصل الآن'}
                      </p>
                    </div>
                  </div>

                  {/* Live Screen Monitor Thumbnail — Full Screen Live Stream + Q&A Mirror */}
                  <div className="border border-stone-300 bg-[#FAF7F2] relative overflow-hidden aspect-[16/10] flex items-stretch justify-center">
                    {live?.frameSource === 'display' &&
                    liveFrame &&
                    preferDeviceCapture ? (
                      <img
                        src={liveFrame}
                        alt={`${attempt.userName} live exam screen`}
                        className="w-full h-full object-contain bg-[#1C1917]/5"
                      />
                    ) : (
                      <LiveExamineeScreenMirror
                        attempt={attempt}
                        exam={examsByBookId[attempt.bookId]}
                        live={live}
                        isEn={isEn}
                      />
                    )}

                    {/* Live Feed Status Badge */}
                    {live?.frameSource === 'display' && liveFrame && (
                      <div
                        className={`absolute top-2 start-2 z-20 px-2 py-0.5 text-[10px] font-semibold flex items-center gap-1.5 shadow-sm ${
                          isLocked && live.connected
                            ? 'bg-red-700 text-white'
                            : 'bg-emerald-700 text-white'
                        }`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                        <span>
                          {isLocked && live.connected
                            ? isEn
                              ? 'LIVE OUTSIDE PLATFORM'
                              : 'خارج المنصة — بث مباشر يتتبع شاشته'
                            : isEn
                              ? 'LIVE FULL SCREEN'
                              : 'شاشة كاملة مباشرة'}
                        </span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSnapshotUrl(null);
                        setFocusedAttemptId(attempt.id);
                      }}
                      className="absolute bottom-2 end-2 z-20 inline-flex items-center gap-1 px-2.5 py-1 bg-[#1C1917]/90 text-white text-[11px] hover:bg-[#9A6B2F] cursor-pointer shadow-sm"
                    >
                      <Maximize2 className="w-3 h-3" />
                      <span>
                        {isEn ? 'Expand Screen' : 'تكبير شاشة الطالب'}
                      </span>
                    </button>
                    {live?.frameSource === 'display' && liveFrame && (
                      <button
                        type="button"
                        onClick={() =>
                          setPreferDeviceCapture((prev) => !prev)
                        }
                        className="absolute bottom-2 start-2 z-20 px-2 py-1 bg-white/95 border border-stone-300 text-[#1C1917] text-[10px] font-medium hover:border-[#9A6B2F] cursor-pointer"
                      >
                        {preferDeviceCapture
                          ? isEn
                            ? 'Show Q&A Mirror'
                            : 'عرض الأسئلة مباشرة'
                          : isEn
                            ? 'Show Full Share'
                            : 'عرض شاشة الجهاز'}
                      </button>
                    )}
                  </div>

                  {/* Metrics & Lock Reason */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600 tabular-nums">
                    <span>
                      {isEn
                        ? `Question: ${(live?.currentQuestionIndex ?? attempt.currentQuestionIndex) + 1}/${attempt.totalQuestions}`
                        : `السؤال الحالي: ${(live?.currentQuestionIndex ?? attempt.currentQuestionIndex) + 1} من ${attempt.totalQuestions}`}
                    </span>
                    <span>
                      {isEn
                        ? `Answered: ${live?.answeredCount ?? Object.keys(attempt.answers || {}).length}`
                        : `أجاب على: ${live?.answeredCount ?? Object.keys(attempt.answers || {}).length}`}
                    </span>
                    <span>
                      {isEn
                        ? `Violations: ${attempt.violationCount}`
                        : `مرات الخروج: ${attempt.violationCount}`}
                    </span>
                    {isSubmitted && (
                      <span className="font-semibold text-emerald-800">
                        {isEn
                          ? `Earned: ${attempt.coinsEarned} coins`
                          : `حصل على: ${attempt.coinsEarned} كوين`}
                      </span>
                    )}
                  </div>

                  {attempt.lockReason && (
                    <div className="p-2.5 bg-red-50 border border-red-200 flex items-start gap-2 text-xs text-red-900">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{attempt.lockReason}</span>
                    </div>
                  )}

                  {live?.recentEvents && live.recentEvents.length > 0 && (
                    <div className="border-t border-stone-200/80 pt-2 space-y-1 max-h-24 overflow-y-auto">
                      {live.recentEvents.slice(0, 4).map((ev, i) => (
                        <p
                          key={`${attempt.id}-ev-${i}`}
                          className="text-[11px] text-stone-600 flex items-center justify-between gap-2"
                        >
                          <span className="truncate">{ev.text}</span>
                          <span className="text-[10px] text-stone-400 tabular-nums shrink-0">
                            {new Date(ev.atMs).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </span>
                        </p>
                      ))}
                    </div>
                  )}

                  {/* Admin Decision Buttons */}
                  <div className="pt-2 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {(isLocked || isPermanentlyClosed) && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleAllowReentry(attempt)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-800 text-white text-xs font-medium hover:bg-emerald-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          <span>
                            {isEn
                              ? 'Allow Re-entry'
                              : 'السماح بدخول الامتحان مجدداً'}
                          </span>
                        </button>
                      )}

                      {isLocked && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handlePermanentlyClose(attempt)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-800 text-white text-xs font-medium hover:bg-red-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          <span>
                            {isEn ? 'Deny & Lock Forever' : 'رفض وإغلاق نهائي'}
                          </span>
                        </button>
                      )}

                      {isInProgress && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleForceLock(attempt)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-800 text-white text-xs font-medium hover:bg-red-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>
                            {isEn ? 'Lock Exam Now' : 'إغلاق الامتحان فوراً'}
                          </span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDeleteAttempt(attempt)}
                      title={
                        isEn
                          ? 'Reset / Clear attempt so examinee can retake'
                          : 'إعادة تعيين الامتحان للطالب ليبدأ من جديد'
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#1C1917] bg-[#FAF7F2] border border-stone-300 hover:border-red-400 hover:bg-red-50 hover:text-red-800 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      <span>
                        {isBusy
                          ? isEn
                            ? 'Resetting...'
                            : 'جاري التعيين...'
                          : isEn
                            ? 'Reset Exam'
                            : 'إعادة تعيين'}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : activeTab === 'roster' ? (
        filteredRows.length === 0 ? (
          <div className="py-10 text-center text-sm text-stone-500">
            {searchTerm.trim()
              ? isEn
                ? 'No examinees match your search.'
                : 'لا توجد نتائج مطابقة للبحث.'
              : isEn
                ? 'No one has entered an exam yet.'
                : 'لم يسجل أي ممتحن دخوله للامتحان حتى الآن.'}
          </div>
        ) : (
          <div className="overflow-x-auto border border-stone-200">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="bg-[#FAF7F2] border-b border-stone-200 text-stone-600">
                  <th className="py-2.5 px-3 text-start font-semibold">#</th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Registered Name' : 'الاسم المسجل'}
                  </th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Phone Number' : 'رقم الهاتف'}
                  </th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Book / Contest' : 'الكتاب / المسابقة'}
                  </th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Entered At' : 'وقت الدخول'}
                  </th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Platform / Fullscreen' : 'تواجد المنصة وملء الشاشة'}
                  </th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Status & Score' : 'الحالة والنتيجة'}
                  </th>
                  <th className="py-2.5 px-3 text-start font-semibold">
                    {isEn ? 'Reset' : 'إعادة تعيين'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200">
                {filteredRows.map(({ attempt, live }, idx) => {
                  const name =
                    attempt.studentName || attempt.userName || live?.userName || '—';
                  const phone =
                    attempt.studentPhone || live?.studentPhone || '';
                  const exited =
                    attempt.status === 'locked' ||
                    attempt.status === 'permanently_closed' ||
                    Boolean(live?.leftPlatform);
                  const fsOn =
                    !exited &&
                    Boolean(live?.fullscreenActive ?? attempt.fullscreenActive);
                  const enteredText = attempt.startedAtMs
                    ? new Date(attempt.startedAtMs).toLocaleString(
                        isEn ? 'en-US' : 'ar-EG',
                        {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        }
                      )
                    : '—';
                  const isBusyRow = busyAttemptId === attempt.id;
                  return (
                    <tr key={attempt.id} className="hover:bg-[#FAF7F2]/60">
                      <td className="py-2.5 px-3 tabular-nums text-stone-500">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-3">
                        <p className="font-semibold text-[#1C1917]">{name}</p>
                        <p className="text-[10px] text-stone-500" dir="ltr">
                          {attempt.userEmail}
                        </p>
                      </td>
                      <td className="py-2.5 px-3">
                        {phone ? (
                          <a
                            href={`tel:${phone.replace(/\s+/g, '')}`}
                            dir="ltr"
                            className="inline-flex items-center gap-1 font-semibold text-[#1C1917] tabular-nums hover:text-[#9A6B2F]"
                          >
                            <Phone className="w-3 h-3 text-[#9A6B2F]" />
                            <span>{phone}</span>
                          </a>
                        ) : (
                          <span className="text-stone-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-stone-700">
                        {attempt.bookTitle}
                      </td>
                      <td className="py-2.5 px-3 text-stone-600 tabular-nums whitespace-nowrap">
                        {enteredText}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {attempt.status === 'submitted' ? (
                          <span className="text-emerald-800 font-semibold">
                            {isEn ? 'Inside (Done)' : 'داخل المنصة (أتم)'}
                          </span>
                        ) : exited ? (
                          <span className="text-red-800 font-semibold">
                            {isEn ? 'Exited Platform!' : 'خرج من المنصة!'}
                          </span>
                        ) : fsOn ? (
                          <span className="text-emerald-800 font-semibold">
                            {isEn ? 'Inside · FullScreen' : 'داخل · ملء الشاشة'}
                          </span>
                        ) : (
                          <span className="text-amber-700 font-medium">
                            {isEn ? 'Inside · No Fullscreen' : 'داخل · بدون ملء الشاشة'}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            attempt.status === 'locked' ||
                            attempt.status === 'permanently_closed'
                              ? 'text-red-800'
                              : attempt.status === 'submitted'
                                ? 'text-emerald-800'
                                : 'text-[#9A6B2F]'
                          }`}
                        >
                          {translateAttemptStatus(attempt.status, lang)}
                        </span>
                        {attempt.status === 'submitted' && (
                          <span className="block text-[11px] text-stone-600 tabular-nums">
                            {attempt.correctCount}/{attempt.totalQuestions} (
                            +{attempt.coinsEarned} {isEn ? 'Coins' : 'كوين'})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isBusyRow}
                          onClick={() => handleDeleteAttempt(attempt)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-stone-300 bg-white text-[#1C1917] hover:border-red-400 hover:text-red-800 disabled:opacity-50 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${isBusyRow ? 'animate-spin' : ''}`} />
                          <span>{isEn ? 'Reset' : 'إعادة تعيين'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : wallets.length === 0 ? (
        <div className="py-10 text-center text-sm text-stone-500">
          {isEn
            ? 'No members have earned contest coins yet.'
            : 'لم يربح أي عضو كوينز من المسابقات حتى الآن.'}
        </div>
      ) : (
        <div className="divide-y divide-stone-200 border border-stone-200">
          {[...wallets]
            .sort((a, b) => b.totalCoins - a.totalCoins)
            .map((w, idx) => (
              <div
                key={w.uid}
                className="p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3">
                  <span className="text-xs font-semibold text-[#9A6B2F] tabular-nums w-6">
                    #{idx + 1}
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-[#1C1917]">
                      {w.displayName}
                    </p>
                    {w.studentPhone && (
                      <p
                        className="text-[11px] text-stone-600 tabular-nums flex items-center gap-1"
                        dir="ltr"
                      >
                        <Phone className="w-3 h-3 text-[#9A6B2F]" />
                        <span>{w.studentPhone}</span>
                      </p>
                    )}
                    <p className="text-[11px] text-stone-500 tabular-nums">
                      {isEn
                        ? `Updated: ${formatLocalizedDateTime(w.updatedAt, lang)}`
                        : `آخر تحديث: ${formatLocalizedDateTime(w.updatedAt, lang)}`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-5 text-xs tabular-nums">
                  <span className="text-stone-600">
                    {isEn
                      ? `Exams: ${w.examsCompleted}`
                      : `المسابقات: ${w.examsCompleted}`}
                  </span>
                  <span className="text-stone-600">
                    {isEn
                      ? `Correct Answers: ${w.totalCorrectAnswers}`
                      : `الإجابات الصح: ${w.totalCorrectAnswers}`}
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#9A6B2F] text-sm">
                    <Coins className="w-4 h-4" />
                    <span>
                      {isEn ? `${w.totalCoins} Coins` : `${w.totalCoins} كوين`}
                    </span>
                  </span>
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Expanded Live Screen Viewer Modal */}
      {focusedRow && (
        <div
          dir={dir}
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
        >
          <div className="bg-[#FAF7F2] border border-stone-300 w-full max-w-6xl shadow-2xl overflow-hidden flex flex-col max-h-[94vh]">
            <div className="px-5 py-3.5 bg-white border-b border-stone-200 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-[#1C1917] flex flex-wrap items-center gap-2">
                  <span>
                    {focusedRow.attempt.studentName ||
                      focusedRow.attempt.userName}{' '}
                    · {focusedRow.attempt.bookTitle}
                  </span>
                  {(focusedRow.attempt.studentPhone ||
                    focusedRow.live?.studentPhone) && (
                    <span
                      dir="ltr"
                      className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#FAF7F2] border border-stone-300 text-xs font-semibold tabular-nums text-[#1C1917]"
                    >
                      <Phone className="w-3 h-3 text-[#9A6B2F]" />
                      <span>
                        {focusedRow.attempt.studentPhone ||
                          focusedRow.live?.studentPhone}
                      </span>
                    </span>
                  )}
                </p>
                <p className="text-xs text-stone-500 flex items-center gap-2">
                  <span>
                    {translateAttemptStatus(focusedRow.attempt.status, lang)}
                  </span>
                  {focusedRow.live?.connected &&
                    focusedRow.live?.frameSource === 'display' && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold ${
                          focusedRow.attempt.status === 'locked'
                            ? 'bg-red-100 text-red-900'
                            : 'bg-emerald-100 text-emerald-900'
                        }`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                        <span>
                          {focusedRow.attempt.status === 'locked'
                            ? isEn
                              ? 'Live post-exit screen stream active'
                              : 'يبث شاشته مباشرة حتى بعد الخروج'
                            : isEn
                              ? 'Full screen share live'
                              : 'بث مباشر للشاشة الكاملة'}
                        </span>
                      </span>
                    )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(focusedRow.attempt.status === 'locked' ||
                  focusedRow.attempt.status === 'permanently_closed') && (
                  <button
                    type="button"
                    disabled={busyAttemptId === focusedRow.attempt.id}
                    onClick={() => handleAllowReentry(focusedRow.attempt)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-800 text-white text-xs font-medium hover:bg-emerald-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {isEn ? 'Allow Re-entry' : 'السماح بالدخول مجدداً'}
                    </span>
                  </button>
                )}
                {focusedRow.attempt.status === 'in_progress' && (
                  <button
                    type="button"
                    disabled={busyAttemptId === focusedRow.attempt.id}
                    onClick={() => handleForceLock(focusedRow.attempt)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-800 text-white text-xs font-medium hover:bg-red-900 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>{isEn ? 'Lock Exam' : 'إغلاق الامتحان'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyAttemptId === focusedRow.attempt.id}
                  onClick={() => handleDeleteAttempt(focusedRow.attempt)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-stone-300 bg-white text-[#1C1917] text-xs font-medium hover:border-red-400 hover:text-red-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAttemptId === focusedRow.attempt.id ? 'animate-spin' : ''}`} />
                  <span>{isEn ? 'Reset Exam' : 'إعادة تعيين'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSnapshotUrl(null);
                    setFocusedAttemptId(null);
                  }}
                  className="p-1.5 text-stone-500 hover:text-[#1C1917] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {actionError && (
              <div
                role="alert"
                className="px-5 py-2.5 bg-red-50 border-b border-red-200 text-xs text-red-900 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="font-medium">{actionError}</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={retryingAction}
                    onClick={() => void handleRetryLastProctorAction()}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 border border-red-300 bg-white text-red-900 hover:bg-red-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3 h-3 ${retryingAction ? 'animate-spin' : ''}`} />
                    <span>{isEn ? 'Retry' : 'إعادة المحاولة'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      lastFailedActionRef.current = null;
                      setActionError(null);
                    }}
                    className="text-red-800 hover:underline cursor-pointer whitespace-nowrap"
                  >
                    {isEn ? 'Dismiss' : 'إغلاق'}
                  </button>
                </div>
              </div>
            )}

            <div className="p-4 sm:p-5 bg-[#EAE3D7] flex-1 flex flex-col items-center justify-center overflow-auto gap-3">
              {focusedRow.live?.frameSource === 'display' &&
                focusedRow.live?.latestFrameDataUrl && (
                  <div className="w-full flex items-center justify-between gap-2 flex-wrap">
                    {selectedSnapshotUrl ? (
                      <button
                        type="button"
                        onClick={() => setSelectedSnapshotUrl(null)}
                        className="px-3 py-1 bg-[#1C1917] text-white text-xs font-medium cursor-pointer"
                      >
                        {isEn
                          ? 'Back to Live Feed'
                          : 'العودة إلى البث المباشر الآن'}
                      </button>
                    ) : (
                      <span />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSnapshotUrl(null);
                        setPreferDeviceCapture((prev) => !prev);
                      }}
                      className="px-3 py-1 bg-white border border-stone-300 text-xs font-medium text-[#1C1917] hover:border-[#9A6B2F] cursor-pointer"
                    >
                      {preferDeviceCapture
                        ? isEn
                          ? 'Switch to Live Questions Screen'
                          : 'التبديل إلى شاشة الأسئلة والإجابات المباشرة'
                        : isEn
                          ? 'Switch to Device Screen Share'
                          : 'التبديل إلى مشاركة شاشة الجهاز'}
                    </button>
                  </div>
                )}

              {selectedSnapshotUrl ? (
                <img
                  src={selectedSnapshotUrl}
                  alt="Captured violation screen snapshot"
                  className="max-w-full max-h-[70vh] object-contain border border-red-400 bg-white shadow-md"
                />
              ) : focusedRow.live?.frameSource === 'display' &&
                focusedRow.live?.latestFrameDataUrl &&
                preferDeviceCapture ? (
                <img
                  src={focusedRow.live.latestFrameDataUrl}
                  alt={`${focusedRow.attempt.userName} live view`}
                  className="max-w-full max-h-[72vh] object-contain border border-stone-300 bg-white shadow-md"
                />
              ) : (
                <div className="w-full max-w-2xl border-2 border-[#1C1917] shadow-lg overflow-hidden">
                  <LiveExamineeScreenMirror
                    attempt={focusedRow.attempt}
                    exam={examsByBookId[focusedRow.attempt.bookId]}
                    live={focusedRow.live}
                    expanded
                    isEn={isEn}
                  />
                </div>
              )}

              {/* Post-Exit Screen Captures Strip */}
              {(postExitSnapshots[focusedRow.attempt.id]?.length || 0) > 0 && (
                <div className="w-full bg-white border border-stone-300 p-3 space-y-2">
                  <p className="text-[11px] font-semibold text-red-900">
                    {isEn
                      ? 'Captured Screens After Exiting Platform (Click to Inspect):'
                      : 'لقطات مسجّلة لشاشة الطالب بعد الخروج من المنصة (اضغط للتكبير):'}
                  </p>
                  <div className="flex items-center gap-2 overflow-x-auto pb-1">
                    {postExitSnapshots[focusedRow.attempt.id].map((snap, i) => (
                      <button
                        key={`${snap.atMs}-${i}`}
                        type="button"
                        onClick={() =>
                          setSelectedSnapshotUrl(snap.frameDataUrl)
                        }
                        className={`shrink-0 border overflow-hidden cursor-pointer ${
                          selectedSnapshotUrl === snap.frameDataUrl
                            ? 'border-red-700 ring-2 ring-red-600/30'
                            : 'border-stone-300 hover:border-[#9A6B2F]'
                        }`}
                      >
                        <img
                          src={snap.frameDataUrl}
                          alt={`Exit capture ${i + 1}`}
                          className="w-28 h-16 object-cover bg-stone-100"
                        />
                        <span className="block text-[9px] text-stone-600 px-1 py-0.5 tabular-nums bg-[#FAF7F2]">
                          {new Date(snap.atMs).toLocaleTimeString()}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
