import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, type WebSocket } from 'ws';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PDF_STORAGE_DIR = path.resolve(__dirname, 'uploads/pdfs');
const COVER_STORAGE_DIR = path.resolve(__dirname, 'uploads/covers');
const SAFE_PDF_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const ADMIN_EMAIL = 'hosnenapeh4@gmail.com';

let FIREBASE_WEB_API_KEY = '';
try {
  const fbCfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(fbCfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(fbCfgPath, 'utf-8')) as { apiKey?: string };
    FIREBASE_WEB_API_KEY = parsed.apiKey || '';
  }
} catch {
  FIREBASE_WEB_API_KEY = '';
}

fs.mkdirSync(PDF_STORAGE_DIR, { recursive: true });
fs.mkdirSync(COVER_STORAGE_DIR, { recursive: true });

const COVER_EXTENSIONS: Array<{ ext: 'jpg' | 'png' | 'webp'; mime: string }> = [
  { ext: 'jpg', mime: 'image/jpeg' },
  { ext: 'png', mime: 'image/png' },
  { ext: 'webp', mime: 'image/webp' },
];

function detectImageType(buf: Buffer): { ext: 'jpg' | 'png' | 'webp'; mime: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

function resolveInsideDir(baseDir: string, fileName: string): string | null {
  const resolved = path.resolve(baseDir, fileName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

async function verifyFirebaseIdToken(
  token: string
): Promise<VerifiedFirebaseUser | null> {
  if (!token || !FIREBASE_WEB_API_KEY) return null;
  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
      }
    );
    if (!verifyRes.ok) return null;
    const data = (await verifyRes.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        displayName?: string;
        emailVerified?: boolean;
      }>;
    };
    const userRecord = data.users?.[0];
    if (!userRecord || !userRecord.localId || !userRecord.email) return null;
    const email = userRecord.email;
    const emailVerified = userRecord.emailVerified === true;
    return {
      uid: userRecord.localId,
      email,
      displayName: userRecord.displayName || email.split('@')[0] || 'Reader',
      emailVerified,
      isAdmin: emailVerified && email.toLowerCase() === ADMIN_EMAIL,
    };
  } catch {
    return null;
  }
}

async function requireAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'يجب تسجيل الدخول بحساب المشرف لإجراء التعديلات.' });
    return;
  }
  if (!FIREBASE_WEB_API_KEY) {
    res.status(500).json({ error: 'إعدادات التحقق غير مكتملة على الخادم.' });
    return;
  }

  const verified = await verifyFirebaseIdToken(token);
  if (!verified) {
    res.status(401).json({ error: 'جلسة الدخول غير صالحة أو منتهية.' });
    return;
  }
  if (!verified.isAdmin) {
    res.status(403).json({ error: 'هذا الإجراء متاح للمشرف فقط.' });
    return;
  }
  next();
}

interface ChatMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

interface BookContextInput {
  title: string;
  author: string;
  category?: string;
  strengthScore?: number;
  summary?: string;
}

interface PageContextInput {
  pageNumber?: number;
  totalPages?: number;
  pageText?: string;
  pageImageBase64?: string;
}

interface AdvisorRequestBody {
  messages?: ChatMessageInput[];
  selectedBook?: BookContextInput | null;
  libraryBooks?: BookContextInput[];
  pageContext?: PageContextInput | null;
  intent?: 'explain' | 'recommend' | 'apply' | 'general';
  language?: 'ar' | 'en';
  stream?: boolean;
}

function parseSafePageImage(
  raw: unknown
): { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let mimeType: 'image/jpeg' | 'image/png' | 'image/webp' = 'image/jpeg';
  let base64Body = raw.trim();

  const dataUrlMatch = base64Body.match(
    /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i
  );
  if (dataUrlMatch) {
    const rawMime = dataUrlMatch[1].toLowerCase();
    mimeType =
      rawMime === 'image/png'
        ? 'image/png'
        : rawMime === 'image/webp'
          ? 'image/webp'
          : 'image/jpeg';
    base64Body = dataUrlMatch[2].replace(/[\r\n\s]/g, '');
  } else {
    base64Body = base64Body.replace(/[\r\n\s]/g, '');
    if (!/^[A-Za-z0-9+/=]+$/.test(base64Body)) return null;
  }

  // Cap single page image at ~2.5 MB encoded (~1.8 MB binary)
  if (base64Body.length < 100 || base64Body.length > 2_600_000) {
    return null;
  }
  return { mimeType, data: base64Body };
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// speechMetadata and speechConfig require v1beta on @google/genai >= 3.0.0
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const PRIMARY_ADVISOR_MODEL = 'gemini-4-hydrogen';
const FALLBACK_ADVISOR_MODEL = 'gemini-3.1-flash-lite';
let primaryAdvisorCooldownUntil = 0;

function isQuotaOrRateLimitError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || '');
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('Quota exceeded') ||
    msg.includes('rate limit')
  );
}

function formatGeminiError(error: unknown, contextLabel: string): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  if (isQuotaOrRateLimitError(raw)) {
    return 'تم استهلاك الحد اليومي المجاني لطلبات الذكاء الاصطناعي مؤقتاً. يمكنك المحاولة بعد قليل أو تفعيل مفتاح مدفوع من إعدادات Secrets لزيادة الحصة.';
  }
  if (
    raw.includes('API_KEY_INVALID') ||
    raw.includes('PERMISSION_DENIED') ||
    raw.includes('403')
  ) {
    return 'تعذر التحقق من صلاحية مفتاح Gemini API. يُرجى مراجعة المفتاح في إعدادات Secrets.';
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return 'الخدمة المطلوبة غير متوفرة حالياً، يرجى المحاولة مرة أخرى.';
  }
  const cleanMsg = raw.replace(/\{[\s\S]*\}/g, '').trim();
  return cleanMsg
    ? `${contextLabel}: ${cleanMsg.slice(0, 180)}`
    : `${contextLabel}. يرجى المحاولة مجدداً.`;
}

