import * as React from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ADMIN_THEME_EVENT,
  applyAdminTheme,
  getStoredAdminTheme,
  subscribeSystemAdminTheme,
  type AdminTheme,
  type ResolvedAdminTheme,
} from "@/lib/admin-theme";
import { TOPBAR_ICON_BUTTON } from "./topbar-styles";

const THEME_OPTIONS: ReadonlyArray<{ value: AdminTheme; label: string; icon: typeof Sun }> = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export function ThemeSwitch({
  onResolvedChange,
}: {
  onResolvedChange?: (resolved: ResolvedAdminTheme) => void;
}) {
  const [theme, setTheme] = React.useState<AdminTheme>("system");

  React.useEffect(() => {
    const initial = getStoredAdminTheme();
    setTheme(initial);
    const resolved = applyAdminTheme(initial);
    onResolvedChange?.(resolved);

    const unsubscribe = subscribeSystemAdminTheme((nextResolved) => {
      onResolvedChange?.(nextResolved);
    });
    const onExternalChange = (event: Event) => {
      const detail = (event as CustomEvent<{ theme: AdminTheme; resolved: ResolvedAdminTheme }>).detail;
      if (detail?.theme) {
        setTheme(detail.theme);
        onResolvedChange?.(detail.resolved);
      }
    };
    window.addEventListener(ADMIN_THEME_EVENT, onExternalChange);
    return () => {
      unsubscribe();
      window.removeEventListener(ADMIN_THEME_EVENT, onExternalChange);
    };
  }, [onResolvedChange]);

  const handleSelect = (next: AdminTheme) => {
    setTheme(next);
    const resolved = applyAdminTheme(next);
    onResolvedChange?.(resolved);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={`${TOPBAR_ICON_BUTTON} data-[state=open]:bg-accent data-[state=open]:text-foreground`}
          aria-label="Ubah tema tampilan"
          title="Ubah tema tampilan"
        >
          <Sun className="size-[18px] dark:hidden" aria-hidden="true" />
          <Moon className="hidden size-[18px] dark:block" aria-hidden="true" />
          <span className="sr-only">Ubah tema tampilan</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-36">
        {THEME_OPTIONS.map((option) => {
          const Icon = option.icon;
          const active = theme === option.value;
          return (
            <DropdownMenuItem
              key={option.value}
              onSelect={() => handleSelect(option.value)}
            >
              <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
              <span>{option.label}</span>
              <Check
                className={`ml-auto size-4 ${active ? "opacity-100" : "opacity-0"}`}
                aria-hidden="true"
              />
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
