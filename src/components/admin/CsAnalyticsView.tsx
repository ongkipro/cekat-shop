import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownUp,
  Clock,
  Download,
  ExternalLink,
  Settings2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { BarList, ChartCard, DataState, KpiCard, type BarListItem } from "./dashboard-primitives";
import { FilterSelect } from "./filter-bar";
import {
  insightsCsOrderLink,
  insightsMoney as money,
  insightsNumber as number,
  insightsPercent as percent,
} from "../../lib/insights-view";
import {
  CS_SLA_CLOSING_MAX,
  CS_SLA_CLOSING_MIN,
  CS_SLA_RESPONSE_MAX,
  CS_SLA_RESPONSE_MIN,
  formatSlaDuration,
  type CsSlaConfig,
} from "../../lib/cs-sla";
import { cn } from "../../lib/utils";
import type { csPerformanceReport, CsPerformanceRow } from "../../lib/insights";
import type { CsChartMetric } from "./CsAnalyticsChart";

type CsPerfData = Awaited<ReturnType<typeof csPerformanceReport>>["data"];

const CsChart = lazy(() =>
  import("./CsAnalyticsChart").catch(() => ({
    default: function CsChartUnavailable() {
      return (
        <div role="alert" className="flex h-64 flex-col items-start justify-center gap-3 text-sm">
          <p>Grafik belum dapat dimuat. Ringkasan dan tabel performa CS tetap tersedia di bawah.</p>
          <Button variant="outline" onClick={() => window.location.reload()}>
            Muat ulang grafik
          </Button>
        </div>
      );
    },
  })),
);

const RESPONSE_PRESETS = [3, 5, 10, 15, 30, 60] as const;
const CLOSING_PRESETS = [30, 60, 120, 240] as const;

type CsSortKey =
  | "revenue"
  | "response_sla_rate"
  | "avg_response_minutes"
  | "closing_rate"
  | "total_orders"
  | "overdue_unfollowed";

const SORT_OPTIONS: Array<{ value: CsSortKey; label: string }> = [
  { value: "revenue", label: "Omzet tertinggi" },
  { value: "response_sla_rate", label: "SLA Respon tertinggi" },
  { value: "avg_response_minutes", label: "Respon tercepat" },
  { value: "closing_rate", label: "Closing rate tertinggi" },
  { value: "total_orders", label: "Order terbanyak" },
  { value: "overdue_unfollowed", label: "Lewat SLA terbanyak" },
];

const CHART_METRICS: Array<{ key: CsChartMetric; label: string }> = [
  { key: "sla_rate", label: "SLA %" },
  { key: "avg_response_minutes", label: "Avg Respon" },
  { key: "orders_closing", label: "Order & Closing" },
  { key: "revenue", label: "Omzet" },
];

const headCell = "px-3 text-xs uppercase tracking-wide text-muted-foreground";
const nameHead = cn(headCell, "sticky left-0 z-[1] bg-muted");
const numHead = cn(headCell, "text-right");
const numCell = "px-3 text-right tabular-nums";
const pinned = "sticky left-0 z-[1] bg-card [tr:hover>&]:bg-muted";
const nameCell = cn(pinned, "min-w-52 max-w-80 whitespace-normal px-3");

function slaTone(rate: number, hasEligible: boolean) {
  if (!hasEligible) {
    return {
      text: "text-muted-foreground",
      bar: "bg-muted-foreground/30",
      dot: "bg-muted-foreground/40",
      label: "Belum ada sampel",
    };
  }
  if (rate >= 85) {
    return {
      text: "text-emerald-700 dark:text-emerald-400",
      bar: "bg-emerald-600 dark:bg-emerald-500",
      dot: "bg-emerald-600 dark:bg-emerald-400",
      label: "On track",
    };
  }
  if (rate >= 65) {
    return {
      text: "text-amber-700 dark:text-amber-400",
      bar: "bg-amber-500",
      dot: "bg-amber-500",
      label: "Perlu pantau",
    };
  }
  return {
    text: "text-rose-700 dark:text-rose-400",
    bar: "bg-rose-600 dark:bg-rose-500",
    dot: "bg-rose-600 dark:bg-rose-400",
    label: "Di bawah target",
  };
}