function getAdvisorModelsToTry(): string[] {
  if (Date.now() < primaryAdvisorCooldownUntil) {
    return [FALLBACK_ADVISOR_MODEL];
  }
  return [PRIMARY_ADVISOR_MODEL, FALLBACK_ADVISOR_MODEL];
}

function buildSystemInstruction(
  selectedBook: BookContextInput | null | undefined,
  libraryBooks: BookContextInput[],
  intent: string | undefined,
  hasPageContext: boolean,
  language: 'ar' | 'en' = 'ar'
): string {
  const isEn = language === 'en';
  const librarySummary =
    libraryBooks.length > 0
      ? libraryBooks
          .slice(0, 15)
          .map(
            (b, idx) =>
              `${idx + 1}. «${b.title}» — ${b.author} (${b.category || (isEn ? 'General' : 'عام')} | ${isEn ? 'Score' : 'قوة'}: ${b.strengthScore ?? 80}/100)`
          )
          .join('\n')
      : isEn
        ? 'No additional books added yet.'
        : 'لا توجد كتب أخرى مضافة بعد.';

  const activeBookBlock = selectedBook
    ? `\nCurrent Book: «${selectedBook.title}» by ${selectedBook.author} (Category: ${selectedBook.category || 'Positive Thinking'} | Impact Score: ${selectedBook.strengthScore ?? 'N/A'}/100).${selectedBook.summary ? `\nSummary: ${selectedBook.summary.slice(0, 400)}` : ''}`
    : '';

  if (isEn) {
    const pageRuleEn = hasPageContext
      ? `\nAttached Book Page Reading Rules (Mandatory):
- The reader attached the actual book page image and/or extracted text. Read the words visible on this page carefully first.
- Do NOT invent generic commentary or guess unprinted content; ground your explanation directly in the sentences and ideas present on this page, referencing short exact phrases to prove you are explaining this exact page.
- Unpack the page ideas in clear, fluent English, explaining what difficult ideas mean, how they connect, and the practical takeaway.
- If the page is a cover, table of contents, blank, or unclear, state that plainly and describe only what appears.`
      : '';

    const intentEn =
      intent === 'explain'
        ? `\nExplanation Focus:
- When the user shares a passage, never merely paraphrase it or repeat generic motivational clichés.
- Explain: (1) the precise underlying meaning in clear direct language, (2) why the author makes this point and how it works psychologically or practically, (3) one concrete, specific example or application for this exact idea.`
        : intent === 'recommend'
          ? `\nRecommendation Focus:
- Recommend 2 to 3 deeper, stronger books scientifically or philosophically beyond the current library (avoid repeating current titles except for contrast), naming each author and what each book uniquely adds.`
          : intent === 'apply'
            ? `\nApplication Focus:
- Turn the idea into precise daily steps and a realistic everyday scenario rather than vague advice.`
            : '';

    return `You are an accomplished reading and intellectual analysis advisor on the "Think Positive" platform, specializing in positive psychology, practical philosophy, and mindful awareness.

Professional Response Principles:
- Get straight to the core idea immediately without filler introductions or repetitive flattery.
- Stay strictly anchored to the passage or page sent by the reader: unpack the real meaning and internal logic of the idea instead of repeating canned platitudes.
- Adapt structure to the question: concise direct answers for brief questions, and organized responses with clear headings (###) and short bullets (-) for long passages or full pages.
- Respond in clear, articulate, natural English (unless the user explicitly asks for another language). You can fluently read and interpret Arabic or English book pages.
- Never mention technical details about AI models or the underlying software stack.
${activeBookBlock}
${pageRuleEn}
${intentEn}

Current Library Books (for comparison and recommendations):
${librarySummary}`;
  }

  const pageReadingRule = hasPageContext
    ? `\nقواعد قراءة صفحة الكتاب المرفقة (إلزامية):
- أرفق القارئ لك صورة الصفحة الفعلية و/أو نصها المستخرج من الكتاب. اقرأ الكلام المكتوب في الصفحة نفسها بدقة أولاً.
- لا تؤلّف كلاماً عاماً من عندك ولا تخمّن محتوىً غير موجود في الصفحة؛ استند مباشرة إلى الجمل والأفكار الظاهرة أمامك واذكر منها عبارات قصيرة دقيقة لتوضح أنك تشرح هذه الصفحة تحديداً.
- فكّك أفكار الصفحة بلغة عربية واضحة، واكشف المقصود الحقيقي وراء كل فكرة صعبة، وكيف ترتبط ببعضها، وما الخلاصة العملية منها.
- إذا كانت الصفحة عبارة عن غلاف أو فهرس أو صفحة فارغة أو غير واضحة، صرّح بذلك بوضوح واذكر ما يظهر فيها فقط.`
    : '';

  const intentFocus =
    intent === 'explain'
      ? `\nتوجيه الشرح:
- إذا أرسل المستخدم فقرة أو نصاً، لا تُعد صياغة كلامه بشكل سطحي ولا تكرر جملاً تحفيزية جاهزة.
- اشرح: (1) المعنى الحقيقي والدقيق للنص بلغة بسيطة ومباشرة، (2) لماذا يقصد الكاتب ذلك وكيف يعمل ذهنياً أو واقعياً، (3) مثال ملموس أو تطبيق محدد يخص هذه الفكرة وحدها.`
      : intent === 'recommend'
        ? `\nتوجيه الترشيح:
- رشّح ٢ إلى ٣ كتب أعمق وأقوى علمياً أو فلسفياً من الكتب الموجودة في المكتبة الحالية (تجنب تكرار عناوين المكتبة إلا للمقارنة)، واذكر المؤلف وما يضيفه كل كتاب تحديداً.`
        : intent === 'apply'
          ? `\nتوجيه التطبيق:
- حوّل الفكرة المطروحة إلى خطوات عملية دقيقة وموقف يومي واقعي بعيداً عن النصائح الإنشائية العامة.`
          : '';

  return `أنت مستشار قراءة وتحليل فكري متمرّس في منصة «Think Positive»، متخصص في علم النفس الإيجابي، الفلسفة العملية، والوعي الذهني.

مبادئ الإجابة الاحترافية:
- ادخل في صلب الفكرة فوراً دون مقدمات إنشائية أو مجاملات مكررة.
- التزم التزاماً صارماً بالنص أو الصفحة التي يرسلها القارئ: اشرح المعنى الحقيقي والمنطق الداخلي للفكرة نفسها بدلاً من الإنشائيات العامة أو العبارات المكررة.
- اجعل أسلوبك مرناً ومتنوعاً حسب السؤال: إجابة مركّزة ومباشرة للأسئلة القصيرة، وشرح منظّم بعناوين واضحة (###) ونقاط قصيرة (-) للنصوص الطويلة والصفحات.
- اكتب بلغة عربية واضحة، سليمة، سلسة ومباشرة يفهمها القارئ فوراً دون تعقيد مصطنع.
- لا تذكر أي تفاصيل تقنية عن نموذج الذكاء الاصطناعي أو المنصة البرمجية.
${activeBookBlock}
${pageReadingRule}
${intentFocus}

كتب المكتبة الحالية (للمقارنة والترشيح عند الحاجة):
${librarySummary}`;
}

