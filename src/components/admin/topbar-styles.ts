/**
 * The admin topbar's icon controls (bell, status, theme, profile, mobile search):
 * borderless and shadowless so the bar stays quiet; semantic Light/Dark tokens
 * keep every control consistent across themes.
 */
export const TOPBAR_ICON_BUTTON =
  "relative grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

/** The count on a topbar icon: small, ringed with background so it reads in Light & Dark. */
export const TOPBAR_BADGE =
  "absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 text-xs font-semibold leading-none text-white ring-2 ring-background";
