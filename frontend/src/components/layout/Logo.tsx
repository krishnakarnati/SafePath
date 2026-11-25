/** SafePath mark (same as public/favicon.svg): a warm "lit" path from a solid white start to a destination that glows. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" className="shrink-0">
      {/* The logo's own teal in both themes: dark mode's lighter accent would wash out the glow. */}
      <rect width="100" height="100" rx="24" fill="#0f766e" />
      <circle cx="70.2" cy="29.8" r="17.2" fill="#fde68a" fillOpacity={0.26} />
      <path d="M29.8 70.2C60.8 70.2 39.2 29.8 70.2 29.8" fill="none" stroke="#fde68a" strokeWidth="10" strokeLinecap="round" />
      <circle cx="29.8" cy="70.2" r="8.7" fill="#fff" />
      <circle cx="70.2" cy="29.8" r="8.7" fill="#fef7db" />
    </svg>
  )
}
