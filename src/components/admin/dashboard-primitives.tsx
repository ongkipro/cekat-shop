import * as React from "react";
import { AlertCircle, Inbox, Lock, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * Volum-aligned dashboard & workspace primitives.
 * Enforces the admin contract: 1px hairline border, shadow-none, 12px floor,
 * weights 400/500/600, zero icon tiles, tabular-nums.
 */

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between sm:pb-5",
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="text-xl font-semibold tracking-tight text-foreground md:text-2xl">{title}</h2>
        {description && (
          <p className="mt-1 max-w-2xl text-sm leading-5 text-muted-foreground md:leading-6">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="shrink-0">{actions}</div>}
    </header>
  );
}

export function KpiCard({
  label,
  value,
  delta,
  note,
  tooltip,
  valueClassName,
  className,
}: {
  label: string;
  value: string;
  delta?: React.ReactNode;
  note?: string;
  tooltip?: string;
  valueClassName?: string;
  className?: string;
}) {
  return (
    <Card className={cn("gap-0 overflow-hidden py-0", className)} title={tooltip}>
      <CardContent className="p-3.5 sm:p-4">
        <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
        <p
          className={cn(
            "mt-1.5 whitespace-nowrap font-semibold tabular-nums tracking-tight text-foreground sm:text-xl",
            valueClassName,
          )}
        >
          {value}
        </p>
        {(delta || note) && (
          <div className="mt-1.5 flex min-h-5 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            {delta}
            {note && (
              <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">{note}</span>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function ChartCard({
  id,
  title,
  description,
  action,
  summary,
  children,
  className,
  contentClassName,
}: {
  id: string;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  summary: string;
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <Card aria-labelledby={id} className={cn("min-w-0 gap-0 py-0", className)}>
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <CardTitle as="h3" id={id} className="text-sm font-semibold text-foreground md:text-base">
            {title}
          </CardTitle>
          {description && <CardDescription className="mt-0.5 text-xs">{description}</CardDescription>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </CardHeader>
      <CardContent className={cn("px-2 pb-3 pt-4 sm:px-4", contentClassName)}>
        <figure className="m-0">
          {children}
          <figcaption className="sr-only">{summary}</figcaption>
        </figure>
      </CardContent>
    </Card>
  );
}

export type BarListItem = {
  key: string;
  label: string;
  valueLabel: string;
  percent: number;
  barClassName?: string;
  tooltip?: string;
};

export function BarList({
  items,
  empty,
  className,
}: {
  items: BarListItem[];
  empty?: React.ReactNode;
  className?: string;
}) {
  if (items.length === 0) {
    return (
      <>
        {empty ?? (
          <p className="py-4 text-center text-xs text-muted-foreground">Belum ada data.</p>
        )}
      </>
    );
  }
  return (
    <div className={cn("space-y-3", className)}>
      {items.map((item) => (
        <div key={item.key} title={item.tooltip}>
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="truncate font-medium text-foreground">{item.label}</span>
            <span className="shrink-0 font-semibold tabular-nums text-foreground">
              {item.valueLabel}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full bg-chart-1", item.barClassName)}
              style={{ width: `${Math.max(0, Math.min(100, item.percent))}%` }}
              aria-hidden="true"
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DataState({
  variant,
  title,
  description,
  actionLabel,
  onAction,
  className,
}: {
  variant: "loading" | "empty" | "filtered-empty" | "error" | "forbidden";
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}) {
  if (variant === "loading") {
    return (
      <div
        className={cn("space-y-3 rounded-lg border border-border bg-card p-6", className)}
        aria-busy="true"
        aria-label={title ?? "Memuat data"}
      >
        <Skeleton className="h-5 w-40 rounded-md" />
        <Skeleton className="h-4 w-64 rounded-md" />
        <Skeleton className="h-24 w-full rounded-md" />
      </div>
    );
  }

  const config = {
    empty: {
      icon: Inbox,
      defaultTitle: "Belum ada data",
      frame: "border-dashed border-border bg-muted/25",
      iconClass: "text-muted-foreground",
      titleClass: "text-foreground",
      descClass: "text-muted-foreground",
    },
    "filtered-empty": {
      icon: SearchX,
      defaultTitle: "Tidak ada hasil yang cocok",
      frame: "border-dashed border-border bg-muted/25",
      iconClass: "text-muted-foreground",
      titleClass: "text-foreground",
      descClass: "text-muted-foreground",
    },
    error: {
      icon: AlertCircle,
      defaultTitle: "Data gagal dimuat",
      frame: "border-destructive/30 bg-destructive/5",
      iconClass: "text-destructive",
      titleClass: "text-foreground",
      descClass: "text-destructive",
    },
    forbidden: {
      icon: Lock,
      defaultTitle: "Akses dibatasi",
      frame: "border-border bg-muted/25",
      iconClass: "text-muted-foreground",
      titleClass: "text-foreground",
      descClass: "text-muted-foreground",
    },
  }[variant];

  const Icon = config.icon;

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      className={cn("flex flex-col items-center justify-center rounded-lg border p-6 text-center", config.frame, className)}
    >
      <Icon className={cn("size-5", config.iconClass)} aria-hidden="true" />
      <p className={cn("mt-2 text-sm font-semibold", config.titleClass)}>
        {title ?? config.defaultTitle}
      </p>
      {description && <p className={cn("mt-1 max-w-md text-xs leading-5", config.descClass)}>{description}</p>}
      {actionLabel && onAction && (
        <Button type="button" variant="outline" size="sm" onClick={onAction} className="mt-3">
          {actionLabel}
        </Button>
      )}
    </div>
  );
}
