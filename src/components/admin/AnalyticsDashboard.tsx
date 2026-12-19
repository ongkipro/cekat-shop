import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { buttonVariants } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { ChevronRight, CircleCheck, GitCompareArrows, RefreshCw } from "lucide-react";
import { FilterSelect } from "./filter-bar";
import { ADMIN_DEFAULT_DATE_FILTER, resolveAdminDateSelection } from "../../lib/admin-date-filter";
import { AdminDateRangeFilter, type AdminDateSelection } from "./AdminDateRangeFilter";
import { BarList, ChartCard, DataState, KpiCard } from "./dashboard-primitives";

/**
 * The dashboard (Volum layout): period, comparison, and refresh sit in one
 * toolbar; six neutral KpiCards; the revenue ChartCard (8-col) beside the
 * Payment mix BarList (4-col); then Action needed, Sales funnel, and Top
 * products & landing pages in a balanced 3-col operational row.
 * Metric names are English (Revenue, AOV, Conversion rate, Funnel); surrounding
 * operator copy stays Indonesian.
 */
const DashboardRevenueChart = lazy(() => import("./DashboardRevenueChart"));
const DASHBOARD_MAX_RANGE_DAYS = 31;
const DASHBOARD_HIDDEN_PRESETS = ["90d", "180d"] as const;
const ATTENTION_REFRESH_MS = 60_000;

type CompareMode = "previous" | "week" | "month";
type CompareChoice = "auto" | CompareMode;
const COMPARE_LABELS: Record<CompareChoice, string> = {
  auto: "Compare: otomatis",
  week: "vs same day last week",
  month: "vs same dates last month",
  previous: "vs previous period",
};

type Trend = { date: string; revenue: number; orders: number };
type AnalyticsData = {
  total_revenue: number;
  collected_revenue: number;
  cod_revenue: number;
  prepaid_revenue: number;
  total_orders: number;
  live_orders: number;
  online_orders: number;
  average_order_value: number;
  lead_conversion_rate: number;
  lead_base: number;
  conversion_rate: number;
  rts_rate: number;
  rts_base: number;
  payment_methods: {
    total: number;
    cod: PaymentMethodBucket;
    manual_transfer: PaymentMethodBucket;
    virtual_account: PaymentMethodBucket;
    qris: PaymentMethodBucket;
    unknown_count: number;
  };
  period: { start_date: string | null; end_date: string | null; interval: "hour" | "day" };
  trends: Trend[];
  funnel: { leads: number; orders: number; handed_over: number; delivered: number; returned: number };
  previous: {
    mode: CompareMode;
    start_date: string;
    end_date: string;
    partial: boolean;
    total_revenue: number;
    live_orders: number;
    average_order_value: number;
    lead_conversion_rate: number;
    lead_base: number;
    conversion_rate: number;
    online_orders: number;
    rts_rate: number;
    rts_base: number;
    trends: Trend[];
  } | null;
};

/** The counts read from a bounded row set; the other two are whole-table sums. */
const CAPPED_KEYS = new Set(["confirm", "ready_push", "push_problem", "needs_waybill", "needs_pickup", "needs_drop_off"]);
type AttentionItem = { key: string; label: string; hint: string; count: number; stale?: number; href: string; tone: "info" | "warn" | "bad" };
type RankingRow = { label: string; revenue: number; orders?: number; units?: number };
type PaymentMethodBucket = { count: number; percentage: number };

const currency = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format;
const compactRupiah = (value: number) => {
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `Rp${m.toLocaleString("id-ID", { maximumFractionDigits: m < 10 ? 1 : 0 })}jt`;
  }
  if (value >= 1_000) return `Rp${Math.round(value / 1_000)}rb`;
  return `Rp${Math.round(value)}`;
};
const kpiValueSize = (value: string) => (value.length <= 13 ? "text-base" : value.length <= 14 ? "text-sm" : "text-xs");
const percentage = (value: number) => `${value.toLocaleString("id-ID", { maximumFractionDigits: 1 })}%`;
const dmy = (value: string) => value.split("-").reverse().join("/");
const num = (value: unknown) => Number(value) || 0;

