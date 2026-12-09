import type { BookFormInput, BookRecord } from '../types';

export const BOOK_CATEGORIES = [
  'التفكير الإيجابي',
  'علم النفس الإيجابي',
  'المرونة النفسية',
  'العادات والوعي',
  'الفلسفة العملية',
  'الإدارة الذاتية',
  'الكتب الدينية',
] as const;

export const CURATED_STARTER_BOOKS: BookFormInput[] = [
  {
    title: 'الإنسان يبحث عن المعنى',
    author: 'فيكتور فرانكل',
    category: 'المرونة النفسية',
    strengthScore: 98,
    summary:
      'تحليل نفسي وفلسفي عميق لقدرة الإنسان على استخلاص المعنى والأمل حتى في أشد الأزمات قسوة، وتأسيس مدرسة العلاج بالمعنى.',
    favoriteQuote:
      'يمكن سلب كل شيء من الإنسان إلا أمراً واحداً: حرية اختيار موقفه الداخلي تجاه أي ظرف يمر به.',
    coverTheme: 'resilience',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
  {
    title: 'قوة التفكير الإيجابي',
    author: 'نورمان فنسنت بيل',
    category: 'التفكير الإيجابي',
    strengthScore: 92,
    summary:
      'عمل كلاسيكي يربط بين اليقين الذهني، تهدئة القلق الداخلي، وتوجيه الخيال الواعي لبناء شخصية متماسكة ومبادِرة.',
    favoriteQuote:
      'غيّر أفكارك تتبدل ملامح عالمك؛ فالهدوء الداخلي هو نقطة الانطلاق لكل إنجاز حقيقي.',
    coverTheme: 'positivity',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
  {
    title: 'طريقة التفكير: السيكولوجية الجديدة للنجاح',
    author: 'كارول دويك',
    category: 'علم النفس الإيجابي',
    strengthScore: 89,
    summary:
      'دراسة علمية رصينة تفرّق بين العقلية الثابتة وعقلية النمو، وتبيّن كيف يولّد الإيمان بقابلية التعلم مرونة ذهنية مستدامة.',
    favoriteQuote:
      'الموهبة ليست نهاية الطريق، بل مادة خام تصقلها المثابرة وتقبّل التحدي بوصفه فرصة للنضج.',
    coverTheme: 'mindset',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
  {
    title: 'العادات الذرية',
    author: 'جيمس كلير',
    category: 'العادات والوعي',
    strengthScore: 84,
    summary:
      'إطار عملي دقيق يوضح كيف تصنع التحسينات اليومية الطفيفة أثراً تراكمياً هائلاً عندما تنسجم مع الهوية الإيجابية للفرد.',
    favoriteQuote:
      'أنت لا ترتقي إلى مستوى أهدافك، بل تنحدر إلى مستوى أنظمتك وعاداتك اليومية.',
    coverTheme: 'classic',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
  {
    title: 'تأملات',
    author: 'ماركوس أوريليوس',
    category: 'الفلسفة العملية',
    strengthScore: 78,
    summary:
      'شذرات فلسفية في ضبط الانفعالات، والتركيز على دائرة التحكم الشخصي، ومواجهة تقلبات الحياة بعقل صافٍ ومتزن.',
    favoriteQuote:
      'سعادة حياتك تتوقف على جودة أفكارك؛ فاحرس ذهنك مما لا يستحق إشغاله.',
    coverTheme: 'resilience',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
  {
    title: 'تأملات في السكينة والطمأنينة الروحية',
    author: 'المختار الروحاني',
    category: 'الكتب الدينية',
    strengthScore: 95,
    summary:
      'قراءة روحانية معمّقة في معاني الرضا، وحسن الظن، وتهدئة النفس عند الشدائد، وتحويل القلق اليومي إلى يقين وثبات داخلي.',
    favoriteQuote:
      'الطمأنينة الحقيقية تبدأ حين يدرك القلب أن ما أصابه لم يكن ليخطئه، وأن كل ضيق يحمل في طياته لطفاً وباب أمل.',
    coverTheme: 'classic',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
  {
    title: 'رسالة الأمل وبناء القلب المطمئن',
    author: 'تأملات إيمانية معاصرة',
    category: 'الكتب الدينية',
    strengthScore: 90,
    summary:
      'دروس عملية في تزكية النفس، وغرس التفاؤل الإيماني، وحفظ اللسان، وبناء عادة الشكر اليومي لتقوية الروح والعقل معاً.',
    favoriteQuote:
      'الشكر يفتح أبواب السكينة، والصبر الجميل هو جسر العبور من الحيرة إلى النور والثبات.',
    coverTheme: 'positivity',
    coverImageId: '',
    pdfId: '',
    pdfFileName: '',
    pdfSizeBytes: 0,
    lastReadPage: 0,
    totalPages: 0,
  },
];

export const DEMO_SHOWCASE_BOOKS: BookRecord[] = CURATED_STARTER_BOOKS.map(
  (book, idx) => ({
    ...book,
    id: `demo-book-${idx + 1}`,
    ownerId: 'showcase',
    isDemo: true,
  })
);
