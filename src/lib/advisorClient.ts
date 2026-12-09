import type { AdvisorIntent } from '../types';

export interface AdvisorBookContext {
  title: string;
  author: string;
  category?: string;
  strengthScore?: number;
  summary?: string;
}

export interface PageContextPayload {
  pageNumber: number;
  totalPages: number;
  pageText?: string;
  pageImageBase64?: string;
}

export interface AdvisorRequestPayload {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  selectedBook: AdvisorBookContext | null;
  libraryBooks: AdvisorBookContext[];
  pageContext?: PageContextPayload | null;
  intent: AdvisorIntent;
  language?: 'ar' | 'en';
}

async function fetchJsonFallback(
  payload: AdvisorRequestPayload,
  signal?: AbortSignal
): Promise<string> {
  const res = await fetch('/api/advisor', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    signal,
    body: JSON.stringify({ ...payload, stream: false }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => null);
    throw new Error(errData?.error || 'تعذر الحصول على رد من المستشار الفكري.');
  }

  const data = (await res.json()) as { text?: string; error?: string };
  if (data.error) throw new Error(data.error);
  if (!data.text || !data.text.trim()) {
    throw new Error('لم يصل نص من المستشار الفكري. يرجى المحاولة مجدداً.');
  }
  return data.text;
}

function processSseBlock(
  block: string,
  onDelta: (delta: string) => void
): { receivedAnyText: boolean } {
  let receivedAnyText = false;
  const lines = block.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(':')) continue;
    if (!trimmed.startsWith('data:')) continue;
    const jsonPart = trimmed.slice(5).trim();
    if (!jsonPart || jsonPart === '[DONE]') continue;

    let parsed: { text?: string; done?: boolean; error?: string };
    try {
      parsed = JSON.parse(jsonPart) as {
        text?: string;
        done?: boolean;
        error?: string;
      };
    } catch {
      continue;
    }

    if (parsed.error) {
      const serverErr = new Error(parsed.error) as Error & {
        isServerReported?: boolean;
      };
      serverErr.isServerReported = true;
      throw serverErr;
    }
    if (parsed.text) {
      receivedAnyText = true;
      onDelta(parsed.text);
    }
  }

  return { receivedAnyText };
}

export async function requestAdvisorStream(
  payload: AdvisorRequestPayload,
  onUpdate: (fullText: string) => void,
  signal?: AbortSignal
): Promise<string> {
  let fullText = '';

  try {
    const response = await fetch('/api/advisor', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      signal,
      body: JSON.stringify({ ...payload, stream: true }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => null);
      const err = new Error(
        errData?.error || 'تعذر الحصول على رد من المستشار الفكري.'
      ) as Error & { isServerReported?: boolean };
      err.isServerReported = true;
      throw err;
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await response.json()) as { text?: string; error?: string };
      if (data.error) {
        const err = new Error(data.error) as Error & {
          isServerReported?: boolean;
        };
        err.isServerReported = true;
        throw err;
      }
      if (data.text) {
        onUpdate(data.text);
        return data.text;
      }
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const fallbackText = await fetchJsonFallback(payload, signal);
      onUpdate(fallbackText);
      return fallbackText;
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';

      for (const block of blocks) {
        const { receivedAnyText } = processSseBlock(block, (delta) => {
          fullText += delta;
        });
        if (receivedAnyText) {
          onUpdate(fullText);
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const { receivedAnyText } = processSseBlock(buffer, (delta) => {
        fullText += delta;
      });
      if (receivedAnyText) {
        onUpdate(fullText);
      }
    }

    if (!fullText.trim()) {
      const fallbackText = await fetchJsonFallback(payload, signal);
      onUpdate(fallbackText);
      return fallbackText;
    }

    return fullText;
  } catch (streamErr) {
    if (
      signal?.aborted ||
      (streamErr instanceof DOMException && streamErr.name === 'AbortError')
    ) {
      throw streamErr;
    }

    if ((streamErr as { isServerReported?: boolean })?.isServerReported) {
      throw streamErr;
    }

    if (fullText.trim().length > 0) {
      return fullText;
    }

    try {
      const fallbackText = await fetchJsonFallback(payload, signal);
      onUpdate(fallbackText);
      return fallbackText;
    } catch (fallbackErr) {
      if (fallbackErr instanceof Error) throw fallbackErr;
      if (streamErr instanceof Error) throw streamErr;
      throw new Error('حدث خطأ أثناء الاتصال بالمستشار الفكري.');
    }
  }
}
