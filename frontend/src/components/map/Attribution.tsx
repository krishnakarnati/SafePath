/** Data attribution: one short muted line (full licence text lives in About). */
export function Attribution({ items }: { items: string[] }) {
  // Keep only the part before any parenthesised licence note, e.g. "… Open Data (Open Government Licence …)".
  const short = Array.from(
    new Set(['© OpenStreetMap contributors', ...items].map((s) => s.replace(/\s*\(.*\)\s*$/, '').trim()).filter(Boolean)),
  )
  return (
    <p
      className="pointer-events-auto max-w-full rounded bg-surface/90 px-1.5 text-[11px] leading-4 text-muted"
      title={items.join(' · ')}
    >
      {short.join(' · ')}
    </p>
  )
}
