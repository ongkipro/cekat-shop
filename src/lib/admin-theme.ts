export type AdminTheme = "light" | "dark" | "system";
export type ResolvedAdminTheme = "light" | "dark";

export const ADMIN_THEME_STORAGE_KEY = "adsbook_admin_theme";
export const ADMIN_THEME_EVENT = "adsbookcms:theme-change";

export function normalizeAdminTheme(value: unknown): AdminTheme {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export function getStoredAdminTheme(): AdminTheme {
  if (typeof window === "undefined") return "system";
  try {
    return normalizeAdminTheme(window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function getSystemAdminTheme(): ResolvedAdminTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveAdminTheme(theme: AdminTheme): ResolvedAdminTheme {
  return theme === "system" ? getSystemAdminTheme() : theme;
}

export function applyAdminTheme(theme: AdminTheme): ResolvedAdminTheme {
  const normalized = normalizeAdminTheme(theme);
  const resolved = resolveAdminTheme(normalized);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, normalized);
    } catch {
      /* storage unavailable */
    }
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.dataset.theme = normalized;
    window.dispatchEvent(
      new CustomEvent<{ theme: AdminTheme; resolved: ResolvedAdminTheme }>(ADMIN_THEME_EVENT, {
        detail: { theme: normalized, resolved },
      }),
    );
  }
  return resolved;
}

export function subscribeSystemAdminTheme(onChange: (resolved: ResolvedAdminTheme) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const handleChange = () => {
    if (getStoredAdminTheme() !== "system") return;
    const resolved = media.matches ? "dark" : "light";
    document.documentElement.classList.toggle("dark", resolved === "dark");
    onChange(resolved);
  };
  media.addEventListener("change", handleChange);
  return () => media.removeEventListener("change", handleChange);
}
