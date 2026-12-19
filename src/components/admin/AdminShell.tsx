import * as React from "react";
import { buttonVariants } from "../ui/button";
import { Separator } from "@/components/ui/separator";
import { StoreMark } from "./StoreMark";
import { TOPBAR_ICON_BUTTON } from "./topbar-styles";
import {
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Toaster } from "@/components/ui/sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  History,
  LogOut,
  Menu,
  PanelLeft,
  Search,
  Settings,
  Store,
  UserRound,
} from "lucide-react";
import { AppSidebar } from "./AppSidebar";
import { ChangelogModal } from "./ChangelogModal";
import { NotificationBell } from "./NotificationBell";
import { OperationalStatusIcon } from "./OperationalStatusIcon";
import { ThemeSwitch } from "./ThemeSwitch";
import { CMS_VERSION } from "@/lib/version";
import { withInsightsPeriod } from "@/lib/insights-view";
import type { ResolvedAdminTheme } from "@/lib/admin-theme";
import {
  getSearchableNavItems,
  getVisibleNavGroups,
  isAdminNavHrefActive,
  profileNavItem,
  statusNavItem,
  type AdminRole,
} from "./admin-navigation";

interface AdminShellProps {
  children: React.ReactNode;
  title: string;
  adminName: string;
  siteName?: string;
  siteLogo?: string;
  activeMenu: string;
  currentPath: string;
  siteUrl: string;
  adminRole: AdminRole;
  /** Shown in the account menu's header; the session's own username. */
  adminUsername?: string;
  mustChangePassword?: boolean;
  sidebarDefaultOpen?: boolean;
}

