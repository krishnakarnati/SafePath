/** SafePath mark: a path between two points, with a warm "lit" stroke. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="shrink-0">
      <rect width="32" height="32" rx="9" className="fill-accent" />
      <path d="M9 23c2-6 5-4 7-8s5-5 7-6" fill="none" stroke="#fde68a" strokeWidth="3" strokeLinecap="round" />
      <circle cx="9" cy="23" r="2.5" fill="#fff" />
      <circle cx="23" cy="9" r="2.5" fill="#fff" />
    </svg>
  )
}
