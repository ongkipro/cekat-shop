import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { StoreMark } from "./StoreMark";
import { BookOpen, ChevronRight, Search, Sparkles } from "lucide-react";
import {
  getVisibleNavGroups,
  isAdminNavHrefActive,
  profileNavItem,
  type AdminRole,
} from "./admin-navigation";
import { CMS_VERSION } from "@/lib/version";

export function AppSidebar({
  activeMenu,
  currentPath,
  siteUrl = "",
  adminName,
  siteName,
  siteLogo,
  adminRole,
  restricted = false,
  onOpenChangelog,
  onOpenSearch,
  docsHref,
}: {
  activeMenu: string;
  currentPath: string;
  siteUrl?: string;
  adminName: string;
  siteName?: string;
  siteLogo?: string;
  adminRole: AdminRole;
  restricted?: boolean;
  onOpenChangelog?: () => void;
  onOpenSearch?: () => void;
  /** Set only for a role that may open /admin/docs. */
  docsHref?: string;
}) {
  const docsActive = Boolean(docsHref) && (currentPath === docsHref || currentPath.startsWith(`${docsHref}/`));
  const rawName = siteName || adminName;
  const storeName = rawName
    .replace(/\s+preview\s+ops$/i, "")
    .replace(/\s+preview$/i, "")
    .replace(/\s+ops$/i, "")
    .replace(/\s+dashboard$/i, "")
    .replace(/\s+cms$/i, "")
    .trim();
  const displayDomain = siteUrl.replace(/^https?:\/\//, "") || "adsbook.internal";
  const groups = restricted ? [] : getVisibleNavGroups(adminRole);

  return (
    <Sidebar variant="sidebar" collapsible="icon">
      <SidebarHeader className="gap-2 border-b border-sidebar-border px-2.5 py-2.5">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              size="lg"
              tooltip={`${storeName} Dashboard`}
              className="rounded-lg px-2 hover:bg-sidebar-accent"
            >
              <a
                href={restricted ? profileNavItem.href : "/admin/dashboard"}
                aria-label={restricted ? "Buka keamanan akun" : `Buka dashboard ${storeName}`}
              >
                <StoreMark logo={siteLogo} name={storeName} className="size-8" />
                <span className="grid min-w-0 flex-1 grid-cols-1 text-left leading-tight">
                  <span className="truncate text-sm font-semibold tracking-tight text-sidebar-foreground">
                    {storeName}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{displayDomain}</span>
                </span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        {!restricted && onOpenSearch && (
          <button
            type="button"
            onClick={onOpenSearch}
            className="flex h-8 w-full items-center gap-2 rounded-md border border-sidebar-border bg-background px-2.5 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:hidden"
          >
            <Search className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">Cari halaman…</span>
            <kbd className="rounded border border-border bg-muted px-1 font-mono text-xs text-muted-foreground">
              ⌘K
            </kbd>
          </button>
        )}
      </SidebarHeader>

      <SidebarContent className="px-2 py-2">
        {restricted && (
          <SidebarGroup className="py-1">
            <SidebarGroupLabel className="mb-0.5 h-6 px-2 text-xs font-medium text-muted-foreground">
              Keamanan akun
            </SidebarGroupLabel>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  isActive
                  tooltip={profileNavItem.label}
                  className="h-9 rounded-md px-2.5 font-medium"
                >
                  <a href={profileNavItem.href} aria-current="page">
                    <profileNavItem.icon className="size-4" aria-hidden="true" />
                    <span>{profileNavItem.label}</span>
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        )}

        {groups.map((group) => (
          <SidebarGroup key={group.label} className="py-1.5">
            <SidebarGroupLabel className="mb-0.5 h-6 px-2 text-xs font-medium text-muted-foreground">
              {group.label}
            </SidebarGroupLabel>
            <SidebarMenu>
              {group.items.map((item) => {
                const active = activeMenu === item.id;
                const children = item.children ?? [];
                const activeChild = children.find((child) =>
                  isAdminNavHrefActive(currentPath, child.href),
                );
                const overviewActive = !activeChild && isAdminNavHrefActive(currentPath, item.href);

                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      asChild
                      isActive={active}
                      tooltip={children.length > 0 ? `${item.label} · memiliki submenu` : item.label}
                      className="h-9 rounded-md px-2.5 text-sm font-normal text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground"
                    >
                      <a
                        href={item.href}
                        aria-current={overviewActive ? "page" : undefined}
                      >
                        <item.icon className="size-4 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">
                          {item.label}
                          {children.length > 0 && <span className="sr-only"> · memiliki submenu</span>}
                        </span>
                        {children.length > 0 && (
                          <ChevronRight
                            className={`ml-auto size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden ${active ? "rotate-90 text-sidebar-accent-foreground" : ""}`}
                            aria-hidden="true"
                          />
                        )}
                      </a>
                    </SidebarMenuButton>
                    {active && children.length > 0 && (
                      <SidebarMenuSub className="mr-0 gap-0.5 border-sidebar-border py-1">
                        {children.map((child) => {
                          const childActive = isAdminNavHrefActive(currentPath, child.href);

                          return (
                            <SidebarMenuSubItem key={child.href}>
                              <SidebarMenuSubButton
                                asChild
                                isActive={childActive}
                                className="h-8 rounded-md px-2 text-sm font-normal text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[active=true]:bg-sidebar-accent/80 data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground"
                              >
                                <a
                                  href={child.href}
                                  aria-current={childActive ? "page" : undefined}
                                >
                                  <span
                                    aria-hidden="true"
                                    className={`size-1.5 shrink-0 rounded-full ${childActive ? "bg-foreground" : "bg-muted-foreground/40"}`}
                                  />
                                  <span>{child.label}</span>
                                </a>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          );
                        })}
                      </SidebarMenuSub>
                    )}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter className="border-t border-sidebar-border p-2">
        <SidebarMenu className="hidden gap-1 group-data-[collapsible=icon]:flex">
          {docsHref && (
            <SidebarMenuItem>
              <SidebarMenuButton
                asChild
                isActive={docsActive}
                tooltip="Docs · API & CLI"
              >
                <a href={docsHref} aria-current={docsActive ? "page" : undefined}>
                  <BookOpen aria-hidden="true" />
                  <span>Docs</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          {onOpenChangelog && (
            <SidebarMenuItem>
              <SidebarMenuButton
                type="button"
                onClick={onOpenChangelog}
                tooltip={`What's new · AdsBookCMS v${CMS_VERSION.version}`}
              >
                <Sparkles aria-hidden="true" />
                <span>v{CMS_VERSION.version}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
        </SidebarMenu>

        <div className="space-y-2 px-1 py-0.5 group-data-[collapsible=icon]:hidden">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <img src="/images/adsbook-icon.svg" alt="" width="20" height="20" className="shrink-0 rounded-sm" />
              <span className="truncate text-xs font-semibold text-sidebar-foreground">AdsBookCMS</span>
            </div>
            <span className="shrink-0 rounded-md border border-sidebar-border bg-background px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
              v{CMS_VERSION.version}
            </span>
          </div>
          {(docsHref || onOpenChangelog) && (
            <div className={docsHref && onOpenChangelog ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-1 gap-1.5"}>
              {docsHref && (
                <a
                  href={docsHref}
                  aria-current={docsActive ? "page" : undefined}
                  className={`flex h-7 items-center justify-center gap-1.5 rounded-md border text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                    docsActive
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-sidebar-border bg-background text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  }`}
                >
                  <BookOpen className="size-3.5" aria-hidden="true" />
                  Docs
                </a>
              )}
              {onOpenChangelog && (
                <button
                  type="button"
                  onClick={onOpenChangelog}
                  className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-sidebar-border bg-background text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  What's new
                </button>
              )}
            </div>
          )}
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
