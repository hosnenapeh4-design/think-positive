import React from 'react';
import { Globe, LogIn, LogOut, Plus } from 'lucide-react';
import type { User } from 'firebase/auth';
import { useLanguage } from '../lib/i18n';

interface HeaderProps {
  user: User | null;
  isAdmin: boolean;
  onAddBook: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  user,
  isAdmin,
  onAddBook,
  onSignIn,
  onSignOut,
}) => {
  const { lang, toggleLang } = useLanguage();
  const isEn = lang === 'en';

  return (
    <header className="sticky top-0 z-30 bg-[#FAF7F2]/95 backdrop-blur-sm border-b border-stone-200/80">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 h-16 flex items-center justify-between gap-4 lg:gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <a
          href="#top"
          className="font-brand text-xl sm:text-2xl font-semibold tracking-tight text-[#1C1917] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9A6B2F]"
          dir="ltr"
        >
          Think Positive
        </a>

        {/* Zone 2: Single-line Navigation Links */}
        <nav
          aria-label={isEn ? 'Primary navigation' : 'التنقل الرئيسي'}
          className="hidden md:flex items-center gap-4 lg:gap-6 text-sm font-medium text-stone-600"
        >
          <a
            href="#top"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'Salon' : 'الصالون الفكري'}
          </a>
          <a
            href="#library"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'Library' : 'مكتبة الكتب'}
          </a>
          <a
            href="#religion"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'Religious Books' : 'الكتب الدينية'}
          </a>
          <a
            href="#contests"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'Contests' : 'المسابقات'}
          </a>
          <a
            href="#advisor"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'Advisor' : 'المستشار الفكري'}
          </a>
          <a
            href="#insights"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'My Notes' : 'ملاحظاتي'}
          </a>
          <a
            href="#about"
            className="hover:text-[#1C1917] hover:underline underline-offset-8 decoration-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 py-1"
          >
            {isEn ? 'About' : 'عن المنصة'}
          </a>
        </nav>

        {/* Zone 3: Language Switcher & Primary Action */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={toggleLang}
            aria-label={isEn ? 'Switch to Arabic' : 'التبديل إلى الإنجليزية'}
            title={isEn ? 'العربية' : 'English'}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium border border-stone-300 bg-white text-[#1C1917] hover:border-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-[#9A6B2F]" aria-hidden="true" />
            <span>{isEn ? 'العربية' : 'English'}</span>
          </button>

          {isAdmin ? (
            <button
              type="button"
              onClick={onAddBook}
              className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9A6B2F]"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>{isEn ? 'Add Book' : 'إضافة كتاب'}</span>
            </button>
          ) : user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-medium border border-stone-300 bg-white text-[#1C1917] hover:border-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span>{isEn ? 'Sign Out' : 'تسجيل الخروج'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-medium bg-[#1C1917] text-[#FAF7F2] hover:bg-[#9A6B2F] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9A6B2F]"
            >
              <LogIn className="w-4 h-4" aria-hidden="true" />
              <span>{isEn ? 'Sign In' : 'تسجيل الدخول'}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