function Delta({
  current,
  previous,
  kind,
  invert = false,
}: {
  current: number;
  previous: number | undefined;
  kind: "percent" | "points";
  invert?: boolean;
}) {
  if (previous === undefined || (kind === "percent" && previous <= 0)) {
    if (kind === "percent" && previous !== undefined && current > 0) {
      return (
        <span
          className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400"
          title="Pembanding kosong; periode ini sudah ada isinya"
        >
          <span aria-hidden="true">▲</span>baru
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
        title="Belum ada data pembanding"
      >
        —<span className="sr-only">Belum ada data pembanding</span>
      </span>
    );
  }
  const change = kind === "percent" ? ((current - previous) / previous) * 100 : current - previous;
  const rounded = Math.round(change * 10) / 10;
  if (!Number.isFinite(rounded)) return null;
  const good = invert ? rounded < 0 : rounded > 0;
  const tone =
    rounded === 0
      ? "bg-muted text-muted-foreground"
      : good
        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
        : "bg-rose-500/15 text-rose-700 dark:text-rose-400";
  const sign = rounded > 0 ? "▲" : rounded < 0 ? "▼" : "•";
  const value = `${Math.abs(rounded).toLocaleString("id-ID", { maximumFractionDigits: 1 })}${kind === "percent" ? "%" : " pt"}`;
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums ${tone}`}>
      <span aria-hidden="true">{sign}</span>
      {value}
      <span className="sr-only">{rounded > 0 ? "naik" : rounded < 0 ? "turun" : "tetap"} dibanding pembanding</span>
    </span>
  );
}

function LoadingState() {
  return (
    <div className="space-y-4" aria-label="Memuat dashboard" aria-busy="true">
      <Skeleton className="h-10 rounded-lg" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <Skeleton key={index} className="h-28 rounded-lg" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <Skeleton className="h-80 rounded-lg xl:col-span-8" />
        <Skeleton className="h-80 rounded-lg xl:col-span-4" />
      </div>
    </div>
  );
}

export function AnalyticsDashboard({
  showPaymentsLink = false,
  showAttention = false,
  showInsights = false,
}: {
  showPaymentsLink?: boolean;
  showAttention?: boolean;
  showInsights?: boolean;
}) {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [dateSelection, setDateSelection] = useState<AdminDateSelection>({
    filter: ADMIN_DEFAULT_DATE_FILTER,
    start: "",
    end: "",
  });
  const [compare, setCompare] = useState<CompareChoice>("auto");
  const [attention, setAttention] = useState<{ items: AttentionItem[]; capped: boolean; at: number } | null>(null);
  const [attentionError, setAttentionError] = useState("");
  const [rankings, setRankings] = useState<{ products: RankingRow[]; pages: RankingRow[] } | null>(null);
  const [, setTick] = useState(0);
  const requestSequence = useRef(0);

  const loadAnalytics = useCallback(
    async (selection: AdminDateSelection, compareChoice: CompareChoice, showLoading = false) => {
      const sequence = ++requestSequence.current;
      if (showLoading) setLoading(true);
      else setRefreshing(true);
      setError("");
      const resolved = resolveAdminDateSelection(selection.filter, {
        customRange: { start: selection.start, end: selection.end },
        maxCustomRangeDays: DASHBOARD_MAX_RANGE_DAYS,
      });
      if (!resolved.ok) {
        setError(resolved.reason);
        if (showLoading) setLoading(false);
        else setRefreshing(false);
        return;
      }
      const { start, end, interval } = resolved;
      const query = new URLSearchParams({ preset: selection.filter });
      if (start && end) {
        query.set("startDate", start);
        query.set("endDate", end);
        query.set("interval", interval);
      }
      if (compareChoice !== "auto") query.set("compare", compareChoice);

      if (showInsights && start && end) {
        const rangeQuery = `date_filter=custom&date_start=${start}&date_end=${end}`;
        const read = async (path: string) => {
          const res = await fetch(`/api/admin/insights/${path}?${rangeQuery}`, { headers: { Accept: "application/json" } });
          const body = await res.json().catch(() => ({}));
          if (!res.ok || !Array.isArray(body?.data?.rows)) throw new Error(body?.error || "Ranking gagal dimuat.");
          return body.data.rows as Array<Record<string, unknown>>;
        };
        void Promise.all([read("products"), read("landing")])
          .then(([products, pages]) => {
            if (sequence !== requestSequence.current) return;
            setRankings({
              products: products.slice(0, 5).map((row) => ({ label: String(row.label ?? ""), revenue: num(row.revenue), units: num(row.units) })),
              pages: pages
                .filter((row) => row.kind !== "none")
                .slice(0, 5)
                .map((row) => ({ label: String(row.label ?? ""), revenue: num(row.revenue), orders: num(row.orders) })),
            });
          })
          .catch((reason) => {
            if (sequence !== requestSequence.current) return;
            console.error("dashboard-rankings", reason);
            setRankings(null);
          });
      } else {
        setRankings(null);
      }

      try {
        const response = await fetch(`/api/admin/analytics?${query}`, { headers: { Accept: "application/json" } });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) throw new Error(payload.error || "Dashboard gagal dimuat.");
        if (sequence !== requestSequence.current) return;
        const source = payload.data ?? {};
        const payments = source.payment_methods ?? {};
        const bucket = (value: unknown): PaymentMethodBucket => {
          const item = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
          return { count: num(item.count), percentage: num(item.percentage) };
        };
        const trends = (value: unknown): Trend[] =>
          Array.isArray(value)
            ? value.map((row: Record<string, unknown>) => ({
                date: String(row.date),
                revenue: num(row.revenue),
                orders: num(row.orders),
              }))
            : [];
        const before = source.previous && typeof source.previous === "object" ? source.previous : null;
        setData({
          total_revenue: num(source.total_revenue),
          collected_revenue: num(source.collected_revenue),
          cod_revenue: num(source.cod_revenue),
          prepaid_revenue: num(source.prepaid_revenue),
          total_orders: num(source.total_orders),
          live_orders: num(source.live_orders),
          online_orders: num(source.online_orders),
          average_order_value: num(source.average_order_value),
          lead_conversion_rate: num(source.lead_conversion_rate),
          lead_base: num(source.lead_base),
          conversion_rate: num(source.conversion_rate),
          rts_rate: num(source.rts_rate),
          rts_base: num(source.rts_base),
          payment_methods: {
            total: num(payments.total),
            cod: bucket(payments.cod),
            manual_transfer: bucket(payments.manual_transfer),
            virtual_account: bucket(payments.virtual_account),
            qris: bucket(payments.qris),
            unknown_count: num(payments.unknown_count),
          },
          period: {
            start_date: typeof source.period?.start_date === "string" ? source.period.start_date : null,
            end_date: typeof source.period?.end_date === "string" ? source.period.end_date : null,
            interval: source.period?.interval === "hour" ? "hour" : "day",
          },
          trends: trends(source.trends),
          funnel: {
            leads: num(source.funnel?.leads),
            orders: num(source.funnel?.orders),
            handed_over: num(source.funnel?.handed_over),
            delivered: num(source.funnel?.delivered),
            returned: num(source.funnel?.returned),
          },
          previous: before
            ? {
                mode: before.mode === "week" || before.mode === "month" ? before.mode : "previous",
                start_date: String(before.start_date || ""),
                end_date: String(before.end_date || ""),
                partial: Boolean(before.partial),
                total_revenue: num(before.total_revenue),
                live_orders: num(before.live_orders),
                average_order_value: num(before.average_order_value),
                lead_conversion_rate: num(before.lead_conversion_rate),
                lead_base: num(before.lead_base),
                conversion_rate: num(before.conversion_rate),
                online_orders: num(before.online_orders),
                rts_rate: num(before.rts_rate),
                rts_base: num(before.rts_base),
                trends: trends(before.trends),
              }
            : null,
        });
      } catch (reason) {
        if (sequence !== requestSequence.current) return;
        setError(reason instanceof Error ? reason.message : "Dashboard gagal dimuat.");
      } finally {
        if (sequence === requestSequence.current) {
          if (showLoading) setLoading(false);
          else setRefreshing(false);
        }
      }
    },
    [showInsights],
  );

  const loadAttention = useCallback(async () => {
    if (!showAttention) return;
    setAttentionError("");
    try {
      const response = await fetch("/api/admin/orders/attention", { headers: { Accept: "application/json" } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.error || "Daftar tindakan gagal dimuat.");
      setAttention({
        items: Array.isArray(body.data?.items) ? body.data.items : [],
        capped: Boolean(body.data?.capped),
        at: Date.now(),
      });
    } catch (reason) {
      setAttentionError(reason instanceof Error ? reason.message : "Daftar tindakan gagal dimuat.");
    }
  }, [showAttention]);

  useEffect(() => {
    void loadAnalytics(dateSelection, compare, true);
  }, [loadAnalytics, dateSelection, compare]);

  useEffect(() => {
    void loadAttention();
    if (!showAttention) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadAttention();
      setTick((value) => value + 1);
    }, ATTENTION_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [loadAttention, showAttention]);

  if (loading && !data) return <LoadingState />;
  if (error && !data) {
    return (
      <DataState
        variant="error"
        title="Dashboard tidak dapat dimuat"
        description={error}
        actionLabel="Coba lagi"
        onAction={() => void loadAnalytics(dateSelection, compare, true)}
      />
    );
  }
  if (!data) return null;

  const prev = data.previous;
  const compareCaption = prev
    ? `vs ${prev.start_date === prev.end_date ? dmy(prev.start_date) : `${dmy(prev.start_date)}–${dmy(prev.end_date)}`}${prev.partial ? " (sampai jam yang sama)" : ""}`
    : "";

  const metrics = [
    {
      label: "Revenue",
      value: currency(data.total_revenue),
      note: `COD ${compactRupiah(data.cod_revenue)} · Non-COD ${compactRupiah(data.prepaid_revenue)}`,
      title: `Nilai ${data.live_orders} order aktif. Sudah dibayar ${currency(data.collected_revenue)}; uang COD masuk setelah paket diterima.`,
      delta: <Delta current={data.total_revenue} previous={prev?.total_revenue} kind="percent" />,
      tone: "text-emerald-700 dark:text-emerald-400",
    },
    {
      label: "Orders",
      value: data.live_orders.toLocaleString("id-ID"),
      note:
        data.total_orders === data.live_orders
          ? "Order aktif"
          : `${data.total_orders - data.live_orders} batal/gagal/retur`,
      title: `${data.total_orders} order masuk pada periode ini.`,
      delta: <Delta current={data.live_orders} previous={prev?.live_orders} kind="percent" />,
      tone: "text-foreground",
    },
    {
      label: "AOV",
      value: data.live_orders > 0 ? currency(data.average_order_value) : "–",
      note: "Average order value",
      title: "Revenue dibagi order aktif.",
      delta: <Delta current={data.average_order_value} previous={prev?.average_order_value} kind="percent" />,
      tone: "text-foreground",
    },
    {
      label: "Lead conversion",
      value: data.lead_base > 0 ? percentage(data.lead_conversion_rate) : "–",
      note: `Dari ${data.lead_base} lead + order`,
      title: "Order dibagi (lead belum checkout + order) pada periode ini.",
      delta: (
        <Delta
          current={data.lead_conversion_rate}
          previous={prev && prev.lead_base > 0 && data.lead_base > 0 ? prev.lead_conversion_rate : undefined}
          kind="points"
        />
      ),
      tone: "text-foreground",
    },
    {
      label: "Online payment rate",
      value: data.online_orders > 0 ? percentage(data.conversion_rate) : "–",
      note: `Online lunas dari ${data.online_orders} non-COD`,
      title: "Order online (QRIS/VA/transfer) yang sudah dibayar. COD tidak dihitung.",
      delta: (
        <Delta
          current={data.conversion_rate}
          previous={prev && prev.online_orders > 0 && data.online_orders > 0 ? prev.conversion_rate : undefined}
          kind="points"
        />
      ),
      tone: "text-foreground",
    },
    {
      label: "RTS rate",
      value: data.rts_base > 0 ? percentage(data.rts_rate) : "–",
      note: data.rts_base > 0 ? `Dari ${data.rts_base} kiriman selesai` : "Belum ada kiriman selesai",
      title: "Retur dibagi kiriman yang sudah selesai (diterima + retur).",
      delta: (
        <Delta
          current={data.rts_rate}
          previous={prev && prev.rts_base > 0 && data.rts_base > 0 ? prev.rts_rate : undefined}
          kind="points"
          invert
        />
      ),
      tone: data.rts_rate > 10 ? "text-rose-700 dark:text-rose-400" : "text-foreground",
    },
  ];

  const hourly = data.period.interval === "hour";
  const currentHour = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", hour12: false }).format(new Date()),
  );
  const isToday =
    data.period.end_date === new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
  let runCurrent = 0;
  let runPrevious = 0;
  const chartData = data.trends.map((point, index) => {
    const before = prev?.trends[index];
    if (!hourly) return { date: point.date, revenue: point.revenue, compare: before ? before.revenue : null };
    runCurrent += point.revenue;
    runPrevious += before?.revenue ?? 0;
    const future = isToday && index > currentHour;
    return { date: point.date, revenue: future ? null : runCurrent, compare: before ? runPrevious : null };
  });

  const paymentItems = [
    {
      key: "cod",
      label: "COD",
      valueLabel: `${data.payment_methods.cod.count} · ${percentage(data.payment_methods.cod.percentage)}`,
      percent: data.payment_methods.cod.percentage,
      barClassName: "bg-chart-1",
      tooltip: "Bayar saat barang diterima",
    },
    {
      key: "manual_transfer",
      label: "Transfer manual",
      valueLabel: `${data.payment_methods.manual_transfer.count} · ${percentage(data.payment_methods.manual_transfer.percentage)}`,
      percent: data.payment_methods.manual_transfer.percentage,
      barClassName: "bg-chart-2",
      tooltip: "Ke rekening seller",
    },
    {
      key: "virtual_account",
      label: "Virtual Account",
      valueLabel: `${data.payment_methods.virtual_account.count} · ${percentage(data.payment_methods.virtual_account.percentage)}`,
      percent: data.payment_methods.virtual_account.percentage,
      barClassName: "bg-chart-3",
      tooltip: "AutoLaris",
    },
    {
      key: "qris",
      label: "QRIS",
      valueLabel: `${data.payment_methods.qris.count} · ${percentage(data.payment_methods.qris.percentage)}`,
      percent: data.payment_methods.qris.percentage,
      barClassName: "bg-chart-4",
      tooltip: "AutoLaris",
    },
  ];

  const funnel = data.funnel;
  const share = (value: number, base: number) => (base > 0 ? percentage((value / base) * 100) : "–");
  const periodQuery =
    data.period.start_date && data.period.end_date
      ? `date_filter=custom&date_start=${data.period.start_date}&date_end=${data.period.end_date}`
      : "";
  const funnelSteps: Array<{ label: string; value: number; note: string; href?: string }> = [
    { label: "Leads", value: funnel.leads, note: "Belum checkout" },
    {
      label: "Orders",
      value: funnel.orders,
      note: `${share(funnel.orders, funnel.leads + funnel.orders)} conversion`,
      href: `/admin/orders${periodQuery ? `?${periodQuery}` : ""}`,
    },
    { label: "Shipped", value: funnel.handed_over, note: `${share(funnel.handed_over, funnel.orders)} dari orders` },
    {
      label: "Delivered",
      value: funnel.delivered,
      note: funnel.delivered + funnel.returned > 0 ? `${share(funnel.returned, funnel.delivered + funnel.returned)} RTS` : "Belum ada",
    },
  ];

  const toneClass: Record<AttentionItem["tone"], string> = {
    info: "text-foreground",
    warn: "text-amber-700 dark:text-amber-400",
    bad: "text-rose-700 dark:text-rose-400",
  };
  const openItems = attention?.items.filter((item) => item.count > 0) ?? [];
  const doneCount = (attention?.items.length ?? 0) - openItems.length;
  const minutesAgo = attention ? Math.floor((Date.now() - attention.at) / 60_000) : 0;

  const chartSummary = `Total revenue ${currency(data.total_revenue)} dari ${data.live_orders} order aktif${
    data.period.start_date && data.period.end_date
      ? ` untuk periode ${dmy(data.period.start_date)} sampai ${dmy(data.period.end_date)}`
      : ""
  }.`;

  const attentionCard = showAttention && (
    <Card aria-labelledby="attention-heading" className="min-w-0 gap-0 py-0">
      <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
        <CardTitle as="h3" id="attention-heading" className="text-sm font-semibold text-foreground md:text-base">
          Action needed
        </CardTitle>
        {attention && (
          <span className="text-xs text-muted-foreground" title="Diperbarui otomatis tiap menit">
            {minutesAgo < 1 ? "baru saja" : `${minutesAgo} mnt lalu`}
          </span>
        )}
      </CardHeader>
      <CardContent className="p-2">
        {attentionError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 p-2 text-xs text-destructive">
            {attentionError}
            <Button variant="outline" size="sm" onClick={() => void loadAttention()}>
              Coba lagi
            </Button>
          </div>
        ) : !attention ? (
          <div className="space-y-1 p-1" aria-busy="true" aria-label="Memuat daftar tindakan">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-9 rounded-md" />
            ))}
          </div>
        ) : openItems.length === 0 ? (
          <p className="flex items-center gap-2 p-3 text-sm text-emerald-700 dark:text-emerald-400">
            <CircleCheck className="size-4 shrink-0" aria-hidden="true" /> Semua beres.
          </p>
        ) : (
          <ul>
            {openItems.map((item) => (
              <li key={item.key}>
                <a
                  href={item.href}
                  title={item.hint}
                  className="group flex min-h-10 items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="min-w-0 flex-1 truncate text-foreground">{item.label}</span>
                  {(item.stale ?? 0) > 0 && (
                    <span
                      className="shrink-0 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-xs font-medium tabular-nums text-rose-700 dark:text-rose-400"
                      title="Menunggu lebih dari 24 jam"
                    >
                      {item.stale} &gt;24j
                    </span>
                  )}
                  <span className={`w-10 shrink-0 text-right text-base font-semibold tabular-nums ${toneClass[item.tone]}`}>
                    {item.count.toLocaleString("id-ID")}
                    {attention.capped && CAPPED_KEYS.has(item.key) ? "+" : ""}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 group-hover:text-foreground" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        )}
        {attention && openItems.length > 0 && doneCount > 0 && (
          <p className="px-2 pb-1 pt-2 text-xs text-muted-foreground">
            <CircleCheck className="mr-1 inline size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            {doneCount} antrean lain beres
          </p>
        )}
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-4">
      <section className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" aria-label="Date range dan pembanding">
        <AdminDateRangeFilter
          value={dateSelection}
          onChange={setDateSelection}
          disabled={loading || refreshing}
          hiddenPresets={DASHBOARD_HIDDEN_PRESETS}
          maxCustomRangeDays={DASHBOARD_MAX_RANGE_DAYS}
          className="w-full sm:w-56"
        />
        <div className="flex gap-2">
          <div className="min-w-0 flex-1 sm:w-60 sm:flex-none">
            <FilterSelect
              id="dashboard-compare"
              icon={GitCompareArrows}
              ariaLabel="Pembanding"
              value={compare}
              onValueChange={setCompare}
              disabled={loading || refreshing}
              options={(Object.keys(COMPARE_LABELS) as CompareChoice[]).map((value) => ({
                value,
                label: COMPARE_LABELS[value],
              }))}
            />
          </div>
          <Button
            variant="outline"
            onClick={() => {
              void loadAnalytics(dateSelection, compare);
              void loadAttention();
            }}
            disabled={refreshing}
            aria-label="Perbarui dashboard"
            aria-busy={refreshing}
            className="shrink-0"
          >
            <RefreshCw className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
          </Button>
        </div>
        {compareCaption && <p className="text-xs text-muted-foreground sm:ml-1">{compareCaption}</p>}
      </section>

      {error && (
        <div
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs font-medium text-destructive"
          role="alert"
        >
          {error} Data terakhir yang berhasil dimuat tetap ditampilkan.
        </div>
      )}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" aria-label="KPI">
        {metrics.map((metric) => (
          <KpiCard
            key={metric.label}
            label={metric.label}
            value={metric.value}
            delta={metric.delta}
            note={metric.note}
            tooltip={metric.title}
            valueClassName={`${kpiValueSize(metric.value)} ${metric.tone}`}
          />
        ))}
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <ChartCard
          id="trend-heading"
          title={`Revenue ${hourly ? "(kumulatif per jam)" : "per hari"}`}
          summary={chartSummary}
          className="xl:col-span-8"
          action={
            prev ? (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-xs bg-chart-1" aria-hidden="true" />
                  Periode ini
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 border-t-2 border-dashed border-muted-foreground" aria-hidden="true" />
                  {COMPARE_LABELS[prev.mode].replace(/^vs /, "")}
                </span>
              </div>
            ) : undefined
          }
        >
          {chartData.length === 0 ? (
            <DataState
              variant="empty"
              title="Belum ada data periode ini"
              description="Ubah rentang tanggal atau tunggu order masuk pada periode yang dipilih."
              className="h-[240px]"
            />
          ) : (
            <div className="h-[240px] w-full sm:h-[260px]">
              <Suspense fallback={<Skeleton className="h-full w-full rounded-md" />}>
                <DashboardRevenueChart
                  data={chartData}
                  hourly={hourly}
                  compareLabel={prev ? COMPARE_LABELS[prev.mode].replace(/^vs /, "") : undefined}
                  formatValue={compactRupiah}
                />
              </Suspense>
            </div>
          )}
        </ChartCard>

        <Card aria-labelledby="payment-mix-heading" className="min-w-0 gap-0 py-0 xl:col-span-4">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border px-4 py-3">
            <CardTitle as="h3" id="payment-mix-heading" className="text-sm font-semibold text-foreground md:text-base">
              Payment mix
            </CardTitle>
            {data.payment_methods.total > 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">
                {data.payment_methods.total.toLocaleString("id-ID")} order
              </span>
            )}
          </CardHeader>
          <CardContent className="flex flex-1 flex-col justify-between gap-4 p-4">
            {data.payment_methods.total === 0 ? (
              <DataState
                variant="empty"
                title="Belum ada order pada periode ini"
                className="py-8"
              />
            ) : (
              <BarList items={paymentItems} />
            )}
            <div className="space-y-3">
              {data.payment_methods.unknown_count > 0 && (
                <p
                  className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                  role="status"
                >
                  {data.payment_methods.unknown_count} order memakai metode legacy yang belum dipetakan.
                </p>
              )}
              {showPaymentsLink && (
                <a
                  href="/admin/payments"
                  className={buttonVariants({ variant: "outline", size: "sm", className: "w-full" })}
                >
                  Kelola payment
                </a>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {attentionCard}
        <Card aria-labelledby="funnel-heading" className="min-w-0 gap-0 py-0">
          <CardHeader className="border-b border-border px-4 py-3">
            <CardTitle as="h3" id="funnel-heading" className="text-sm font-semibold text-foreground md:text-base">
              Sales funnel
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3">
            <ol className="grid grid-cols-2 gap-2.5">
              {funnelSteps.map((step) => {
                const body = (
                  <>
                    <span className="text-xs font-medium text-muted-foreground">{step.label}</span>
                    <span className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
                      {step.value.toLocaleString("id-ID")}
                    </span>
                    <span className="text-xs text-muted-foreground">{step.note}</span>
                  </>
                );
                const frame = "flex h-full flex-col rounded-md border border-border bg-muted/20 px-3 py-2.5";
                return (
                  <li key={step.label}>
                    {step.href ? (
                      <a
                        href={step.href}
                        className={`${frame} transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`}
                      >
                        {body}
                      </a>
                    ) : (
                      <div className={frame}>{body}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </CardContent>
        </Card>

        {showInsights && rankings && (
          <Card aria-labelledby="top-heading" className="min-w-0 gap-0 py-0">
            <CardHeader className="border-b border-border px-4 py-3">
              <CardTitle as="h3" id="top-heading" className="text-sm font-semibold text-foreground md:text-base">
                Top products &amp; landing pages
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-2 xl:grid-cols-1">
              {[
                {
                  title: "Products",
                  rows: rankings.products,
                  href: "/admin/analytics/products",
                  unit: (row: RankingRow) => `${row.units ?? 0} unit`,
                },
                {
                  title: "Landing pages",
                  rows: rankings.pages,
                  href: "/admin/analytics/landing",
                  unit: (row: RankingRow) => `${row.orders ?? 0} order`,
                },
              ].map((list) => (
                <div key={list.title} className="min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-muted-foreground">{list.title}</p>
                    <a
                      href={list.href}
                      className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                    >
                      Semua
                    </a>
                  </div>
                  {list.rows.length === 0 ? (
                    <p className="mt-1.5 text-xs text-muted-foreground">Belum ada data.</p>
                  ) : (
                    <ol className="mt-1.5 space-y-1.5">
                      {list.rows.map((row, index) => (
                        <li
                          key={`${row.label}-${index}`}
                          className="flex items-baseline justify-between gap-3 text-sm"
                          title={`${row.label} · ${list.unit(row)}`}
                        >
                          <span className="min-w-0 truncate text-foreground">
                            <span className="mr-1.5 tabular-nums text-muted-foreground">{index + 1}</span>
                            {row.label}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums text-foreground">
                            {compactRupiah(row.revenue)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