export function AdminShell({
  children,
  title,
  adminName,
  siteName,
  siteLogo,
  activeMenu,
  currentPath,
  siteUrl,
  adminRole,
  adminUsername = "",
  mustChangePassword = false,
  sidebarDefaultOpen = true,
}: AdminShellProps) {
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const roleLabel =
    adminRole === "owner"
      ? "Owner"
      : adminRole === "admin"
        ? "Admin"
        : adminRole === "customer_service"
          ? "CS"
          : "Advertiser";
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [expandedMobileMenus, setExpandedMobileMenus] = React.useState<Set<string>>(
    () => new Set([activeMenu]),
  );
  const [isDesktop, setIsDesktop] = React.useState(false);
  const [sidebarOpen, setSidebarOpen] = React.useState(sidebarDefaultOpen);
  const [changelogOpen, setChangelogOpen] = React.useState(false);
  const [resolvedTheme, setResolvedTheme] = React.useState<ResolvedAdminTheme>("light");

  const groups = mustChangePassword ? [] : getVisibleNavGroups(adminRole);
  const docsHref =
    !mustChangePassword && (adminRole === "owner" || adminRole === "admin") ? "/admin/docs" : undefined;
  const searchItems = mustChangePassword ? [] : getSearchableNavItems(adminRole);
  const allItems = groups.flatMap((group) => group.items);
  const currentItem = [...allItems, profileNavItem, statusNavItem].find(
    (item) => item.id === activeMenu,
  );
  const mobilePrimaryIds =
    adminRole === "advertiser"
      ? ["dashboard", "products", "content", "ads"]
      : adminRole === "customer_service"
        ? ["dashboard", "orders", "shipping", "scoring"]
        : ["dashboard", "orders", "shipping", "products"];
  const mobilePrimary = (mustChangePassword ? ["profile"] : mobilePrimaryIds)
    .map((id) => [...allItems, profileNavItem].find((item) => item.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const menuIsActive = !mobilePrimary.some((item) => item.id === activeMenu);

  const handleSidebarOpenChange = React.useCallback((next: boolean) => {
    setSidebarOpen(next);
    document.cookie = `sidebar_state=${next}; path=/; max-age=604800; samesite=lax`;
  }, []);

  React.useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const wideMedia = window.matchMedia("(min-width: 1024px)");
    const updateViewport = () => setIsDesktop(media.matches);
    const onWideChange = (event: MediaQueryListEvent) => {
      if (!event.matches) setSidebarOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
    };
    updateViewport();
    if (!wideMedia.matches) setSidebarOpen(false);
    media.addEventListener("change", updateViewport);
    wideMedia.addEventListener("change", onWideChange);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      media.removeEventListener("change", updateViewport);
      wideMedia.removeEventListener("change", onWideChange);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleSearchOpenChange = (open: boolean) => {
    setSearchOpen(open);
    if (!open) setSearchQuery("");
  };

  const searchContent = (
    <>
      <div className="border-b border-border bg-muted/40 p-2">
        <div className="rounded-lg border border-input bg-card focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
          <CommandInput
            value={searchQuery}
            onValueChange={setSearchQuery}
            aria-label="Cari halaman admin"
            placeholder="Ketik nama halaman atau tugas…"
            className="h-10"
            autoFocus
          />
        </div>
      </div>
      <CommandList className="max-h-none flex-1 overflow-y-auto px-2 py-2 sm:max-h-[min(55vh,28rem)]">
        <CommandEmpty className="px-4 py-12 text-center">
          <p className="font-semibold text-foreground">Tidak ada halaman yang cocok</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Coba istilah seperti order, resi, gudang, CRM, Meta, atau payment.
          </p>
        </CommandEmpty>
        {Array.from(new Set(searchItems.map((item) => item.group))).map((groupName) => (
          <CommandGroup key={groupName} heading={groupName}>
            {searchItems
              .filter((item) => item.group === groupName)
              .map((item) => (
                <CommandItem
                  key={`${item.href}-${item.label}`}
                  value={`${item.label} ${item.description} ${item.keywords} ${item.group}`}
                  onSelect={() => {
                    handleSearchOpenChange(false);
                    window.location.assign(
                      withInsightsPeriod(item.href, window.location.pathname, window.location.search),
                    );
                  }}
                  className="min-h-12 px-3 py-2"
                >
                  <item.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{item.label}</span>
                    <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" aria-hidden="true" />
                </CommandItem>
              ))}
          </CommandGroup>
        ))}
      </CommandList>
      <div className="hidden items-center justify-between border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground sm:flex">
        <span>↑↓ Pilih hasil</span>
        <span>Enter untuk buka · Esc untuk tutup</span>
      </div>
    </>
  );

  return (
    <TooltipProvider>
      <SidebarProvider open={sidebarOpen} onOpenChange={handleSidebarOpenChange}>
        <AppSidebar
          adminName={adminName}
          siteName={siteName}
          siteLogo={siteLogo}
          activeMenu={activeMenu}
          currentPath={currentPath}
          siteUrl={siteUrl}
          adminRole={adminRole}
          restricted={mustChangePassword}
          onOpenChangelog={() => setChangelogOpen(true)}
          onOpenSearch={!mustChangePassword ? () => setSearchOpen(true) : undefined}
          docsHref={docsHref}
        />
        <SidebarInset className="min-w-0 bg-background">
          <header className="admin-topbar sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background/95 px-3 backdrop-blur-sm md:px-5">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className={`${TOPBAR_ICON_BUTTON} md:hidden`}
                aria-label="Buka menu navigasi"
              >
                <Menu className="size-5" aria-hidden="true" />
              </button>
              <a
                href={mustChangePassword ? "/admin/profile" : "/admin/dashboard"}
                className="hidden size-8 shrink-0 items-center justify-center sm:flex md:hidden"
                aria-label={mustChangePassword ? "Keamanan akun" : `Dashboard ${adminName}`}
              >
                <StoreMark logo={siteLogo} name={siteName || adminName} className="size-8" />
              </a>
              <button
                type="button"
                onClick={() => handleSidebarOpenChange(!sidebarOpen)}
                className={`${TOPBAR_ICON_BUTTON} hidden md:grid`}
                aria-label={sidebarOpen ? "Ciutkan sidebar" : "Lebarkan sidebar"}
                aria-expanded={sidebarOpen}
                title={sidebarOpen ? "Ciutkan sidebar (⌘B)" : "Lebarkan sidebar (⌘B)"}
              >
                <PanelLeft className="size-[18px]" aria-hidden="true" />
              </button>
              <Separator orientation="vertical" className="hidden h-4 md:block" />
              <div className="flex min-w-0 items-baseline gap-2.5">
                <h1 className="truncate text-sm font-semibold tracking-tight text-foreground md:text-base">
                  {title}
                </h1>
                {currentItem?.description && (
                  <p className="hidden truncate text-xs text-muted-foreground xl:block">
                    {currentItem.description}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
              {!mustChangePassword && (
                <button
                  type="button"
                  onClick={() => setSearchOpen(true)}
                  className={`${TOPBAR_ICON_BUTTON} ${sidebarOpen ? "md:hidden" : ""}`}
                  aria-label="Cari halaman admin (Ctrl+K)"
                  title="Cari halaman admin (⌘K)"
                >
                  <Search className="size-[18px]" aria-hidden="true" />
                </button>
              )}
              {!mustChangePassword && (
                <a
                  href="/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({
                    variant: "ghost",
                    size: "sm",
                    className: "hidden text-muted-foreground hover:text-foreground xl:inline-flex",
                  })}
                >
                  Storefront <ArrowUpRight className="size-3.5" aria-hidden="true" />
                </a>
              )}
              {!mustChangePassword && (
                <Separator orientation="vertical" className="mx-1 hidden h-4 xl:block" />
              )}
              {!mustChangePassword && adminRole !== "advertiser" && <NotificationBell />}
              {!mustChangePassword && (adminRole === "owner" || adminRole === "admin") && (
                <OperationalStatusIcon active={activeMenu === "status"} />
              )}
              <ThemeSwitch onResolvedChange={setResolvedTheme} />
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={`ml-1 flex h-9 shrink-0 items-center gap-2 rounded-full pl-0.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 lg:pr-2.5 data-[state=open]:bg-accent ${
                    activeMenu === "profile"
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                  aria-label={`Menu akun (${roleLabel})`}
                >
                  <span
                    className="grid size-8 place-items-center rounded-full bg-primary text-primary-foreground"
                    aria-hidden="true"
                  >
                    <UserRound className="size-4" />
                  </span>
                  {!mustChangePassword && (
                    <span className="hidden text-sm font-medium text-foreground lg:inline">
                      {roleLabel}
                    </span>
                  )}
                  <ChevronDown className="hidden size-3.5 text-muted-foreground lg:block" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={8} className="w-60">
                  <DropdownMenuLabel className="flex items-center gap-2.5 py-2">
                    <span
                      className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
                      aria-hidden="true"
                    >
                      <UserRound className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-foreground">
                        {adminUsername || roleLabel}
                      </span>
                      <span className="block truncate text-xs font-normal text-muted-foreground">
                        {roleLabel} · {siteName || adminName}
                      </span>
                    </span>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem asChild>
                      <a href={profileNavItem.href}>
                        <UserRound aria-hidden="true" />
                        {mustChangePassword ? "Keamanan akun" : "Profil & keamanan"}
                      </a>
                    </DropdownMenuItem>
                    {!mustChangePassword && allItems.some((item) => item.id === "settings") && (
                      <DropdownMenuItem asChild>
                        <a href="/admin/settings/store">
                          <Settings aria-hidden="true" />
                          Pengaturan toko
                        </a>
                      </DropdownMenuItem>
                    )}
                    {!mustChangePassword && (
                      <DropdownMenuItem asChild>
                        <a href="/" target="_blank" rel="noopener noreferrer">
                          <Store aria-hidden="true" />
                          Lihat storefront
                          <ArrowUpRight className="ml-auto text-muted-foreground" aria-hidden="true" />
                        </a>
                      </DropdownMenuItem>
                    )}
                    {docsHref && (
                      <DropdownMenuItem asChild>
                        <a href={docsHref}>
                          <BookOpen aria-hidden="true" />
                          Docs API & CLI
                        </a>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => setChangelogOpen(true)}>
                      <History aria-hidden="true" />
                      What's new
                      <span className="ml-auto font-mono text-xs text-muted-foreground">
                        v{CMS_VERSION.version}
                      </span>
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <form method="POST" action="/api/admin/logout" data-logout-form>
                    <DropdownMenuItem
                      asChild
                      variant="destructive"
                      onSelect={(event) => event.preventDefault()}
                    >
                      <button type="submit" className="w-full">
                        <LogOut aria-hidden="true" />
                        Keluar
                      </button>
                    </DropdownMenuItem>
                  </form>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {mustChangePassword && (
            <div
              role="status"
              className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-3 text-sm text-amber-900 dark:text-amber-200 md:px-6"
            >
              <div className="mx-auto flex w-full max-w-[1560px] items-start gap-3">
                <span className="mt-1 size-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                <p className="leading-5">
                  <strong className="font-semibold">Amankan akun sebelum melanjutkan.</strong> Ganti password bawaan; menu operasional akan terbuka setelah Anda login kembali.
                </p>
              </div>
            </div>
          )}

          <div
            id="admin-main"
            tabIndex={-1}
            className="admin-main min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] pt-4 md:px-6 md:pb-8 md:pt-6 xl:px-8"
          >
            {/* The one page-width contract: every admin page fills this box, so the
                header and content edges line up across menus. Pages do not set
                their own max-width. */}
            <div className="mx-auto w-full max-w-[1560px]">{children}</div>
          </div>

          <nav
            aria-label="Navigasi utama mobile"
            className="admin-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur-md md:hidden"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <div className="grid h-16 items-stretch" style={{ gridTemplateColumns: `repeat(${mobilePrimary.length + 1}, minmax(0, 1fr))` }}>
              {mobilePrimary.map((item) => {
                const active = activeMenu === item.id;
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    aria-current={isAdminNavHrefActive(currentPath, item.href) ? "page" : undefined}
                    className={`group flex min-w-0 flex-col items-center justify-center gap-1 px-1 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                      active ? "font-medium text-foreground" : "font-normal text-muted-foreground"
                    }`}
                  >
                    <span
                      className={`relative grid size-8 place-items-center rounded-md ${
                        active ? "bg-accent text-foreground" : ""
                      }`}
                    >
                      <item.icon className="size-[19px]" aria-hidden="true" />
                    </span>
                    <span className="w-full truncate text-center">{item.shortLabel ?? item.label}</span>
                  </a>
                );
              })}
              <button
                id="admin-mobile-menu-trigger"
                type="button"
                onClick={() => setMenuOpen(true)}
                aria-current={menuIsActive ? "page" : undefined}
                className={`flex min-w-0 flex-col items-center justify-center gap-1 px-1 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                  menuIsActive ? "font-medium text-foreground" : "font-normal text-muted-foreground"
                }`}
                aria-label={mustChangePassword ? "Buka menu akun" : "Buka semua menu"}
              >
                <span
                  className={`relative grid size-8 place-items-center rounded-md ${
                    menuIsActive ? "bg-accent text-foreground" : ""
                  }`}
                >
                  <Menu className="size-[19px]" aria-hidden="true" />
                </span>
                <span>Menu</span>
              </button>
            </div>
          </nav>
        </SidebarInset>

        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetContent
            side="bottom"
            className="max-h-[86dvh] gap-0 overflow-hidden rounded-t-xl border-border bg-background p-0 md:hidden"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              document.getElementById("admin-mobile-menu-trigger")?.focus();
            }}
          >
            <SheetHeader className="border-b border-border px-4 pb-3 pt-4 text-left">
              <SheetTitle className="text-base font-semibold tracking-tight text-foreground">
                {mustChangePassword ? "Keamanan akun" : "Semua menu"}
              </SheetTitle>
              <SheetDescription className="text-xs">
                {mustChangePassword
                  ? "Ganti password bawaan atau akhiri sesi ini."
                  : "Pilih workspace yang ingin dikelola."}
              </SheetDescription>
            </SheetHeader>
            <div className="overflow-y-auto overscroll-contain px-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-2">
              {groups.map((group) => (
                <section key={group.label} className="mb-3">
                  <h2 className="px-2 pb-1.5 text-xs font-medium text-muted-foreground">{group.label}</h2>
                  <div className="overflow-hidden rounded-lg border border-border bg-card">
                    {group.items.map((item) => {
                      const active = activeMenu === item.id;
                      const hasChildren = Boolean(item.children?.length);
                      const expanded = hasChildren && expandedMobileMenus.has(item.id);
                      const activeChild = item.children?.find((child) =>
                        isAdminNavHrefActive(currentPath, child.href),
                      );
                      return (
                        <div key={item.id} className="border-b border-border last:border-b-0">
                          <div
                            className={`flex min-h-13 items-center gap-2 px-3 py-2 active:bg-accent ${
                              active ? "bg-accent/60" : ""
                            }`}
                          >
                            <a
                              href={item.href}
                              aria-current={
                                !activeChild && isAdminNavHrefActive(currentPath, item.href)
                                  ? "page"
                                  : undefined
                              }
                              className="flex min-w-0 flex-1 items-center gap-3"
                            >
                              <item.icon
                                className={`size-4 shrink-0 ${active ? "text-foreground" : "text-muted-foreground"}`}
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1">
                                <span
                                  className={`block truncate text-sm text-foreground ${active ? "font-medium" : "font-normal"}`}
                                >
                                  {item.label}
                                </span>
                                <span className="block truncate text-xs text-muted-foreground">
                                  {item.description}
                                </span>
                              </span>
                              {!hasChildren && (
                                <ChevronRight className="size-4 shrink-0 text-muted-foreground/50" aria-hidden="true" />
                              )}
                            </a>
                            {hasChildren && (
                              <button
                                type="button"
                                className="grid size-9 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                aria-label={`${expanded ? "Tutup" : "Buka"} submenu ${item.label}`}
                                aria-expanded={expanded}
                                aria-controls={`mobile-submenu-${item.id}`}
                                onClick={() =>
                                  setExpandedMobileMenus((current) => {
                                    const next = new Set(current);
                                    if (next.has(item.id)) next.delete(item.id);
                                    else next.add(item.id);
                                    return next;
                                  })
                                }
                              >
                                <ChevronRight
                                  className={`size-4 ${expanded ? "rotate-90" : ""}`}
                                  aria-hidden="true"
                                />
                              </button>
                            )}
                          </div>
                          {item.children && expanded && (
                            <div
                              id={`mobile-submenu-${item.id}`}
                              className="bg-muted/40 pb-1.5 pl-10 pr-3 pt-0"
                            >
                              {item.children.map((child) => {
                                const childActive = isAdminNavHrefActive(currentPath, child.href);
                                return (
                                  <a
                                    key={child.href}
                                    href={child.href}
                                    aria-current={childActive ? "page" : undefined}
                                    className={`flex min-h-11 items-center justify-between gap-3 border-t border-border py-1.5 text-sm active:bg-accent ${
                                      childActive
                                        ? "font-medium text-foreground"
                                        : "font-normal text-muted-foreground"
                                    }`}
                                  >
                                    <span className="truncate">{child.label}</span>
                                    <ChevronRight
                                      className="size-3.5 shrink-0 text-muted-foreground/50"
                                      aria-hidden="true"
                                    />
                                  </a>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
              <a
                href={profileNavItem.href}
                className="mb-2 flex min-h-13 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"
              >
                <profileNavItem.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-normal text-foreground">{profileNavItem.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {profileNavItem.description}
                  </span>
                </span>
                <ChevronRight className="size-4 text-muted-foreground/50" aria-hidden="true" />
              </a>
              {docsHref && (
                <a
                  href={docsHref}
                  className="mb-2 flex min-h-13 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"
                >
                  <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-normal text-foreground">Docs</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      API key, Headless API, Operations API, CLI
                    </span>
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground/50" aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setChangelogOpen(true);
                }}
                className="mb-2 flex min-h-13 w-full items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left active:bg-accent"
              >
                <History className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-normal text-foreground">What's new</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    AdsBookCMS v{CMS_VERSION.version}
                  </span>
                </span>
                <ChevronRight className="size-4 text-muted-foreground/50" aria-hidden="true" />
              </button>
            </div>
          </SheetContent>
        </Sheet>

        {!mustChangePassword &&
          (isDesktop ? (
            <CommandDialog
              open={searchOpen}
              onOpenChange={handleSearchOpenChange}
              title="Pencarian admin"
              description="Cari halaman dan pengaturan yang tersedia untuk akun ini."
              showCloseButton
            >
              <div className="border-b border-border px-4 py-3 pr-12">
                <h2 className="text-sm font-semibold tracking-tight text-foreground">Pencarian admin</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Cari order, pengiriman, produk, tracking, atau pengaturan.
                </p>
              </div>
              {searchContent}
            </CommandDialog>
          ) : (
            <Sheet open={searchOpen} onOpenChange={handleSearchOpenChange}>
              <SheetContent
                side="bottom"
                style={{ height: "min(82dvh, 42rem)" }}
                className="max-h-[calc(100dvh-env(safe-area-inset-top))] gap-0 overflow-hidden rounded-t-xl border-border bg-background p-0"
              >
                <SheetHeader className="border-b border-border px-4 pb-3 pt-4 pr-12 text-left">
                  <SheetTitle className="text-base font-semibold tracking-tight text-foreground">
                    Pencarian admin
                  </SheetTitle>
                  <SheetDescription className="text-xs">
                    Cari order, pengiriman, produk, tracking, atau pengaturan.
                  </SheetDescription>
                </SheetHeader>
                <Command className="h-auto! min-h-0 flex-1 rounded-none!">{searchContent}</Command>
              </SheetContent>
            </Sheet>
          ))}
        <ChangelogModal open={changelogOpen} onOpenChange={setChangelogOpen} />
        <Toaster position="top-center" theme={resolvedTheme} />
      </SidebarProvider>
    </TooltipProvider>
  );
}