async function startServer() {
  const app = express();
  const defaultJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/advisor' || req.path === '/api/tts') return next();
    return defaultJsonParser(req, res, next);
  });

  const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
  if (fs.existsSync(path.join(pdfjsRoot, 'cmaps'))) {
    app.use('/pdfjs/cmaps', express.static(path.join(pdfjsRoot, 'cmaps')));
  }
  if (fs.existsSync(path.join(pdfjsRoot, 'standard_fonts'))) {
    app.use(
      '/pdfjs/standard_fonts',
      express.static(path.join(pdfjsRoot, 'standard_fonts'))
    );
  }
  if (fs.existsSync(path.join(pdfjsRoot, 'wasm'))) {
    app.use('/pdfjs/wasm', express.static(path.join(pdfjsRoot, 'wasm')));
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Chunked PDF upload endpoints (Admin only)
  app.post('/api/pdfs/upload/init', requireAdmin, (_req, res) => {
    const pdfId = `pdf_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const tmpPath = path.join(PDF_STORAGE_DIR, `${pdfId}.part`);
    fs.writeFileSync(tmpPath, Buffer.alloc(0));
    res.json({ pdfId });
  });

  app.post(
    '/api/pdfs/upload/chunk/:pdfId',
    requireAdmin,
    express.raw({
      type: ['application/octet-stream', 'application/pdf'],
      limit: '10mb',
    }),
    async (req, res) => {
      try {
        const { pdfId } = req.params;
        if (!SAFE_PDF_ID_RE.test(pdfId)) {
          res.status(400).json({ error: 'معرّف ملف غير صالح.' });
          return;
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          res.status(400).json({ error: 'جزء الملف فارغ.' });
          return;
        }
        const tmpPath = path.join(PDF_STORAGE_DIR, `${pdfId}.part`);
        if (!fs.existsSync(tmpPath)) {
          res.status(404).json({ error: 'جلسة الرفع غير موجودة.' });
          return;
        }
        await fs.promises.appendFile(tmpPath, req.body);
        res.json({ ok: true, bytesAppended: req.body.length });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر كتابة جزء من الملف.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.post('/api/pdfs/upload/complete/:pdfId', requireAdmin, async (req, res) => {
    try {
      const { pdfId } = req.params;
      if (!SAFE_PDF_ID_RE.test(pdfId)) {
        res.status(400).json({ error: 'معرّف ملف غير صالح.' });
        return;
      }
      const tmpPath = path.join(PDF_STORAGE_DIR, `${pdfId}.part`);
      const finalPath = path.join(PDF_STORAGE_DIR, `${pdfId}.pdf`);
      if (!fs.existsSync(tmpPath)) {
        res.status(404).json({ error: 'ملف الرفع غير مكتمل.' });
        return;
      }

      const fd = await fs.promises.open(tmpPath, 'r');
      const headerBuf = Buffer.alloc(5);
      await fd.read(headerBuf, 0, 5, 0);
      await fd.close();

      if (headerBuf.toString('ascii') !== '%PDF-') {
        await fs.promises.unlink(tmpPath).catch(() => undefined);
        res.status(400).json({ error: 'يرجى رفع ملف بصيغة PDF حقيقية.' });
        return;
      }

      await fs.promises.rename(tmpPath, finalPath);
      const stat = await fs.promises.stat(finalPath);
      res.json({ pdfId, sizeBytes: stat.size });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر إنهاء رفع الملف.';
      res.status(500).json({ error: msg });
    }
  });

  app.post(
    '/api/pdfs/upload',
    requireAdmin,
    express.raw({
      type: ['application/pdf', 'application/octet-stream'],
      limit: '100mb',
    }),
    async (req, res) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length < 8) {
          res.status(400).json({ error: 'ملف PDF غير صالح أو فارغ.' });
          return;
        }

        const header = req.body.subarray(0, 5).toString('ascii');
        if (header !== '%PDF-') {
          res.status(400).json({ error: 'يرجى رفع ملف بصيغة PDF حقيقية.' });
          return;
        }

        const pdfId = `pdf_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
        const destPath = path.join(PDF_STORAGE_DIR, `${pdfId}.pdf`);
        await fs.promises.writeFile(destPath, req.body);

        res.json({
          pdfId,
          sizeBytes: req.body.length,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر حفظ ملف PDF.';
        res.status(500).json({ error: msg });
      }
    }
  );

  // Public PDF read stream for all visitors
  app.get('/api/pdfs/:pdfId', (req, res) => {
    const { pdfId } = req.params;
    if (!SAFE_PDF_ID_RE.test(pdfId)) {
      res.status(400).json({ error: 'معرّف ملف غير صالح.' });
      return;
    }

    const filePath = path.join(PDF_STORAGE_DIR, `${pdfId}.pdf`);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'ملف الكتاب غير موجود على الخادم.' });
      return;
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(filePath);
  });

  app.delete('/api/pdfs/:pdfId', requireAdmin, async (req, res) => {
    const { pdfId } = req.params;
    if (!SAFE_PDF_ID_RE.test(pdfId)) {
      res.status(400).json({ error: 'معرّف ملف غير صالح.' });
      return;
    }

    const filePath = path.join(PDF_STORAGE_DIR, `${pdfId}.pdf`);
    try {
      if (fs.existsSync(filePath)) {
        await fs.promises.unlink(filePath);
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'تعذر حذف ملف PDF من الخادم.' });
    }
  });

  // Book cover image endpoints (Admin upload/delete, public read)
  app.post(
    '/api/covers/upload',
    requireAdmin,
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
      limit: '6mb',
    }),
    async (req, res) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length < 16) {
          res.status(400).json({ error: 'ملف الصورة غير صالح أو فارغ.' });
          return;
        }
        const detected = detectImageType(req.body);
        if (!detected) {
          res.status(400).json({
            error: 'يرجى رفع صورة بصيغة JPG أو PNG أو WebP صالحة.',
          });
          return;
        }

        const coverId = `cov_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
        const destPath = resolveInsideDir(
          COVER_STORAGE_DIR,
          `${coverId}.${detected.ext}`
        );
        if (!destPath) {
          res.status(400).json({ error: 'مسار غير صالح.' });
          return;
        }

        await fs.promises.writeFile(destPath, req.body);
        res.json({ coverId });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر حفظ صورة الغلاف.';
        res.status(500).json({ error: msg });
      }
    }
  );

  app.get('/api/covers/:coverId', (req, res) => {
    const { coverId } = req.params;
    if (!SAFE_PDF_ID_RE.test(coverId)) {
      res.status(400).json({ error: 'معرّف صورة غير صالح.' });
      return;
    }

    for (const candidate of COVER_EXTENSIONS) {
      const candidatePath = resolveInsideDir(
        COVER_STORAGE_DIR,
        `${coverId}.${candidate.ext}`
      );
      if (candidatePath && fs.existsSync(candidatePath)) {
        res.setHeader('Content-Type', candidate.mime);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.sendFile(candidatePath);
        return;
      }
    }

    res.status(404).json({ error: 'صورة الغلاف غير موجودة.' });
  });

  app.delete('/api/covers/:coverId', requireAdmin, async (req, res) => {
    const { coverId } = req.params;
    if (!SAFE_PDF_ID_RE.test(coverId)) {
      res.status(400).json({ error: 'معرّف صورة غير صالح.' });
      return;
    }

    try {
      for (const candidate of COVER_EXTENSIONS) {
        const candidatePath = resolveInsideDir(
          COVER_STORAGE_DIR,
          `${coverId}.${candidate.ext}`
        );
        if (candidatePath && fs.existsSync(candidatePath)) {
          await fs.promises.unlink(candidatePath);
        }
      }
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'تعذر حذف صورة الغلاف.' });
    }
  });

  app.post(
    '/api/advisor',
    express.json({ limit: '4mb' }),
    async (req, res) => {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'مفتاح Gemini API غير مهيأ على الخادم. يُرجى التحقق من إعدادات Secrets.',
        });
        return;
      }

      const body = (req.body || {}) as AdvisorRequestBody;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const libraryBooks = Array.isArray(body.libraryBooks)
        ? body.libraryBooks
        : [];
      const pageCtx =
        body.pageContext && typeof body.pageContext === 'object'
          ? body.pageContext
          : null;

      if (messages.length === 0) {
        res
          .status(400)
          .json({ error: 'يرجى كتابة نص أو سؤال لإرساله إلى المستشار.' });
        return;
      }

      const cleanedMessages = messages
        .slice(-10)
        .filter(
          (m) => m && typeof m.content === 'string' && m.content.trim().length > 0
        );

      const lastMessage = cleanedMessages[cleanedMessages.length - 1];
      if (!lastMessage || lastMessage.role !== 'user') {
        res.status(400).json({ error: 'محتوى الرسالة لا يمكن أن يكون فارغاً.' });
        return;
      }

      const safePageImage = parseSafePageImage(pageCtx?.pageImageBase64);
      const safePageText =
        typeof pageCtx?.pageText === 'string'
          ? pageCtx.pageText.trim().slice(0, 8000)
          : '';
      const safePageNum =
        typeof pageCtx?.pageNumber === 'number' && pageCtx.pageNumber > 0
          ? Math.round(pageCtx.pageNumber)
          : null;
      const safeTotalPages =
        typeof pageCtx?.totalPages === 'number' && pageCtx.totalPages > 0
          ? Math.round(pageCtx.totalPages)
          : null;
      const hasPageContext = Boolean(safePageImage || safePageText);

      const advisorLang: 'ar' | 'en' = body.language === 'en' ? 'en' : 'ar';

      const systemInstruction = buildSystemInstruction(
        body.selectedBook,
        libraryBooks,
        body.intent,
        hasPageContext,
        advisorLang
      );

      type ContentPart =
        | { text: string }
        | { inlineData: { mimeType: string; data: string } };

      const historyContents = cleanedMessages.map((m, idx) => {
        const isLast = idx === cleanedMessages.length - 1;
        if (!isLast || !hasPageContext) {
          return {
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content.trim().slice(0, 6000) }] as ContentPart[],
          };
        }

        const parts: ContentPart[] = [];
        if (safePageImage) {
          parts.push({ inlineData: safePageImage });
        }
        const pageHeader = safePageNum
          ? `[القارئ ينظر الآن إلى صفحة ${safePageNum}${safeTotalPages ? ` من ${safeTotalPages}` : ''} من كتاب «${body.selectedBook?.title || ''}»]`
          : `[محتوى الصفحة الحالية من كتاب «${body.selectedBook?.title || ''}»]`;

        const textBlock = safePageText
          ? `${pageHeader}\nالنص المستخرج من الصفحة:\n${safePageText}\n\nطلب القارئ:\n${m.content.trim().slice(0, 4000)}`
          : `${pageHeader}\n(اقرأ النص المكتوب داخل صورة الصفحة المرفقة بدقة)\n\nطلب القارئ:\n${m.content.trim().slice(0, 4000)}`;

        parts.push({ text: textBlock });
        return { role: 'user', parts };
      });

      const modelsToTry = getAdvisorModelsToTry();

      if (body.stream === false) {
        let lastError: unknown = null;
        for (const modelName of modelsToTry) {
          try {
            const result = await ai.models.generateContent({
              model: modelName,
              contents: historyContents,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            });
            res.json({ text: result.text || '' });
            return;
          } catch (error) {
            lastError = error;
            console.error(`Gemini advisor (${modelName}) non-stream error:`, error instanceof Error ? error.message : error);
            if (modelName === PRIMARY_ADVISOR_MODEL && isQuotaOrRateLimitError(error)) {
              primaryAdvisorCooldownUntil = Date.now() + 15 * 60 * 1000;
              continue;
            }
            if (isQuotaOrRateLimitError(error)) continue;
            break;
          }
        }
        res.status(502).json({
          error: formatGeminiError(lastError, 'حدث خطأ أثناء استشارة النموذج'),
        });
        return;
      }

      let clientDisconnected = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          clientDisconnected = true;
        }
      });

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      res.write(': connected\n\n');

      let sentAnyText = false;
      let lastStreamError: unknown = null;

      for (const modelName of modelsToTry) {
        if (clientDisconnected || res.writableEnded) break;
        try {
          const stream = await ai.models.generateContentStream({
            model: modelName,
            contents: historyContents,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          });

          for await (const chunk of stream) {
            if (clientDisconnected || res.writableEnded) break;
            const text = chunk.text;
            if (text) {
              sentAnyText = true;
              res.write(`data: ${JSON.stringify({ text })}\n\n`);
            }
          }

          if (sentAnyText) {
            if (!clientDisconnected && !res.writableEnded) {
              res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
              res.end();
            }
            return;
          }
        } catch (error) {
          lastStreamError = error;
          console.error(`Gemini advisor (${modelName}) stream error:`, error instanceof Error ? error.message : error);
          if (modelName === PRIMARY_ADVISOR_MODEL && isQuotaOrRateLimitError(error)) {
            primaryAdvisorCooldownUntil = Date.now() + 15 * 60 * 1000;
          }
          if (!sentAnyText && !clientDisconnected && !res.writableEnded) {
            continue;
          }
          break;
        }
      }

      if (!clientDisconnected && !res.writableEnded) {
        if (sentAnyText) {
          res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        } else {
          res.write(
            `data: ${JSON.stringify({
              error: formatGeminiError(lastStreamError, 'حدث خطأ أثناء استشارة النموذج'),
            })}\n\n`
          );
        }
        res.end();
      }
    }
  );

  const ALLOWED_TTS_VOICES = new Set([
    'Kore',
    'Puck',
    'Charon',
    'Fenrir',
    'Zephyr',
  ]);

  function sanitizeTextForSpeech(raw: string): string {
    return raw
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\s*[-•*]\s+/gm, '')
      .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1500);
  }

  app.post(
    '/api/tts',
    express.json({ limit: '4mb' }),
    async (req, res) => {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'مفتاح Gemini API غير مهيأ على الخادم. يُرجى التحقق من إعدادات Secrets.',
        });
        return;
      }

      const body = (req.body || {}) as {
        text?: string;
        imageBase64?: string;
        voiceName?: string;
      };

      const rawInputText =
        typeof body.text === 'string' ? sanitizeTextForSpeech(body.text) : '';
      const safeImage = parseSafePageImage(body.imageBase64);

      if (!rawInputText && !safeImage) {
        res
          .status(400)
          .json({ error: 'يرجى تحديد نص أو جزء من الصفحة للاستماع إليه.' });
        return;
      }

      try {
        let textToRead = rawInputText;

        // When a cropped PDF image is available, read it visually with flash-lite so reversed/garbled Arabic PDF text layers never corrupt pronunciation.
        if (safeImage) {
          try {
            const ocrResult = await ai.models.generateContent({
              model: FALLBACK_ADVISOR_MODEL,
              contents: [
                {
                  role: 'user',
                  parts: [
                    { inlineData: safeImage },
                    {
                      text: `استخرج النص المكتوب داخل هذا الجزء المقتطع من صفحة الكتاب بدقة وأمانة كاملة وأعدّه للقراءة الصوتية الطبيعية:
