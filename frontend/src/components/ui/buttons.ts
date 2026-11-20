/** Shared class strings for buttons and form controls (44px minimum tap targets). */
export const btnPrimary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-accent px-5 text-[15px] font-semibold text-accent-fg transition-colors duration-150 hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-45'

export const btnSecondary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-line bg-surface px-5 text-[15px] font-medium text-fg transition-colors duration-150 hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45'

export const btnText =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-[15px] font-medium text-accent-strong transition-colors duration-150 hover:bg-accent-soft disabled:opacity-45'

// The pill is 36px tall; its tap area reaches 5px past the border above and below, into the row's padding, to make 44px.
export const chip =
  'relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm font-medium text-fg shadow-panel transition-colors duration-150 before:absolute before:inset-x-0 before:-inset-y-[5px] hover:bg-surface-2'

// Fields keep 16px text (text-base): iPhones zoom into any smaller field when it's tapped.
export const input =
  'w-full min-h-11 rounded-xl border border-line bg-surface px-3 text-base text-fg placeholder:text-muted transition-colors duration-150 focus:border-accent focus:outline-hidden focus:ring-2 focus:ring-accent/25'

export const label = 'mb-1 block text-sm font-medium text-muted'

export const iconButton =
  'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-surface-2 hover:text-fg disabled:opacity-40'

/** Round floating map control (white disc with shadow). */
export const mapButton =
  'pointer-events-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-surface text-fg shadow-float transition-colors duration-150 hover:bg-surface-2'

/** Row inside a menu/popover. */
export const menuItem =
  'flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] text-fg transition-colors duration-150 hover:bg-surface-2'
