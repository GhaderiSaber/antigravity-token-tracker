import React, { useId } from 'react';

export default function BrandLogo({ className = 'w-9 h-9' }) {
  const uid = useId().replace(/:/g, '');
  const bgId = `agy-bg-${uid}`;
  const arcId = `agy-arc-${uid}`;
  const deltaId = `agy-delta-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      role="img"
      aria-label="Antigravity Telemetry"
      className={className}
    >
      <defs>
        <radialGradient id={bgId} cx="30%" cy="18%" r="90%">
          <stop offset="0%" stopColor="#132038" />
          <stop offset="55%" stopColor="#0b101b" />
          <stop offset="100%" stopColor="#07090f" />
        </radialGradient>
        <linearGradient id={arcId} x1="12" y1="12" x2="52" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="58%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#34d399" />
        </linearGradient>
        <linearGradient id={deltaId} x1="32" y1="19" x2="32" y2="41" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${bgId})`} />
      <rect
        x="2.75"
        y="2.75"
        width="58.5"
        height="58.5"
        rx="15.25"
        stroke="rgba(148,163,184,0.22)"
        strokeWidth="1.5"
      />

      <circle cx="32" cy="32" r="20" stroke="rgba(148,163,184,0.24)" strokeWidth="4" />
      <path
        d="M 32 12 A 20 20 0 1 1 12.3 28.53"
        stroke={`url(#${arcId})`}
        strokeWidth="4"
        strokeLinecap="round"
      />

      <path
        d="M 32 20 L 42.2 39.5 L 36.8 39.5 L 32 30.1 L 27.2 39.5 L 21.8 39.5 Z"
        fill={`url(#${deltaId})`}
      />
      <circle cx="32" cy="39.5" r="2.1" fill="#38bdf8" />
    </svg>
  );
}
