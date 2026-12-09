import React from 'react';
import { getStoredLang } from '../lib/i18n';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected error.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('Application ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      const lang = getStoredLang();
      const isEn = lang === 'en';
      let friendlyMessage = isEn
        ? 'A temporary error occurred while loading data. Please try reloading.'
        : 'حدث خلل مؤقت أثناء تحميل البيانات. يمكنك إعادة المحاولة.';
      if (this.state.message.includes('Missing or insufficient permissions')) {
        friendlyMessage = isEn
          ? 'Could not complete the operation due to permissions. Please ensure you are signed in with a verified Google account.'
          : 'تعذر إتمام العملية بسبب صلاحيات الوصول. يرجى التأكد من تسجيل الدخول بحساب Google مُفعّل.';
      }

      return (
        <div
          dir={isEn ? 'ltr' : 'rtl'}
          className="min-h-screen bg-[#FAF7F2] text-[#1C1917] flex items-center justify-center p-6"
        >
          <div className="max-w-lg w-full bg-white border border-stone-200 p-8 text-center space-y-5">
            <p className="text-xs tracking-widest text-[#9A6B2F] font-medium">
              Think Positive
            </p>
            <h1 className="font-editorial text-3xl text-[#1C1917]">
              {isEn ? 'Session Notice' : 'تنبيه في الجلسة'}
            </h1>
            <p className="text-sm leading-relaxed text-stone-600">
              {friendlyMessage}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-6 py-2.5 bg-[#1C1917] text-[#FAF7F2] text-sm font-medium hover:bg-[#332E2A] transition-colors cursor-pointer"
            >
              {isEn ? 'Reload Platform' : 'إعادة تحميل المنصة'}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
