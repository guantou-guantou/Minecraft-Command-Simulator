/** The app icon: a command block with a slash. */
export function Logo({ size = 72 }: { size?: number }) {
  return (
    <svg viewBox="0 0 256 256" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id="logo-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#F4A64A" /><stop offset="1" stopColor="#D2711A" /></linearGradient>
        <linearGradient id="logo-panel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#7A4313" /><stop offset="1" stopColor="#5A300C" /></linearGradient>
      </defs>
      <rect x="14" y="14" width="228" height="228" rx="46" fill="url(#logo-body)" />
      <rect x="44" y="44" width="168" height="168" rx="26" fill="url(#logo-panel)" />
      <line x1="152" y1="68" x2="104" y2="188" stroke="#FFFFFF" strokeWidth="26" strokeLinecap="round" />
    </svg>
  );
}