function formatWibShort(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(date)} WIB`;
}

function csvEscape(value: string | number | null | undefined): string {
  const str = String(value ?? "");
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function exportCsCsv(rows: CsPerformanceRow[], sla: CsSlaConfig) {
  const headers = [
    "CS / WhatsApp",
    "Operator",
    "Phone",
    "Total Orders",
    "Abandoned Leads",
    "Followed Up",
    "Belum FU",
    "Lewat SLA (Belum FU)",
    "Follow-Up Rate (%)",
    `SLA Respon <= ${sla.response_target_minutes}m (%)`,
    "Avg Response (menit)",
    "Median Response (menit)",
    "Closing",
    "Closing Rate (%)",
    `SLA Closing <= ${sla.closing_target_minutes}m (%)`,
    "Avg Closing (menit)",
    "Batal",
    "RTS (%)",
    "COD",
    "Prepaid",
    "Omzet (Rp)",
    "AOV (Rp)",
    "Kuota Hari Ini",
    "Limit Harian",
  ];
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((row) =>
      [
        row.label,
        row.operator_username ?? "",
        row.phone ?? "",
        row.total_orders,
        row.abandoned_leads,
        row.followed_orders,
        row.unfollowed_orders,
        row.overdue_unfollowed,
        row.follow_up_rate,
        row.response_sla_rate,
        row.avg_response_minutes ?? "",
        row.median_response_minutes ?? "",
        row.closing_orders,
        row.closing_rate,
        row.closing_sla_rate,
        row.avg_closing_minutes ?? "",
        row.cancelled_orders,
        row.rts_rate,
        row.cod_orders,
        row.prepaid_orders,
        row.revenue,
        row.aov,
        row.today_used,
        row.daily_lead_limit,
      ]
        .map(csvEscape)
        .join(","),
    ),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `analitik-cs-sla-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function CsAnalyticsView({
  data,
  query,
  mayReadOrders,
  mayManageSla,
  onReload,
  onReset,
}: {
  data: CsPerfData;
  query: string;
  mayReadOrders: boolean;
  mayManageSla: boolean;
  onReload: () => void;
  onReset: () => void;
}) {
  const sla = data.sla_config;
  const totals = data.totals;

  const [slaPanelOpen, setSlaPanelOpen] = useState(false);
  const [responseMinutes, setResponseMinutes] = useState(String(sla.response_target_minutes));
  const [closingMinutes, setClosingMinutes] = useState(String(sla.closing_target_minutes));
  const [workHoursEnabled, setWorkHoursEnabled] = useState(sla.work_hours_enabled);
  const [workStart, setWorkStart] = useState(sla.work_start);
  const [workEnd, setWorkEnd] = useState(sla.work_end);
  const [savingSla, setSavingSla] = useState(false);
  const [slaError, setSlaError] = useState("");
  const [slaNotice, setSlaNotice] = useState("");

  const [chartMetric, setChartMetric] = useState<CsChartMetric>("sla_rate");
  const [sortBy, setSortBy] = useState<CsSortKey>("revenue");
  const [showAllOverdue, setShowAllOverdue] = useState(false);

  useEffect(() => {
    setResponseMinutes(String(sla.response_target_minutes));
    setClosingMinutes(String(sla.closing_target_minutes));
    setWorkHoursEnabled(sla.work_hours_enabled);
    setWorkStart(sla.work_start);
    setWorkEnd(sla.work_end);
  }, [
    sla.response_target_minutes,
    sla.closing_target_minutes,
    sla.work_hours_enabled,
    sla.work_start,
    sla.work_end,
  ]);

  const sortedRows = useMemo(() => {
    const copy = [...data.rows];
    copy.sort((a, b) => {
      if (sortBy === "avg_response_minutes") {
        const left = a.avg_response_minutes ?? Number.POSITIVE_INFINITY;
        const right = b.avg_response_minutes ?? Number.POSITIVE_INFINITY;
        if (left !== right) return left - right;
        return b.total_orders - a.total_orders;
      }
      const diff = Number(b[sortBy]) - Number(a[sortBy]);
      if (diff !== 0) return diff;
      return b.revenue - a.revenue;
    });
    return copy;
  }, [data.rows, sortBy]);

  const bucketItems: BarListItem[] = useMemo(() => {
    const colorByKey: Record<string, string> = {
      within_sla: "bg-emerald-600 dark:bg-emerald-500",
      near_breach: "bg-amber-500",
      breached: "bg-rose-600 dark:bg-rose-500",
      overdue_unfollowed: "bg-rose-700 dark:bg-rose-400",
      pending_within_sla: "bg-muted-foreground/50",
    };
    return data.response_buckets.map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      valueLabel: `${number(bucket.count)} (${percent(bucket.share)})`,
      percent: bucket.share,
      barClassName: colorByKey[bucket.key],
    }));
  }, [data.response_buckets]);

  async function saveSlaSettings(event: { preventDefault: () => void }) {
    event.preventDefault();
    setSlaError("");
    setSlaNotice("");
    const parsedResponse = Number.parseInt(responseMinutes, 10);
    const parsedClosing = Number.parseInt(closingMinutes, 10);
    if (
      !Number.isInteger(parsedResponse) ||
      parsedResponse < CS_SLA_RESPONSE_MIN ||
      parsedResponse > CS_SLA_RESPONSE_MAX
    ) {
      setSlaError(
        `Target SLA respon harus antara ${CS_SLA_RESPONSE_MIN} sampai ${CS_SLA_RESPONSE_MAX} menit.`,
      );
      return;
    }
    if (
      !Number.isInteger(parsedClosing) ||
      parsedClosing < CS_SLA_CLOSING_MIN ||
      parsedClosing > CS_SLA_CLOSING_MAX
    ) {
      setSlaError(
        `Target SLA closing harus antara ${CS_SLA_CLOSING_MIN} sampai ${CS_SLA_CLOSING_MAX} menit.`,
      );
      return;
    }

    setSavingSla(true);
    try {
      const response = await fetch("/api/admin/insights/cs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          response_target_minutes: parsedResponse,
          closing_target_minutes: parsedClosing,
          work_hours_enabled: workHoursEnabled,
          work_start: workStart,
          work_end: workEnd,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      if (!response.ok) {
        const msg = payload.error || "Gagal menyimpan target SLA CS.";
        setSlaError(msg);
        toast.error(msg);
        return;
      }
      const okMsg = payload.message || "Target SLA CS berhasil diperbarui.";
      setSlaNotice(okMsg);
      toast.success(okMsg);
      setSlaPanelOpen(false);
      onReload();
    } catch {
      const msg = "Gagal terhubung ke server saat menyimpan target SLA.";
      setSlaError(msg);
      toast.error(msg);
    } finally {
      setSavingSla(false);
    }
  }

  const slaEligible = totals.responded_measured + totals.overdue_unfollowed;
  const globalSlaTone = slaTone(totals.response_sla_rate, slaEligible > 0);
  const codShare =
    totals.total_orders > 0
      ? Math.round((totals.cod_orders / totals.total_orders) * 100)
      : 0;
  const quotaText = (row: CsPerformanceRow) => {
    if (row.whatsapp_id === null) return "—";
    return row.daily_lead_limit > 0
      ? `${number(row.today_used)} / ${number(row.daily_lead_limit)}`
      : `${number(row.today_used)} / ∞`;
  };
  const visibleOverdue = showAllOverdue ? data.overdue_queue : data.overdue_queue.slice(0, 5);

  return (
    <section className="flex min-w-0 flex-col gap-5" aria-label="Analitik Performa CS dan SLA">
      {/* 1. Target SLA Control Strip */}
      <Card className="gap-0 py-0">
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
              <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                <Clock className="size-4 text-muted-foreground" aria-hidden="true" />
                Target SLA aktif
              </span>
              <span className="tabular-nums text-foreground">
                Respon ≤ <strong className="font-semibold">{number(sla.response_target_minutes)} mnt</strong>
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="tabular-nums text-foreground">
                Closing ≤ <strong className="font-semibold">{formatSlaDuration(sla.closing_target_minutes)}</strong>
              </span>
              <span className="text-muted-foreground">·</span>
              <span className="text-xs text-muted-foreground">
                {sla.work_hours_enabled
                  ? `Jam kerja ${sla.work_start}–${sla.work_end} WIB`
                  : "Mode 24 jam penuh"}
              </span>
            </div>
            {mayManageSla && (
              <Button
                type="button"
                variant={slaPanelOpen ? "secondary" : "outline"}
                size="sm"
                aria-expanded={slaPanelOpen}
                onClick={() => {
                  setSlaError("");
                  setSlaNotice("");
                  setSlaPanelOpen((open) => !open);
                }}
              >
                <Settings2 aria-hidden="true" />
                {slaPanelOpen ? "Tutup Pengaturan SLA" : "Atur Target SLA"}
              </Button>
            )}
          </div>

          {slaNotice && (
            <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
              {slaNotice}
            </p>
          )}

          {slaPanelOpen && mayManageSla && (
            <form
              onSubmit={saveSlaSettings}
              className="grid grid-cols-1 gap-4 border-t border-border pt-4 lg:grid-cols-12"
            >
              <div className="flex flex-col gap-2 lg:col-span-4">
                <label htmlFor="sla-response-minutes" className="text-xs font-medium text-foreground">
                  Target SLA Respon Pertama (menit)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="sla-response-minutes"
                    type="number"
                    min={CS_SLA_RESPONSE_MIN}
                    max={CS_SLA_RESPONSE_MAX}
                    value={responseMinutes}
                    onChange={(event) => setResponseMinutes(event.target.value)}
                    className="w-24 tabular-nums"
                    required
                  />
                  <span className="text-xs text-muted-foreground">menit (order → FU WA pertama)</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {RESPONSE_PRESETS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      variant={Number(responseMinutes) === preset ? "default" : "outline"}
                      onClick={() => setResponseMinutes(String(preset))}
                    >
                      {preset} mnt
                    </Button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2 lg:col-span-4">
                <label htmlFor="sla-closing-minutes" className="text-xs font-medium text-foreground">
                  Target SLA Closing (menit)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="sla-closing-minutes"
                    type="number"
                    min={CS_SLA_CLOSING_MIN}
                    max={CS_SLA_CLOSING_MAX}
                    value={closingMinutes}
                    onChange={(event) => setClosingMinutes(event.target.value)}
                    className="w-24 tabular-nums"
                    required
                  />
                  <span className="text-xs text-muted-foreground">menit (order → status Closing)</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CLOSING_PRESETS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      variant={Number(closingMinutes) === preset ? "default" : "outline"}
                      onClick={() => setClosingMinutes(String(preset))}
                    >
                      {formatSlaDuration(preset)}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-2 lg:col-span-4">
                <span className="text-xs font-medium text-foreground">Jendela Waktu SLA (WIB)</span>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    id="sla-work-hours-enabled"
                    type="checkbox"
                    checked={workHoursEnabled}
                    onChange={(event) => setWorkHoursEnabled(event.target.checked)}
                    className="size-4 accent-foreground"
                  />
                  <span>Hitung SLA hanya di jam kerja WIB</span>
                </label>
                {workHoursEnabled ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="sla-work-start"
                      type="time"
                      aria-label="Jam mulai kerja WIB"
                      value={workStart}
                      onChange={(event) => setWorkStart(event.target.value)}
                      className="w-32 tabular-nums"
                      required
                    />
                    <span className="text-xs text-muted-foreground">sampai</span>
                    <Input
                      id="sla-work-end"
                      type="time"
                      aria-label="Jam selesai kerja WIB"
                      value={workEnd}
                      onChange={(event) => setWorkEnd(event.target.value)}
                      className="w-32 tabular-nums"
                      required
                    />
                    <span className="text-xs text-muted-foreground">WIB</span>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    SLA dihitung 24 jam penuh sejak order masuk. Aktifkan jam kerja agar order malam baru dihitung saat shift pagi buka.
                  </p>
                )}
              </div>

              {slaError && (
                <p role="alert" className="text-xs font-medium text-destructive lg:col-span-12">
                  {slaError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3 lg:col-span-12">
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingSla}
                  onClick={() => {
                    setResponseMinutes(String(sla.response_target_minutes));
                    setClosingMinutes(String(sla.closing_target_minutes));
                    setWorkHoursEnabled(sla.work_hours_enabled);
                    setWorkStart(sla.work_start);
                    setWorkEnd(sla.work_end);
                    setSlaError("");
                    setSlaPanelOpen(false);
                  }}
                >
                  Batal
                </Button>
                <Button type="submit" disabled={savingSla}>
                  {savingSla ? "Menyimpan..." : "Simpan Target SLA"}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {data.rows.length === 0 ? (
        <DataState
          variant="empty"
          title="Belum ada data CS pada periode ini"
          description="Tambahkan nomor WhatsApp CS di Pengaturan atau ubah rentang tanggal untuk melihat performa dan kepatuhan SLA tim CS."
          actionLabel="Reset filter"
          onAction={onReset}
        />
      ) : (
        <>
          {/* 2. Executive KPI Bento Row */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <KpiCard
              label="SLA Respon"
              value={slaEligible > 0 ? percent(totals.response_sla_rate) : "—"}
              valueClassName={globalSlaTone.text}
              note={
                slaEligible > 0
                  ? `${number(totals.within_response_sla)}/${number(slaEligible)} order · ${globalSlaTone.label}`
                  : `Target ≤ ${sla.response_target_minutes} mnt`
              }
            />
            <KpiCard
              label="Avg Respon (FRT)"
              value={formatSlaDuration(totals.avg_response_minutes)}
              note={
                totals.responded_measured > 0
                  ? `Med ${formatSlaDuration(totals.median_response_minutes)} · P90 ${formatSlaDuration(totals.p90_response_minutes)}`
                  : "Belum ada FU tercatat"
              }
            />
            <KpiCard
              label="Lewat SLA (Belum FU)"
              value={`${number(totals.overdue_unfollowed)} order`}
              valueClassName={
                totals.overdue_unfollowed > 0
                  ? "text-rose-700 dark:text-rose-400"
                  : "text-emerald-700 dark:text-emerald-400"
              }
              note={`${number(totals.unfollowed_orders)} total Belum FU`}
            />
            <KpiCard
              label="Closing Rate"
              value={percent(totals.closing_rate)}
              note={`${number(totals.closing_orders)}/${number(totals.total_orders)} order · SLA closing ${totals.closed_measured > 0 ? percent(totals.closing_sla_rate) : "—"}`}
            />
            <KpiCard
              label="Total Omzet"
              value={money(totals.revenue)}
              note={`AOV ${money(totals.aov)} · COD ${codShare}%`}
            />
            <KpiCard
              label="Follow-Up & RTS"
              value={percent(totals.follow_up_rate)}
              note={`Lead ${number(totals.abandoned_leads)} · RTS ${percent(totals.rts_rate)}`}
            />
          </div>

          {/* 3. Live SLA Breach Alert Queue */}
          {data.overdue_queue.length > 0 && (
            <Card className="gap-0 border-rose-500/40 py-0">
              <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
                <div className="min-w-0">
                  <CardTitle as="h3" className="flex items-center gap-2 text-sm font-semibold text-rose-700 dark:text-rose-400 md:text-base">
                    <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                    Antrean Belum FU Lewat SLA ({number(data.overdue_total)})
                  </CardTitle>
                  <CardDescription className="mt-0.5 text-xs">
                    Order aktif yang belum di-follow-up dan sudah melewati target respon {sla.response_target_minutes} menit.
                  </CardDescription>
                </div>
                {data.overdue_queue.length > 5 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setShowAllOverdue((prev) => !prev)}
                  >
                    {showAllOverdue
                      ? "Tampilkan 5 teratas"
                      : `Lihat semua (${data.overdue_queue.length})`}
                  </Button>
                )}
              </CardHeader>
              <CardContent className="divide-y divide-border p-0">
                {visibleOverdue.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {item.order_number}
                      </span>
                      <span className="text-xs font-medium text-foreground">{item.cs_label}</span>
                      <span className="text-xs text-muted-foreground">
                        {money(item.total_amount)} · {item.payment_method === "cod" ? "COD" : "Transfer/Online"}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        Masuk {formatWibShort(item.created_at)}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums text-rose-700 dark:text-rose-400">
                        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                        +{formatSlaDuration(item.overdue_minutes)} lewat SLA
                      </span>
                      {mayReadOrders && (
                        <a
                          href={`/admin/orders/${encodeURIComponent(item.order_number)}`}
                          className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground"
                        >
                          Buka
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* 4. Charts & Response Speed Distribution */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <ChartCard
              id="cs-daily-trend-heading"
              title="Tren Harian CS & SLA"
              description={
                chartMetric === "avg_response_minutes"
                  ? `Garis putus-putus merah menandakan target SLA respon ${sla.response_target_minutes} menit.`
                  : "Perkembangan harian dalam zona waktu Asia/Jakarta (WIB)."
              }
              summary={`Tren harian CS selama ${data.daily_trend.length} hari: total ${totals.total_orders} order, closing ${totals.closing_orders}, SLA respon ${percent(totals.response_sla_rate)}.`}
              className="lg:col-span-7"
              action={
                <div className="flex flex-wrap gap-1" role="group" aria-label="Pilih metrik tren CS">
                  {CHART_METRICS.map((item) => (
                    <Button
                      key={item.key}
                      type="button"
                      size="sm"
                      variant={chartMetric === item.key ? "default" : "outline"}
                      aria-pressed={chartMetric === item.key}
                      onClick={() => setChartMetric(item.key)}
                    >
                      {item.label}
                    </Button>
                  ))}
                </div>
              }
            >
              <Suspense fallback={<Skeleton className="h-64 w-full" />}>
                <CsChart
                  series={data.daily_trend}
                  metric={chartMetric}
                  responseTargetMinutes={sla.response_target_minutes}
                />
              </Suspense>
            </ChartCard>

            <ChartCard
              id="cs-response-dist-heading"
              title="Distribusi Kecepatan Respon"
              description={`Pemetaan semua order aktif terhadap target SLA ${sla.response_target_minutes} menit.`}
              summary={data.response_buckets.map((b) => `${b.label}: ${b.count}`).join(", ")}
              className="lg:col-span-5"
              contentClassName="flex flex-col justify-between gap-4 px-4 pb-4 pt-4"
            >
              <BarList items={bucketItems} />
              <dl className="grid grid-cols-3 gap-2 border-t border-border pt-3 text-xs">
                <div>
                  <dt className="text-muted-foreground">Tercepat</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                    {formatSlaDuration(totals.fastest_response_minutes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Terlambat</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                    {formatSlaDuration(totals.slowest_response_minutes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Avg Closing</dt>
                  <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                    {formatSlaDuration(totals.avg_closing_minutes)}
                  </dd>
                </div>
              </dl>
            </ChartCard>
          </div>

          {/* 5. AdsForm-Style CS Leaderboard & Detailed Breakdown */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-foreground">
                  Leaderboard & Performa per CS
                </h3>
                <p className="text-xs text-muted-foreground">
                  SLA Respon menghitung order yang di-FU ≤ {sla.response_target_minutes} mnt dibagi total order ter-FU + Belum FU lewat SLA. Klik angka untuk buka daftar order CS terkait.
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                <div className="w-52">
                  <FilterSelect
                    id="cs-leaderboard-sort"
                    ariaLabel="Urutkan leaderboard CS"
                    icon={ArrowDownUp}
                    value={sortBy}
                    options={SORT_OPTIONS}
                    onValueChange={setSortBy}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => exportCsCsv(sortedRows, sla)}
                >
                  <Download aria-hidden="true" />
                  Export CSV
                </Button>
              </div>
            </div>

            {/* Desktop table */}
            <div
              className="hidden overflow-x-auto rounded-lg border border-border bg-card md:block [&>div]:overflow-visible"
              tabIndex={0}
              role="region"
              aria-label="Tabel leaderboard performa CS, geser untuk melihat semua kolom"
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className={nameHead}># · CS / WhatsApp</TableHead>
                    <TableHead className={numHead}>Orders</TableHead>
                    <TableHead className={numHead}>Belum FU</TableHead>
                    <TableHead className={numHead}>Avg Respon</TableHead>
                    <TableHead className={numHead}>SLA Respon</TableHead>
                    <TableHead className={numHead}>Closing</TableHead>
                    <TableHead className={numHead}>Avg Closing</TableHead>
                    <TableHead className={numHead}>Batal / RTS</TableHead>
                    <TableHead className={numHead}>Omzet</TableHead>
                    <TableHead className={numHead}>Kuota WIB</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedRows.map((row, index) => {
                    const rowSlaEligible = row.responded_measured + row.overdue_unfollowed;
                    const tone = slaTone(row.response_sla_rate, rowSlaEligible > 0);
                    return (
                      <TableRow key={row.key}>
                        <TableCell className={nameCell}>
                          <div className="flex items-start gap-2">
                            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded border border-border bg-muted text-xs font-semibold tabular-nums text-muted-foreground">
                              {index + 1}
                            </span>
                            <div className="min-w-0">
                              <div className="break-words font-medium text-foreground">
                                {row.label}
                                {row.is_backup && (
                                  <span className="ml-1.5 text-xs text-amber-700 dark:text-amber-400">
                                    (Backup)
                                  </span>
                                )}
                                {!row.is_active && (
                                  <span className="ml-1.5 text-xs text-muted-foreground">
                                    (Nonaktif)
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {[row.operator_username ? `@${row.operator_username}` : null, row.phone]
                                  .filter(Boolean)
                                  .join(" · ") || "—"}
                              </div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className={numCell}>
                          {mayReadOrders && row.total_orders > 0 ? (
                            <a
                              href={insightsCsOrderLink(row.whatsapp_id, query)}
                              className="font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground"
                            >
                              {number(row.total_orders)}
                            </a>
                          ) : (
                            <span className="font-medium">{number(row.total_orders)}</span>
                          )}
                          {row.abandoned_leads > 0 && (
                            <div className="text-xs text-muted-foreground">
                              +{number(row.abandoned_leads)} lead
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={numCell}>
                          {mayReadOrders && row.unfollowed_orders > 0 ? (
                            <a
                              href={insightsCsOrderLink(row.whatsapp_id, query, {
                                follow_up: "unfollowed",
                              })}
                              className={cn(
                                "font-medium underline underline-offset-4",
                                row.overdue_unfollowed > 0
                                  ? "text-rose-700 dark:text-rose-400"
                                  : "text-foreground",
                              )}
                            >
                              {number(row.unfollowed_orders)}
                            </a>
                          ) : (
                            <span>{number(row.unfollowed_orders)}</span>
                          )}
                          {row.overdue_unfollowed > 0 && (
                            <div className="text-xs font-medium text-rose-700 dark:text-rose-400">
                              {number(row.overdue_unfollowed)} lewat SLA
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={numCell}>
                          <div className="font-medium text-foreground">
                            {formatSlaDuration(row.avg_response_minutes)}
                          </div>
                          {row.median_response_minutes !== null && (
                            <div className="text-xs text-muted-foreground">
                              Med {formatSlaDuration(row.median_response_minutes)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={numCell}>
                          <div className={cn("inline-flex items-center justify-end gap-1.5 font-semibold", tone.text)}>
                            <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden="true" />
                            {rowSlaEligible > 0 ? percent(row.response_sla_rate) : "—"}
                          </div>
                          {rowSlaEligible > 0 && (
                            <div className="mt-1 flex flex-col items-end gap-1">
                              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                                <div
                                  className={cn("h-full rounded-full", tone.bar)}
                                  style={{
                                    width: `${Math.max(0, Math.min(100, row.response_sla_rate))}%`,
                                  }}
                                />
                              </div>
                              <span className="text-xs text-muted-foreground">
                                {number(row.within_response_sla)}/{number(rowSlaEligible)}
                              </span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={numCell}>
                          {mayReadOrders && row.closing_orders > 0 ? (
                            <a
                              href={insightsCsOrderLink(row.whatsapp_id, query, {
                                cs_closing: "closed",
                              })}
                              className="font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground"
                            >
                              {number(row.closing_orders)}
                            </a>
                          ) : (
                            <span className="font-medium">{number(row.closing_orders)}</span>
                          )}
                          <div className="text-xs text-muted-foreground">
                            {percent(row.closing_rate)}
                          </div>
                        </TableCell>
                        <TableCell className={numCell}>
                          <div>{formatSlaDuration(row.avg_closing_minutes)}</div>
                          {row.closed_measured > 0 && (
                            <div className="text-xs text-muted-foreground">
                              SLA {percent(row.closing_sla_rate)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className={numCell}>
                          <div>{number(row.cancelled_orders)}</div>
                          <div
                            className={cn(
                              "text-xs",
                              row.rts_rate > 20
                                ? "font-medium text-destructive"
                                : "text-muted-foreground",
                            )}
                          >
                            RTS {percent(row.rts_rate)}
                          </div>
                        </TableCell>
                        <TableCell className={numCell}>
                          <div className="font-semibold text-foreground">{money(row.revenue)}</div>
                          <div className="text-xs text-muted-foreground">
                            AOV {money(row.aov)}
                          </div>
                        </TableCell>
                        <TableCell className={numCell}>
                          <div>{quotaText(row)}</div>
                          {row.overflow_orders > 0 && (
                            <div className="text-xs text-amber-700 dark:text-amber-400">
                              +{number(row.overflow_orders)} overflow
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {/* Mobile stacked cards */}
            <div className="divide-y divide-border rounded-lg border border-border bg-card md:hidden">
              {sortedRows.map((row, index) => {
                const rowSlaEligible = row.responded_measured + row.overdue_unfollowed;
                const tone = slaTone(row.response_sla_rate, rowSlaEligible > 0);
                return (
                  <div key={row.key} className="flex min-w-0 flex-col gap-2 px-3.5 py-3">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded border border-border bg-muted text-xs font-semibold tabular-nums text-muted-foreground">
                            {index + 1}
                          </span>
                          <span className="truncate">{row.label}</span>
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {[
                            row.operator_username ? `@${row.operator_username}` : null,
                            row.phone,
                            row.is_backup ? "Backup" : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="text-sm font-semibold tabular-nums text-foreground">
                          {money(row.revenue)}
                        </div>
                        <div className={cn("text-xs font-semibold tabular-nums", tone.text)}>
                          SLA {rowSlaEligible > 0 ? percent(row.response_sla_rate) : "—"}
                        </div>
                      </div>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Orders</dt>
                        <dd className="tabular-nums font-medium text-foreground">
                          {number(row.total_orders)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Avg Respon</dt>
                        <dd className="tabular-nums font-medium text-foreground">
                          {formatSlaDuration(row.avg_response_minutes)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Belum FU</dt>
                        <dd
                          className={cn(
                            "tabular-nums font-medium",
                            row.overdue_unfollowed > 0
                              ? "text-rose-700 dark:text-rose-400"
                              : "text-foreground",
                          )}
                        >
                          {number(row.unfollowed_orders)}
                          {row.overdue_unfollowed > 0 ? ` (${row.overdue_unfollowed} lewat)` : ""}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Closing</dt>
                        <dd className="tabular-nums font-medium text-foreground">
                          {number(row.closing_orders)} ({percent(row.closing_rate)})
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">RTS</dt>
                        <dd className="tabular-nums text-foreground">{percent(row.rts_rate)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Kuota WIB</dt>
                        <dd className="tabular-nums text-foreground">{quotaText(row)}</dd>
                      </div>
                    </dl>
                    {mayReadOrders && (row.unfollowed_orders > 0 || row.total_orders > 0) && (
                      <div className="flex flex-wrap gap-3 border-t border-border pt-2 text-xs">
                        {row.unfollowed_orders > 0 && (
                          <a
                            href={insightsCsOrderLink(row.whatsapp_id, query, {
                              follow_up: "unfollowed",
                            })}
                            className="font-medium text-rose-700 underline underline-offset-4 dark:text-rose-400"
                          >
                            Buka Belum FU ({row.unfollowed_orders})
                          </a>
                        )}
                        <a
                          href={insightsCsOrderLink(row.whatsapp_id, query)}
                          className="font-medium text-foreground underline underline-offset-4"
                        >
                          Semua Order ({row.total_orders})
                        </a>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
