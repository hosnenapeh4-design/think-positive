import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { HighlightColor } from '../types';

export type AppLang = 'ar' | 'en';

const STORAGE_KEY = 'think_positive_lang';

export function getStoredLang(): AppLang {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ar') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'ar';
}

interface LanguageContextValue {
  lang: AppLang;
  isRtl: boolean;
  dir: 'rtl' | 'ltr';
  setLang: (next: AppLang) => void;
  toggleLang: () => void;
}

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'ar',
  isRtl: true,
  dir: 'rtl',
  setLang: () => undefined,
  toggleLang: () => undefined,
});

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [lang, setLangState] = useState<AppLang>(() => getStoredLang());

  const setLang = useCallback((next: AppLang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLang(lang === 'ar' ? 'en' : 'ar');
  }, [lang, setLang]);

  useEffect(() => {
    const html = document.documentElement;
    html.lang = lang;
    html.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title =
      lang === 'ar'
        ? 'Think Positive — منصة قوة التفكير الإيجابي'
        : 'Think Positive — Positive Thinking Reading Platform';
  }, [lang]);

  return (
    <LanguageContext.Provider
      value={{
        lang,
        isRtl: lang === 'ar',
        dir: lang === 'ar' ? 'rtl' : 'ltr',
        setLang,
        toggleLang,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
};

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

const CATEGORY_EN_MAP: Record<string, string> = {
  الكل: 'All',
  'التفكير الإيجابي': 'Positive Thinking',
  'علم النفس الإيجابي': 'Positive Psychology',
  'المرونة النفسية': 'Psychological Resilience',
  'العادات والوعي': 'Habits & Mindfulness',
  'الفلسفة العملية': 'Practical Philosophy',
  'الإدارة الذاتية': 'Self-Management',
  'الكتب الدينية': 'Religious Books',
};

export function translateCategory(category: string, lang: AppLang): string {
  if (lang === 'ar') return category;
  return CATEGORY_EN_MAP[category] || category;
}

export function translateOwnerTitle(title: string, lang: AppLang): string {
  const trimmed = (title || '').trim();
  if (lang === 'en') {
    if (!trimmed || trimmed === 'صانع ومالك المنصة') {
      return 'Creator & Platform Owner';
    }
  }
  return trimmed || (lang === 'en' ? 'Creator & Platform Owner' : 'صانع ومالك المنصة');
}

export function translateHighlightColor(
  color: HighlightColor,
  lang: AppLang
): string {
  const enMap: Record<HighlightColor, string> = {
    amber: 'Warm Gold',
    emerald: 'Calm Emerald',
    sky: 'Sky Blue',
    rose: 'Soft Rose',
    violet: 'Gentle Violet',
  };
  const arMap: Record<HighlightColor, string> = {
    amber: 'ذهبي دافئ',
    emerald: 'أخضر هادئ',
    sky: 'أزرق سماوي',
    rose: 'وردي ناعم',
    violet: 'بنفسجي لطيف',
  };
  return lang === 'en' ? enMap[color] : arMap[color];
}

export function formatLocalizedDateTime(value: unknown, lang: AppLang): string {
  if (!value || typeof value !== 'object') {
    return lang === 'en' ? 'Just now' : 'الآن';
  }
  const maybeTs = value as { toMillis?: () => number; seconds?: number };
  let ms = 0;
  if (typeof maybeTs.toMillis === 'function') {
    ms = maybeTs.toMillis();
  } else if (typeof maybeTs.seconds === 'number') {
    ms = maybeTs.seconds * 1000;
  }
  if (!ms) return lang === 'en' ? 'Just now' : 'الآن';
  try {
    return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleDateString();
  }
}
