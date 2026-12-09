import React from 'react';

function renderInlineBold(line: string): React.ReactNode {
  const segments = line.split(/(\*\*[^*]+\*\*)/g);
  return segments.map((seg, idx) => {
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[#1C1917]">
          {seg.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{seg}</React.Fragment>;
  });
}

interface FormattedAdvisorTextProps {
  text: string;
  compact?: boolean;
}

export const FormattedAdvisorText: React.FC<FormattedAdvisorTextProps> = ({
  text,
  compact = false,
}) => {
  const lines = text.split(/\r?\n/);

  return (
    <div className={compact ? 'space-y-2 text-xs sm:text-sm leading-6' : 'space-y-2.5 text-sm leading-7'}>
      {lines.map((rawLine, index) => {
        const line = rawLine.trim();
        if (!line) {
          return <div key={index} className="h-1" aria-hidden="true" />;
        }

        const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
        if (headingMatch) {
          return (
            <h4
              key={index}
              className={`font-editorial font-semibold text-[#9A6B2F] pt-1 ${
                compact ? 'text-base' : 'text-lg'
              }`}
            >
              {renderInlineBold(headingMatch[1])}
            </h4>
          );
        }

        const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
        if (bulletMatch) {
          return (
            <div key={index} className="flex items-start gap-2 ps-1">
              <span
                aria-hidden="true"
                className="text-[#9A6B2F] font-bold leading-6 shrink-0"
              >
                •
              </span>
              <p className="flex-1 min-w-0">{renderInlineBold(bulletMatch[1])}</p>
            </div>
          );
        }

        const numberedMatch = line.match(/^([0-9٠-٩]+[.)])\s+(.+)$/);
        if (numberedMatch) {
          return (
            <div key={index} className="flex items-start gap-2 ps-1">
              <span className="text-[#9A6B2F] font-semibold tabular-nums shrink-0">
                {numberedMatch[1]}
              </span>
              <p className="flex-1 min-w-0">{renderInlineBold(numberedMatch[2])}</p>
            </div>
          );
        }

        return <p key={index}>{renderInlineBold(line)}</p>;
      })}
    </div>
  );
};