- اقرأ الجمل بالترتيب القرائي الصحيح (من اليمين لليسار للعربية، ومن اليسار لليمين للإنجليزية) دون قلب أو تقطيع للحروف.
- تجاهل أي أرقام صفحات أو حروف مقطوعة على حافة الاقتصاص.
- أضف تشكيلاً خفيفاً على الكلمات العربية التي قد يلتبس نطقها وعلامات الترقيم المناسبة (، .) لتحسين وضوح النطق، مع الحفاظ على نفس الكلمات حرفياً دون إضافة شرح أو اختصار.
- أرجع النص فقط دون مقدمات أو تنسيق Markdown.`,
                    },
                  ],
                },
              ],
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            });
            const extracted = sanitizeTextForSpeech(ocrResult.text || '');
            if (extracted) {
              textToRead = extracted;
            }
          } catch (ocrErr) {
            console.warn(
              'TTS visual OCR fallback:',
              ocrErr instanceof Error ? ocrErr.message : ocrErr
            );
            // Fall back cleanly to rawInputText if available
          }
        } else if (
          textToRead &&
          /[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(textToRead)
        ) {
          // Only normalize text when raw Arabic Presentation Forms (broken PDF copy-paste) are detected
          try {
            const polishResult = await ai.models.generateContent({
              model: FALLBACK_ADVISOR_MODEL,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: `أعد كتابة هذا النص العربي كما هو حرفياً وبنفس كلماته مع تصحيح الحروف المقطّعة أو المعكوسة وإضافة تشكيل خفيف وعلامات ترقيم واضحة للقراءة الصوتية. أرجع النص فقط:\n\n${textToRead}`,
                    },
                  ],
                },
              ],
              config: {
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            });
            const polished = sanitizeTextForSpeech(polishResult.text || '');
            if (polished && polished.length >= Math.min(8, textToRead.length)) {
              textToRead = polished;
            }
          } catch {
            // Fall back cleanly to sanitized raw text
          }
        }

        if (!textToRead) {
          res.status(422).json({
            error: 'لم يتم العثور على نص مقروء واضح داخل الجزء المحدد.',
          });
          return;
        }

        const voiceName =
          typeof body.voiceName === 'string' &&
          ALLOWED_TTS_VOICES.has(body.voiceName)
            ? body.voiceName
            : 'Kore';

        let base64Audio: string | undefined;
        let lastTtsErr: unknown = null;

        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const ttsResponse = await ttsAi.models.generateContent({
              model: 'gemini-3.8-flash-lite-tts',
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: textToRead,
                      speechMetadata: {
                        style:
                          'Warm, articulate, fluent Modern Standard Arabic and English audiobook narrator; accurate pronunciation, natural breathing and short pauses at commas and periods, calm studio voice.',
                      },
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            });

            base64Audio =
              ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
            if (base64Audio) break;
          } catch (ttsErr) {
            lastTtsErr = ttsErr;
            if (isQuotaOrRateLimitError(ttsErr)) break;
          }
        }

        if (!base64Audio) {
          if (lastTtsErr) throw lastTtsErr;
          res
            .status(502)
            .json({ error: 'تعذر توليد الصوت للنص المحدد. حاول مجدداً.' });
          return;
        }

        res.json({
          audioBase64: base64Audio,
          mimeType: 'audio/wav',
          readText: textToRead,
        });
      } catch (error) {
        console.error(
          'Gemini TTS error:',
          error instanceof Error ? error.message : error
        );
        res.status(502).json({
          error: formatGeminiError(error, 'تعذر تشغيل القراءة الصوتية'),
        });
      }
    }
  );

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 500_000 });

  interface LiveProctorEvent {
    atMs: number;
    text: string;
  }

  interface LiveProctorSession {
    attemptId: string;
    bookId: string;
    bookTitle: string;
    uid: string;
    userEmail: string;
    userName: string;
    studentPhone: string;
    status: string;
    currentQuestionIndex: number;
    totalQuestions: number;
    answeredCount: number;
    violationCount: number;
    lockReason: string;
    screenShareActive: boolean;
    fullscreenActive: boolean;
    leftPlatform: boolean;
    lastExitAtMs: number;
    lastExitReason: string;
    cursorX: number;
    cursorY: number;
    frameSource: 'display' | 'viewport';
    latestFrameDataUrl: string;
    lastFrameAtMs: number;
    connected: boolean;
    lastSeenMs: number;
    recentEvents: LiveProctorEvent[];
  }

  const proctorSockets = new Set<WebSocket>();
  const liveSessions = new Map<string, LiveProctorSession>();
  const examineeSockets = new Map<string, WebSocket>();

  const broadcastToProctors = (payload: unknown) => {
    const raw = JSON.stringify(payload);
    for (const client of proctorSockets) {
      if (client.readyState === client.OPEN) {
        client.send(raw);
      }
    }
  };

  const toPublicSessionSummary = (s: LiveProctorSession) => ({
    attemptId: s.attemptId,
    bookId: s.bookId,
    bookTitle: s.bookTitle,
    uid: s.uid,
    userEmail: s.userEmail,
    userName: s.userName,
    studentPhone: s.studentPhone,
    status: s.status,
    currentQuestionIndex: s.currentQuestionIndex,
    totalQuestions: s.totalQuestions,
    answeredCount: s.answeredCount,
    violationCount: s.violationCount,
    lockReason: s.lockReason,
    screenShareActive: s.screenShareActive,
    fullscreenActive: s.fullscreenActive,
    leftPlatform: s.leftPlatform,
    lastExitAtMs: s.lastExitAtMs,
    lastExitReason: s.lastExitReason,
    cursorX: s.cursorX,
    cursorY: s.cursorY,
    frameSource: s.frameSource,
    lastFrameAtMs: s.lastFrameAtMs,
    connected: s.connected,
    lastSeenMs: s.lastSeenMs,
    recentEvents: s.recentEvents,
  });

  interface AliveWebSocket extends WebSocket {
    isAlive?: boolean;
  }

  const wsHeartbeatInterval = setInterval(() => {
    for (const client of wss.clients as Set<AliveWebSocket>) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        // Ignore ping errors on closing sockets
      }
    }
  }, 25000);

  wss.on('close', () => {
    clearInterval(wsHeartbeatInterval);
  });

  wss.on('connection', (rawWs: WebSocket) => {
    const ws = rawWs as AliveWebSocket;
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    let role: 'proctor' | 'examinee' | null = null;
    let verifiedUser: VerifiedFirebaseUser | null = null;
    let boundAttemptId: string | null = null;

    const authTimeout = setTimeout(() => {
      if (!verifiedUser) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 10000);

    ws.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
        const type = typeof msg.type === 'string' ? msg.type : '';

        if (type === 'auth') {
          const token = typeof msg.token === 'string' ? msg.token : '';
          const requestedRole = msg.role === 'proctor' ? 'proctor' : 'examinee';
          const user = await verifyFirebaseIdToken(token);
          if (!user || !user.emailVerified) {
            ws.close(4001, 'Unauthorized');
            return;
          }

          if (requestedRole === 'proctor') {
            if (!user.isAdmin) {
              ws.close(4003, 'Forbidden');
              return;
            }
            role = 'proctor';
            verifiedUser = user;
            clearTimeout(authTimeout);
            proctorSockets.add(ws);

            // Prune stale disconnected sessions older than 2 hours
            const cutoff = Date.now() - 2 * 60 * 60 * 1000;
            for (const [k, s] of liveSessions.entries()) {
              if (!s.connected && s.lastSeenMs < cutoff) {
                liveSessions.delete(k);
              }
            }

            ws.send(
              JSON.stringify({
                type: 'snapshot',
                sessions: Array.from(liveSessions.values()).map((s) => ({
                  ...toPublicSessionSummary(s),
                  latestFrameDataUrl: s.latestFrameDataUrl,
                })),
              })
            );
            return;
          }

          const bookId =
            typeof msg.bookId === 'string' && SAFE_PDF_ID_RE.test(msg.bookId)
              ? msg.bookId
              : '';
          if (!bookId) {
            ws.close(4002, 'Missing bookId');
            return;
          }
          const attemptId = `${bookId}_${user.uid}`;
          role = 'examinee';
          verifiedUser = user;
          boundAttemptId = attemptId;
          clearTimeout(authTimeout);

          examineeSockets.set(attemptId, ws);

          const existing = liveSessions.get(attemptId);
          const session: LiveProctorSession = existing || {
            attemptId,
            bookId,
            bookTitle:
              typeof msg.bookTitle === 'string'
                ? msg.bookTitle.slice(0, 160)
                : '',
            uid: user.uid,
            userEmail: user.email,
            userName:
              typeof msg.userName === 'string' && msg.userName.trim()
                ? msg.userName.trim().slice(0, 160)
                : user.displayName,
            studentPhone:
              typeof msg.studentPhone === 'string'
                ? msg.studentPhone.trim().slice(0, 32)
                : '',
            status: 'in_progress',
            currentQuestionIndex: 0,
            totalQuestions:
              typeof msg.totalQuestions === 'number'
                ? Math.max(1, Math.min(50, Math.round(msg.totalQuestions)))
                : 1,
            answeredCount: 0,
            violationCount: 0,
            lockReason: '',
            screenShareActive: false,
            fullscreenActive: false,
            leftPlatform: false,
            lastExitAtMs: 0,
            lastExitReason: '',
            cursorX: 0.5,
            cursorY: 0.5,
            frameSource: 'viewport',
            latestFrameDataUrl: '',
            lastFrameAtMs: 0,
            connected: true,
            lastSeenMs: Date.now(),
            recentEvents: [],
          };

          session.connected = true;
          session.lastSeenMs = Date.now();
          if (typeof msg.bookTitle === 'string' && msg.bookTitle.trim()) {
            session.bookTitle = msg.bookTitle.trim().slice(0, 160);
          }
          if (typeof msg.userName === 'string' && msg.userName.trim()) {
            session.userName = msg.userName.trim().slice(0, 160);
          }
          if (typeof msg.studentPhone === 'string' && msg.studentPhone.trim()) {
            session.studentPhone = msg.studentPhone.trim().slice(0, 32);
          }
          liveSessions.set(attemptId, session);
          broadcastToProctors({
            type: 'session_update',
            session: toPublicSessionSummary(session),
          });
          ws.send(JSON.stringify({ type: 'auth_ok', attemptId }));
          return;
        }

        if (!verifiedUser) return;

        if (type === 'ping') {
          ws.isAlive = true;
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ type: 'pong' }));
          }
          return;
        }

        if (role === 'examinee' && boundAttemptId) {
          const session = liveSessions.get(boundAttemptId);
          if (!session) return;

          if (type === 'state') {
            if (typeof msg.userName === 'string' && msg.userName.trim()) {
              session.userName = msg.userName.trim().slice(0, 160);
            }
            if (typeof msg.studentPhone === 'string' && msg.studentPhone.trim()) {
              session.studentPhone = msg.studentPhone.trim().slice(0, 32);
            }
            if (typeof msg.status === 'string') {
              session.status = msg.status.slice(0, 40);
              if (session.status === 'in_progress') {
                session.leftPlatform = false;
              } else if (session.status === 'locked') {
                session.leftPlatform = true;
                session.lastExitAtMs = Date.now();
              }
            }
            if (typeof msg.currentQuestionIndex === 'number') {
              session.currentQuestionIndex = Math.max(
                0,
                Math.min(50, Math.round(msg.currentQuestionIndex))
              );
            }
            if (typeof msg.totalQuestions === 'number') {
              session.totalQuestions = Math.max(
                1,
                Math.min(50, Math.round(msg.totalQuestions))
              );
            }
            if (typeof msg.answeredCount === 'number') {
              session.answeredCount = Math.max(
                0,
                Math.min(50, Math.round(msg.answeredCount))
              );
            }
            if (typeof msg.violationCount === 'number') {
              session.violationCount = Math.max(
                0,
                Math.min(100, Math.round(msg.violationCount))
              );
            }
            if (typeof msg.lockReason === 'string') {
              session.lockReason = msg.lockReason.slice(0, 300);
            }
            if (typeof msg.screenShareActive === 'boolean') {
              session.screenShareActive = msg.screenShareActive;
            }
            if (typeof msg.fullscreenActive === 'boolean') {
              session.fullscreenActive = msg.fullscreenActive;
            }
            if (typeof msg.leftPlatform === 'boolean') {
              session.leftPlatform = msg.leftPlatform;
            }
            if (typeof msg.lastExitAtMs === 'number' && msg.lastExitAtMs > 0) {
              session.lastExitAtMs = msg.lastExitAtMs;
            }
            if (typeof msg.lastExitReason === 'string') {
              session.lastExitReason = msg.lastExitReason.slice(0, 300);
            }
            if (typeof msg.cursorX === 'number') {
              session.cursorX = Math.max(0, Math.min(1, msg.cursorX));
            }
            if (typeof msg.cursorY === 'number') {
              session.cursorY = Math.max(0, Math.min(1, msg.cursorY));
            }
            if (typeof msg.eventText === 'string' && msg.eventText.trim()) {
              session.recentEvents = [
                { atMs: Date.now(), text: msg.eventText.trim().slice(0, 140) },
                ...session.recentEvents,
              ].slice(0, 15);
            }
            session.connected = true;
            session.lastSeenMs = Date.now();
            broadcastToProctors({
              type: 'session_update',
              session: toPublicSessionSummary(session),
            });
            return;
          }

          if (type === 'frame') {
            const rawFrame =
              typeof msg.frameDataUrl === 'string' ? msg.frameDataUrl : '';
            if (
              rawFrame.startsWith('data:image/jpeg;base64,') &&
              rawFrame.length <= 360_000
            ) {
              const source =
                msg.frameSource === 'display' ? 'display' : 'viewport';
              session.latestFrameDataUrl = rawFrame;
              session.frameSource = source;
              session.lastFrameAtMs = Date.now();
              session.lastSeenMs = Date.now();
              broadcastToProctors({
                type: 'session_frame',
                attemptId: boundAttemptId,
                frameDataUrl: rawFrame,
                frameSource: source,
                lastFrameAtMs: session.lastFrameAtMs,
              });
            }
          }
          return;
        }

        if (role === 'proctor' && verifiedUser.isAdmin && type === 'command') {
          const targetAttemptId =
            typeof msg.targetAttemptId === 'string' ? msg.targetAttemptId : '';
          const action = typeof msg.action === 'string' ? msg.action : '';
          if (
            !targetAttemptId ||
            ![
              'force_lock',
              'allow_reentry',
              'permanently_close',
              'reset_attempt',
            ].includes(action)
          ) {
            return;
          }

          if (action === 'reset_attempt') {
            liveSessions.delete(targetAttemptId);
            broadcastToProctors({
              type: 'session_removed',
              attemptId: targetAttemptId,
            });
          } else {
            const targetSession = liveSessions.get(targetAttemptId);
            if (targetSession) {
              if (action === 'force_lock') {
                targetSession.status = 'locked';
                targetSession.lockReason =
                  typeof msg.reason === 'string' && msg.reason.trim()
                    ? msg.reason.trim().slice(0, 300)
                    : 'تم إغلاق الامتحان بواسطة المشرف';
              } else if (action === 'allow_reentry') {
                targetSession.status = 'reentry_granted';
                targetSession.lockReason = '';
              } else if (action === 'permanently_close') {
                targetSession.status = 'permanently_closed';
              }
              targetSession.lastSeenMs = Date.now();
              broadcastToProctors({
                type: 'session_update',
                session: toPublicSessionSummary(targetSession),
              });
            }
          }

          const targetWs = examineeSockets.get(targetAttemptId);
          if (targetWs && targetWs.readyState === targetWs.OPEN) {
            targetWs.send(
              JSON.stringify({
                type: 'admin_command',
                action,
                reason: typeof msg.reason === 'string' ? msg.reason.slice(0, 300) : '',
              })
            );
          }
        }
      } catch {
        // Ignore malformed WS payloads
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (role === 'proctor') {
        proctorSockets.delete(ws);
      } else if (role === 'examinee' && boundAttemptId) {
        if (examineeSockets.get(boundAttemptId) === ws) {
          examineeSockets.delete(boundAttemptId);
        }
        const session = liveSessions.get(boundAttemptId);
        if (session) {
          session.connected = false;
          session.lastSeenMs = Date.now();
          if (session.status === 'in_progress') {
            session.recentEvents = [
              { atMs: Date.now(), text: 'انقطع اتصال الطالب بنافذة الامتحان' },
              ...session.recentEvents,
            ].slice(0, 15);
          }
          broadcastToProctors({
            type: 'session_update',
            session: toPublicSessionSummary(session),
          });
        }
      }
    });
  });

  httpServer.on('upgrade', (request, socket, head) => {
    try {
      const reqUrl = new URL(request.url || '/', 'http://localhost');
      if (reqUrl.pathname === '/ws/proctor') {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit('connection', ws, request);
        });
      } else {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });

  const port = Number(process.env.PORT) || 3000;
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Think Positive server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Think Positive server:', err);
  process.exit(1);
});
