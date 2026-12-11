'use client';

type FlagKey = 'tw' | 'cn' | 'us' | 'jp' | 'kr' | 'es' | 'no' | 'fr' | 'de' | 'ru' | 'vn';

function resolveFlagKey(code?: string | null): FlagKey | null {
  if (!code) return null;
  const normalized = code.trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return null;

  if (normalized === 'zh-tw' || normalized === 'zh-hant' || normalized === 'zh-hant-tw') return 'tw';
  if (normalized === 'zh-cn' || normalized === 'zh-hans' || normalized === 'zh-hans-cn') return 'cn';

  const base = normalized.split('-')[0];
  switch (base) {
    case 'en':
      return 'us';
    case 'ja':
      return 'jp';
    case 'ko':
      return 'kr';
    case 'es':
      return 'es';
    case 'nb':
    case 'no':
    case 'nn':
      return 'no';
    case 'fr':
      return 'fr';
    case 'de':
      return 'de';
    case 'ru':
      return 'ru';
    case 'vi':
      return 'vn';
    default:
      return null;
  }
}

function renderFlagShapes(flag: FlagKey) {
  switch (flag) {
    case 'tw':
      return (
        <>
          <rect width="18" height="12" fill="#FE0000" />
          <rect width="9" height="6" fill="#000095" />
          <polygon
            points="4.5,1 5,2.2 6.2,1.8 5.4,2.8 6.5,3 5.4,3.2 6.2,4.2 5,3.8 4.5,5 4,3.8 2.8,4.2 3.6,3.2 2.5,3 3.6,2.8 2.8,1.8 4,2.2"
            fill="#FFFFFF"
          />
          <circle cx="4.5" cy="3" r="1.05" fill="#000095" />
          <circle cx="4.5" cy="3" r="0.85" fill="#FFFFFF" />
        </>
      );
    case 'cn':
      return (
        <>
          <rect width="18" height="12" fill="#DE2910" />
          <polygon
            points="3.5,1.4 4.0,3.0 5.4,3.0 4.3,3.9 4.7,5.4 3.5,4.5 2.3,5.4 2.7,3.9 1.6,3.0 3.0,3.0"
            fill="#FFDE00"
          />
          <circle cx="6.5" cy="1.7" r="0.45" fill="#FFDE00" />
          <circle cx="7.4" cy="2.8" r="0.45" fill="#FFDE00" />
          <circle cx="7.4" cy="4.2" r="0.45" fill="#FFDE00" />
          <circle cx="6.5" cy="5.3" r="0.45" fill="#FFDE00" />
        </>
      );
    case 'us':
      return (
        <>
          <rect width="18" height="12" fill="#FFFFFF" />
          <rect y="0" width="18" height="1.7" fill="#B22234" />
          <rect y="3.4" width="18" height="1.7" fill="#B22234" />
          <rect y="6.8" width="18" height="1.7" fill="#B22234" />
          <rect y="10.2" width="18" height="1.8" fill="#B22234" />
          <rect width="8.5" height="6.8" fill="#3C3B6E" />
          <circle cx="2" cy="1.8" r="0.55" fill="#FFFFFF" />
          <circle cx="4.25" cy="1.8" r="0.55" fill="#FFFFFF" />
          <circle cx="6.5" cy="1.8" r="0.55" fill="#FFFFFF" />
          <circle cx="3.1" cy="3.4" r="0.55" fill="#FFFFFF" />
          <circle cx="5.4" cy="3.4" r="0.55" fill="#FFFFFF" />
          <circle cx="2" cy="5.0" r="0.55" fill="#FFFFFF" />
          <circle cx="4.25" cy="5.0" r="0.55" fill="#FFFFFF" />
          <circle cx="6.5" cy="5.0" r="0.55" fill="#FFFFFF" />
        </>
      );
    case 'jp':
      return (
        <>
          <rect width="18" height="12" fill="#FFFFFF" />
          <circle cx="9" cy="6" r="3.6" fill="#BC002D" />
        </>
      );
    case 'kr':
      return (
        <>
          <rect width="18" height="12" fill="#FFFFFF" />
          <circle cx="9" cy="6" r="2.9" fill="#0047A0" />
          <path
            d="M 6.1 6 A 2.9 2.9 0 0 1 11.9 6 A 1.45 1.45 0 0 0 9 6 A 1.45 1.45 0 0 1 6.1 6 Z"
            fill="#CD2E3A"
          />
          <g stroke="#111827" strokeWidth="0.9" strokeLinecap="butt">
            <line x1="2.4" y1="3.4" x2="4.4" y2="1.6" />
            <line x1="3.4" y1="4.4" x2="5.4" y2="2.6" />
            <line x1="13.6" y1="1.6" x2="15.6" y2="3.4" />
            <line x1="12.6" y1="2.6" x2="14.6" y2="4.4" />
            <line x1="2.4" y1="8.6" x2="4.4" y2="10.4" />
            <line x1="3.4" y1="7.6" x2="5.4" y2="9.4" />
            <line x1="13.6" y1="10.4" x2="15.6" y2="8.6" />
            <line x1="12.6" y1="9.4" x2="14.6" y2="7.6" />
          </g>
        </>
      );
    case 'es':
      return (
        <>
          <rect width="18" height="12" fill="#AA151B" />
          <rect y="3" width="18" height="6" fill="#F1BF00" />
          <rect x="4.2" y="4.5" width="2.2" height="3" rx="0.4" fill="#AA151B" />
        </>
      );
    case 'no':
      return (
        <>
          <rect width="18" height="12" fill="#BA0C2F" />
          <rect x="4.5" width="3.6" height="12" fill="#FFFFFF" />
          <rect y="4.2" width="18" height="3.6" fill="#FFFFFF" />
          <rect x="5.4" width="1.8" height="12" fill="#00205B" />
          <rect y="5.1" width="18" height="1.8" fill="#00205B" />
        </>
      );
    case 'fr':
      return (
        <>
          <rect width="6" height="12" fill="#002395" />
          <rect x="6" width="6" height="12" fill="#FFFFFF" />
          <rect x="12" width="6" height="12" fill="#ED2939" />
        </>
      );
    case 'de':
      return (
        <>
          <rect width="18" height="4" fill="#111111" />
          <rect y="4" width="18" height="4" fill="#DD0000" />
          <rect y="8" width="18" height="4" fill="#FFCE00" />
        </>
      );
    case 'ru':
      return (
        <>
          <rect width="18" height="4" fill="#FFFFFF" />
          <rect y="4" width="18" height="4" fill="#0039A6" />
          <rect y="8" width="18" height="4" fill="#D52B1E" />
        </>
      );
    case 'vn':
      return (
        <>
          <rect width="18" height="12" fill="#DA251D" />
          <polygon
            points="9,2.6 9.76,4.95 12.23,4.95 10.24,6.4 11,8.75 9,7.3 7,8.75 7.76,6.4 5.77,4.95 8.24,4.95"
            fill="#FFFF00"
          />
        </>
      );
  }
}

export function LanguageFlag({
  code,
  className = '',
  title,
}: {
  code?: string | null;
  className?: string;
  title?: string;
}) {
  const flag = resolveFlagKey(code);
  if (!flag) return null;

  return (
    <svg
      viewBox="0 0 18 12"
      width={15}
      height={10}
      aria-hidden="true"
      className={`inline-block flex-shrink-0 rounded-[2px] ring-1 ring-black/15 dark:ring-white/20 overflow-hidden ${className}`}
    >
      {title ? <title>{title}</title> : null}
      {renderFlagShapes(flag)}
    </svg>
  );
}
