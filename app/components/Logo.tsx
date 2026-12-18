export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="currentColor" aria-hidden="true" className="logo-mark">
      <path d="M16 1 31 9 16 17 1 9Z" fill="#ff5a1f" />
      <path d="m1 13 15 8 15-8v5l-15 8-15-8zm0 9 9 4.8v5L1 27Z" />
    </svg>
  )
}

export function Logo() {
  return <span className="logo"><LogoMark /><span className="logo__word">ProtoForge</span></span>
}
