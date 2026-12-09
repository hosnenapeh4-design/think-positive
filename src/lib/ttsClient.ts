export type TtsVoiceName = 'Kore' | 'Zephyr' | 'Fenrir' | 'Charon' | 'Puck';

export interface SpeechAudioRequest {
  text?: string;
  imageBase64?: string;
  voiceName?: TtsVoiceName;
  signal?: AbortSignal;
}

export interface SpeechAudioResult {
  audioUrl: string;
  readText: string;
  revoke: () => void;
}

function decodeBase64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'audio/wav' });
}

export async function requestSpeechAudio({
  text,
  imageBase64,
  voiceName = 'Kore',
  signal,
}: SpeechAudioRequest): Promise<SpeechAudioResult> {
  const res = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      text: text?.trim() || '',
      imageBase64: imageBase64 || undefined,
      voiceName,
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    audioBase64?: string;
    mimeType?: string;
    readText?: string;
    error?: string;
  } | null;

  if (!res.ok) {
    throw new Error(
      payload?.error || 'تعذر تحويل النص المحدد إلى قراءة صوتية.'
    );
  }

  if (!payload?.audioBase64) {
    throw new Error('لم يصل ملف الصوت من الخادم.');
  }

  const blob = decodeBase64ToBlob(
    payload.audioBase64,
    payload.mimeType || 'audio/wav'
  );
  const audioUrl = URL.createObjectURL(blob);

  return {
    audioUrl,
    readText: payload.readText || text || '',
    revoke: () => {
      try {
        URL.revokeObjectURL(audioUrl);
      } catch {
        // Ignore cleanup errors
      }
    },
  };
}

// ---------- Browser Speech Synthesis Fallback (Always Available Offline/Quota-Safe) ----------

export function isBrowserSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function splitTextForSpeech(text: string, maxChunkLen = 220): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const rawSentences = clean.split(/(?<=[.!?؟،؛\n])\s+/);
  const chunks: string[] = [];
  let buffer = '';

  for (const part of rawSentences) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxChunkLen) {
      if (buffer) {
        chunks.push(buffer);
        buffer = '';
      }
      const words = trimmed.split(' ');
      let current = '';
      for (const word of words) {
        if ((current + ' ' + word).trim().length > maxChunkLen && current) {
          chunks.push(current.trim());
          current = word;
        } else {
          current = (current + ' ' + word).trim();
        }
      }
      if (current) chunks.push(current.trim());
      continue;
    }

    if ((buffer + ' ' + trimmed).trim().length > maxChunkLen && buffer) {
      chunks.push(buffer.trim());
      buffer = trimmed;
    } else {
      buffer = (buffer + ' ' + trimmed).trim();
    }
  }
  if (buffer) chunks.push(buffer.trim());
  return chunks;
}

function detectSpeechLanguage(text: string): 'ar-EG' | 'en-US' {
  const arabicMatches = text.match(/[\u0600-\u06FF]/g);
  const latinMatches = text.match(/[A-Za-z]/g);
  const arCount = arabicMatches ? arabicMatches.length : 0;
  const enCount = latinMatches ? latinMatches.length : 0;
  return arCount >= enCount ? 'ar-EG' : 'en-US';
}

function pickVoiceForLang(langCode: 'ar-EG' | 'en-US'): SpeechSynthesisVoice | null {
  if (!isBrowserSpeechSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;
  const prefix = langCode.startsWith('ar') ? 'ar' : 'en';
  const exact = voices.find((v) =>
    v.lang.toLowerCase().startsWith(langCode.toLowerCase())
  );
  if (exact) return exact;
  return (
    voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
    null
  );
}

let activeSpeechToken = 0;

export function stopBrowserSpeech(): void {
  activeSpeechToken += 1;
  if (!isBrowserSpeechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}

export function pauseBrowserSpeech(): void {
  if (!isBrowserSpeechSupported()) return;
  try {
    if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
      window.speechSynthesis.pause();
    }
  } catch {
    // Ignore
  }
}

export function resumeBrowserSpeech(): void {
  if (!isBrowserSpeechSupported()) return;
  try {
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
  } catch {
    // Ignore
  }
}

export function speakWithBrowserSpeech(opts: {
  text: string;
  rate?: number;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (reason: string) => void;
}): boolean {
  if (!isBrowserSpeechSupported()) return false;
  const chunks = splitTextForSpeech(opts.text);
  if (chunks.length === 0) return false;

  stopBrowserSpeech();
  const token = activeSpeechToken;
  const targetLang = detectSpeechLanguage(opts.text);
  const voice = pickVoiceForLang(targetLang);
  const rate = Math.max(0.7, Math.min(1.5, opts.rate ?? 1));

  let index = 0;
  let started = false;

  const speakNext = () => {
    if (token !== activeSpeechToken) return;
    if (index >= chunks.length) {
      opts.onEnd?.();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(chunks[index]);
    utterance.lang = voice?.lang || targetLang;
    if (voice) utterance.voice = voice;
    utterance.rate = rate;

    utterance.onstart = () => {
      if (token !== activeSpeechToken) return;
      if (!started) {
        started = true;
        opts.onStart?.();
      }
    };

    utterance.onend = () => {
      if (token !== activeSpeechToken) return;
      index += 1;
      speakNext();
    };

    utterance.onerror = (ev) => {
      if (token !== activeSpeechToken) return;
      if (ev.error === 'interrupted' || ev.error === 'canceled') return;
      opts.onError?.(
        ev.error || 'تعذر تشغيل القراءة الصوتية عبر المتصفح.'
      );
    };

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      opts.onError?.('تعذر تشغيل الصوت عبر الجهاز.');
    }
  };

  // Trigger Chrome voice list load if empty, then speak immediately
  try {
    window.speechSynthesis.getVoices();
  } catch {
    // Ignore
  }
  speakNext();
  return true;
}
