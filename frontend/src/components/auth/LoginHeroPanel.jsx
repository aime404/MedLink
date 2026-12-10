import { BarChart3, ShieldCheck, Stethoscope, Users } from 'lucide-react';
import MedlinkLogo from './MedlinkLogo';
import { LOGIN_FEATURES } from '../../utils/loginHelpers';
import heroImage from '../../assets/login/medlink-hero.jpg';

const FEATURE_ICONS = {
  'patient-care': Users,
  'secure-access': ShieldCheck,
  reports: BarChart3,
  outcomes: Stethoscope,
};

/**
 * Left-hand healthcare hero panel matching the MEDLINK split-screen reference.
 * Full-bleed photograph blended into deep navy (#0B1F3A / #102A56) on the left,
 * glassmorphic feature tiles, and a sweeping healthcare-blue bottom wave with ECG pulse.
 */
export default function LoginHeroPanel() {
  return (
    <aside className="relative hidden overflow-hidden bg-[#0B1F3A] text-white lg:flex lg:w-[58%] xl:w-[60%]">
      {/* Full-bleed background photograph positioned on the right */}
      <img
        src={heroImage}
        alt="Healthcare physician smiling outside a modern hospital"
        className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover object-[72%_20%]"
        loading="eager"
        decoding="async"
      />

      {/* Seamless navy gradient blend from left content area into the photograph */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(90deg, #0B1F3A 0%, rgba(11,31,58,0.95) 34%, rgba(16,42,86,0.68) 54%, rgba(16,42,86,0.16) 76%, rgba(11,31,58,0.08) 100%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#0B1F3A]/90 via-[#0B1F3A]/40 to-transparent"
      />

      {/* Main foreground content */}
      <div className="relative z-10 flex w-full flex-col justify-between px-10 pb-20 pt-9 xl:px-14 xl:pb-24 xl:pt-11">
        {/* Top brand */}
        <div>
          <MedlinkLogo size={48} variant="dark" subtitle="Hospital Management System" />
        </div>

        {/* Center-left headline & glassmorphic feature cards */}
        <div className="my-auto max-w-[540px] py-6">
          <h1 className="text-[36px] font-bold leading-[1.14] tracking-tight text-white xl:text-[42px]">
            Better Healthcare.
            <br />
            A Healthier <span className="text-[#0D8BFF]">Rwanda.</span>
          </h1>

          <div className="mt-4 h-1 w-14 rounded-full bg-[#0D8BFF]" />

          <p className="mt-5 text-lg font-semibold tracking-tight text-white">
            Integrated. Secure. Reliable.
          </p>
          <p className="mt-1.5 max-w-md text-[15px] leading-relaxed text-slate-200/90">
            Manage patients, care and finances in one powerful system.
          </p>

          {/* Four glassmorphic feature tiles */}
          <ul className="mt-8 grid max-w-[500px] grid-cols-4 gap-3">
            {LOGIN_FEATURES.map((f) => {
              const Icon = FEATURE_ICONS[f.key];
              return (
                <li
                  key={f.key}
                  className="flex flex-col items-center rounded-xl border border-white/15 bg-[#102A56]/55 px-2.5 py-3.5 text-center backdrop-blur-md shadow-[0_8px_24px_-12px_rgba(0,0,0,0.45)]"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#1677F2]/30 text-[#5AB0FF] ring-1 ring-[#0D8BFF]/35">
                    <Icon className="h-5 w-5" strokeWidth={1.9} />
                  </span>
                  <span className="mt-2.5 text-xs font-semibold leading-tight text-white">
                    {f.title}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div aria-hidden="true" className="h-2" />
      </div>

      {/* Bottom sweeping blue/navy waves & glowing ECG waveform */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-28 overflow-hidden">
        <svg
          viewBox="0 0 900 120"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="h-full w-full"
        >
          <defs>
            <linearGradient id="ml-wave-bright" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#0D8BFF" stopOpacity="0.95" />
              <stop offset="55%" stopColor="#1677F2" stopOpacity="0.85" />
              <stop offset="100%" stopColor="#0D8BFF" stopOpacity="0.15" />
            </linearGradient>
            <linearGradient id="ml-wave-navy" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#0B1F3A" />
              <stop offset="65%" stopColor="#102A56" />
              <stop offset="100%" stopColor="#1677F2" />
            </linearGradient>
          </defs>
          {/* Upper bright healthcare-blue sweep */}
          <path
            d="M0 34 C 190 8, 360 72, 620 82 C 740 87, 835 66, 900 50 L 900 120 L 0 120 Z"
            fill="url(#ml-wave-bright)"
          />
          {/* Deep navy foreground sweep */}
          <path
            d="M0 54 C 210 38, 420 94, 690 84 C 790 80, 855 62, 900 48 L 900 120 L 0 120 Z"
            fill="url(#ml-wave-navy)"
          />
        </svg>

        {/* Bottom-left ECG pulse + brand tagline */}
        <div className="absolute bottom-4 left-10 right-10 flex items-center gap-4 xl:left-14">
          <svg
            width="108"
            height="28"
            viewBox="0 0 120 32"
            fill="none"
            aria-hidden="true"
            className="shrink-0 drop-shadow-[0_0_8px_rgba(13,139,255,0.85)]"
          >
            <path
              d="M2 18h26l5-7 6 15 6-22 6 19 4-5h63"
              stroke="#48B2FF"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <p className="text-xs font-medium tracking-wide text-slate-200/95">
            MEDLINK &mdash; Advancing Healthcare Together
          </p>
        </div>
      </div>
    </aside>
  );
}
