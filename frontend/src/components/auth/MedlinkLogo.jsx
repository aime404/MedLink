import { useId } from 'react';

/**
 * MEDLINK brand mark: rounded healthcare-blue medical cross containing a crisp
 * white ECG heartbeat pulse line, paired with optional wordmark & subtitle.
 */
export default function MedlinkLogo({
  size = 44,
  variant = 'light',
  showWordmark = true,
  subtitle = 'Hospital Management System',
}) {
  const isDark = variant === 'dark';
  const gradId = useId();

  return (
    <div className="inline-flex items-center gap-3">
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        aria-hidden="true"
        className="shrink-0 drop-shadow-sm"
      >
        <defs>
          <linearGradient id={gradId} x1="6" y1="4" x2="42" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0" stopColor="#0D8BFF" />
            <stop offset="1" stopColor="#1677F2" />
          </linearGradient>
        </defs>
        {/* Rounded medical cross */}
        <path
          d="M17.5 4h13A3.5 3.5 0 0 1 34 7.5V14h6.5A3.5 3.5 0 0 1 44 17.5v13a3.5 3.5 0 0 1-3.5 3.5H34v6.5a3.5 3.5 0 0 1-3.5 3.5h-13A3.5 3.5 0 0 1 14 40.5V34H7.5A3.5 3.5 0 0 1 4 30.5v-13A3.5 3.5 0 0 1 7.5 14H14V7.5A3.5 3.5 0 0 1 17.5 4Z"
          fill={`url(#${gradId})`}
        />
        {/* Crisp white heartbeat ECG pulse */}
        <path
          d="M9.5 24.5h6.2l2.3-4.5 3.2 9.5 3.1-12 2.9 8.5 2.1-3.5h9.2"
          stroke="#FFFFFF"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      {showWordmark && (
        <div className="text-left leading-tight">
          <p
            className={`text-[22px] font-extrabold tracking-[0.04em] ${
              isDark ? 'text-white' : 'text-[#102A56]'
            }`}
          >
            MEDLINK
          </p>
          {subtitle && (
            <p
              className={`text-xs font-medium tracking-wide ${
                isDark ? 'text-slate-200/90' : 'text-[#64748B]'
              }`}
            >
              {subtitle}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
