import React, { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import mindsetCoverImg from '../assets/images/book_cover_mindset_1796502982929.jpg';
import positivityCoverImg from '../assets/images/book_cover_positivity_1796502982814.jpg';
import resilienceCoverImg from '../assets/images/book_cover_resilience_1796502983237.jpg';
import { useCoverImageSrc } from '../lib/coverStorage';
import { useLanguage } from '../lib/i18n';
import type { CoverTheme } from '../types';

interface BookCoverArtProps {
  theme: CoverTheme;
  coverImageId?: string;
  previewUrl?: string;
  title: string;
  author: string;
  className?: string;
}

const COVER_IMAGE_MAP: Record<Exclude<CoverTheme, 'classic'>, string> = {
  mindset: mindsetCoverImg,
  positivity: positivityCoverImg,
  resilience: resilienceCoverImg,
};

export const BookCoverArt: React.FC<BookCoverArtProps> = ({
  theme,
  coverImageId,
  previewUrl,
  title,
  author,
  className = '',
}) => {
  const { lang } = useLanguage();
  const [realCoverFailed, setRealCoverFailed] = useState(false);
  const [themeCoverFailed, setThemeCoverFailed] = useState(false);

  const { src: cloudCoverSrc, loading: loadingCloudCover } = useCoverImageSrc(
    previewUrl ? undefined : coverImageId
  );

  const realCoverSrc = previewUrl || cloudCoverSrc;
  const coverAlt = lang === 'en' ? `Cover of ${title}` : `غلاف كتاب ${title}`;

  useEffect(() => {
    setRealCoverFailed(false);
    setThemeCoverFailed(false);
  }, [realCoverSrc, theme]);

  if (realCoverSrc && !realCoverFailed) {
    return (
      <div
        className={`relative w-full aspect-[3/4] bg-[#EFE9DD] border-b border-stone-200 overflow-hidden ${className}`}
      >
        <img
          src={realCoverSrc}
          alt={coverAlt}
          loading="eager"
          decoding="async"
          onError={() => setRealCoverFailed(true)}
          className="w-full h-full object-cover object-top transition-transform duration-300 ease-out group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  if (loadingCloudCover && coverImageId) {
    return (
      <div
        className={`relative w-full aspect-[3/4] bg-[#EFE9DD] border-b border-stone-200 animate-pulse ${className}`}
      />
    );
  }

  if (theme === 'classic' || themeCoverFailed) {
    return (
      <div
        className={`relative w-full aspect-[3/4] bg-[#EFE9DD] border border-stone-200 flex flex-col justify-between p-6 overflow-hidden select-none ${className}`}
      >
        <div
          className="flex items-center justify-between text-[11px] tracking-widest text-[#9A6B2F] font-brand"
          dir="ltr"
        >
          <span>THINK POSITIVE</span>
          <span>EDITION</span>
        </div>

        <div className="my-auto py-4 border-y border-stone-300/80 text-center space-y-2">
          <BookOpen
            className="w-5 h-5 mx-auto text-[#9A6B2F]/80 mb-2"
            aria-hidden="true"
          />
          <h4 className="font-editorial text-xl leading-snug text-[#1C1917] line-clamp-3 text-balance">
            {title}
          </h4>
        </div>

        <p className="text-xs text-stone-600 text-center truncate">{author}</p>
      </div>
    );
  }

  return (
    <div
      className={`relative w-full aspect-[3/4] bg-[#EFE9DD] overflow-hidden ${className}`}
    >
      <img
        src={COVER_IMAGE_MAP[theme]}
        alt={coverAlt}
        loading="eager"
        decoding="async"
        onError={() => setThemeCoverFailed(true)}
        className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
      />
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
      />
      <div className="absolute inset-x-0 bottom-0 p-4 text-start">
        <p className="font-editorial text-base leading-snug text-white line-clamp-2">
          {title}
        </p>
        <p className="text-xs text-stone-200/90 mt-0.5 truncate">{author}</p>
      </div>
    </div>
  );
};
