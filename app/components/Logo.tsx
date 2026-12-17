/** ProtoForge mark: a board outline, one trace bending 45 degrees into a via. */
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" className="logo-mark">
      <rect x="3" y="3" width="26" height="26" rx="5" stroke="currentColor" strokeWidth="2" />
      <path d="M3 21 H11 L19 13 H22" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="23.5" cy="13" r="3" className="logo-mark__via" />
    </svg>
  )
}

export function Logo() {
  return (
    <span className="logo">
      <LogoMark />
      <span className="logo__word">ProtoForge</span>
    </span>
  )
}
