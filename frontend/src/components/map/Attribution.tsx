/** Data attribution shown on the map. Always includes OpenStreetMap. */
export function Attribution({ items }: { items: string[] }) {
  const unique = Array.from(new Set(['© OpenStreetMap contributors', ...items].map((s) => s.trim()).filter(Boolean)))
  return (
    <div className="pointer-events-auto max-w-[min(100%,28rem)] rounded-md bg-surface/85 px-2 py-0.5 text-[10px] leading-4 text-muted backdrop-blur">
      {unique.join(' · ')}
    </div>
  )
}
