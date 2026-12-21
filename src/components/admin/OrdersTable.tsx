import { formatIdr } from "@/lib/format-idr";
import { useConfirm } from "./useConfirm";
import { paymentInstructionHint } from "../../lib/order-instruction-hint";
import { TrafficSourceBadge } from "./TrafficSourceBadge";
import { CrmActionGroup } from "./CrmActionGroup";
import { MengantarPushDialog, type MengantarPushResult } from "./MengantarPushDialog";
import { ManualOrderDialog } from "./ManualOrderDialog";
import type { MengantarPickupChoice } from "../../lib/mengantar-order";
import type { OrderFollowUp } from "../../lib/order-follow-up";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildWaUrl,
  defaultCrmTemplates,
  renderCrmMessage,
  type CrmOrderItem,
} from "../../lib/crm-template";
import { initialOrderListFilters, orderListQuery } from "../../lib/admin-orders-initial";
import {
  deriveEffectiveCsClosing,
  hasCompletedFollowUp,
  isOrderVoidForCs,
  type CsClosingStatus,
  type EffectiveCsClosingStatus,
} from "../../lib/order-cs-state";
import { providerDispatchErrorText } from "../../lib/payment-dispatch-policy";
import {
  SOURCE_SLUG_MANUAL_FILTER,
  SOURCE_SLUG_NONE_FILTER,
  SOURCE_SLUG_NONE_LABEL,
} from "../../lib/source-slug";
import { buyerAreaLines } from "../../lib/province";
import {
  AdminDateRangeFilter,
  type AdminDateSelection,
} from "./AdminDateRangeFilter";
import { Button } from "../ui/button";
import { DataState, KpiCard } from "./dashboard-primitives";
import { ExportCsvButton } from "./ExportCsvButton";
import { SHIPPING_STATUS_LABELS } from "@/lib/shipping-status";
import { FilterBar, FilterField, FilterSelect, SearchInput, type FilterOption } from "./filter-bar";
import { Checkbox } from "../ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationEllipsis,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "../ui/pagination";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import {
  MoreHorizontal,
  ChevronDown,
  Eye,
  Truck,
  Filter,
  Trash2,
  AlertCircle,
  CheckCircle2,
  ShieldAlert,
  CreditCard,
  Megaphone,
  PanelsTopLeft,
  PackagePlus,
  RotateCcw,
  Tag,
  Users,
} from "lucide-react";

type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN";

export type OrderItem = {
  id: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  address: string;
  productName: string;
  variantName?: string;
  items?: CrmOrderItem[];
  productPrice: number;
  shippingCost: number;
  district: string;
  city: string;
  province: string;
  totalAmount: number;
  paymentMethod: string;
  paymentStatus: string;
  /**
   * The latest AutoLaris instruction's state — failed/expired means the buyer
   * has nothing to pay with.
   *
   * Optional because this row has two independent producers: `mapOrder` for
   * the client fetch, and the SQL in `src/pages/admin/orders/index.astro` for
   * the server-rendered first paint. The second one omitted it and every
   * admin order page rendered blank, so the type now forces both readers to
   * cope rather than trusting a field that may not be there.
   */
  paymentInstructionStatus?: string;
  shippingStatus: string;
  courierCode: string;
  cnoteNo: string;
  sellerName: string;
  bankAccounts: string;
  epaymentLink: string;
  orderDetailsLink: string;
  receiverDeliveryRate: number;
  receiverRiskLabel: RiskLevel;
  createdAt: string;
  dispatchEligible: boolean;
  dispatchReason: string;
  providerDispatchError: string | null;
  providerOrderId: string | null;
  adClickIds?: string | null;
  sourcePath?: string | null;
  sourceLabel?: string | null;
  csClosingStatus?: CsClosingStatus | null;
  csClosedAt?: string | null;
  effectiveCsClosing?: EffectiveCsClosingStatus;
  csReasonId?: number | null;
  csReasonLabel?: string | null;
  csReasonCategory?: string | null;
  csNote?: string | null;
  assignedWhatsappId?: number | null;
  assignedCsName?: string | null;
  assignedWhatsappPhone?: string | null;
  csAssignmentOverflow?: boolean;
  /** The page's follow-up records, read with the list; null when that read failed. */
  followUps?: OrderFollowUp[] | null;
};

type OrderRow = {
  id: number | string;
  order_number: string;
  customer_name: string;
  customer_phone: string;
  address: string | null;
  district: string | null;
  city: string | null;
  province: string | null;
  product_name: string | null;
  variant_name?: string | null;
  product_price: number;
  items?: Array<{ product: string | null; variant: string | null; quantity: number; unit_price: number; compare_price: number | null }>;
  shipping_cost: number;
  total_amount: number;
  payment_method: string;
  payment_status: string;
  payment_instruction_status?: string | null;
  shipping_status: string;
  courier_code: string | null;
  cnote_no: string | null;
  seller_name: string | null;
  bank_accounts: string;
  epayment_link: string | null;
  order_details_link: string | null;
  receiver_delivery_rate: number | null;
  receiver_risk_label: string | null;
  created_at: string;
  follow_ups?: OrderFollowUp[] | null;
  dispatch_eligible?: boolean;
  dispatch_reason?: string;
  provider_dispatch_error?: string | null;
  provider_order_id?: string | null;
  ad_click_ids?: string | null;
  source_page_path?: string | null;
  source_label?: string | null;
  cs_closing_status?: string | null;
  cs_closed_at?: string | null;
  effective_cs_closing?: string | null;
  cs_reason_id?: number | null;
  cs_reason_label?: string | null;
  cs_reason_category?: string | null;
  cs_note?: string | null;
  assigned_whatsapp_id?: number | null;
  assigned_cs_name?: string | null;
  assigned_whatsapp_phone?: string | null;
  cs_assignment_overflow?: boolean | number | null;
};

type OrdersPagination = {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
};

type OrdersSummary = {
  totalOrders: number;
  unpaidCount: number;
  highRiskCount: number;
  totalValue: number;
};

const toRiskLevel = (value: string | null | undefined): RiskLevel => {
  const normalized = String(value || "").toUpperCase();
  if (normalized.includes("HIGH")) return "HIGH";
  if (normalized.includes("MEDIUM")) return "MEDIUM";
  if (normalized.includes("LOW")) return "LOW";
  return "UNKNOWN";
};

export const mapOrder = (row: OrderRow): OrderItem => ({
  id: String(row.id),
  orderNumber: row.order_number,
  customerName: row.customer_name,
  customerPhone: row.customer_phone,
  address: row.address || "",
  productName: row.product_name || "",
  variantName: row.variant_name || "",
  items: (row.items ?? []).map((item) => ({
    productName: item.product,
    variantName: item.variant,
    quantity: item.quantity,
    unitPrice: item.unit_price,
    comparePrice: item.compare_price,
  })),
  productPrice: Number(row.product_price) || 0,
  shippingCost: Number(row.shipping_cost) || 0,
  district: row.district || "",
  city: row.city || "",
  province: row.province || "",
  totalAmount: Number(row.total_amount) || 0,
  paymentMethod: row.payment_method,
  paymentStatus: row.payment_status,
  paymentInstructionStatus: row.payment_instruction_status || "",
  shippingStatus: row.shipping_status,
  courierCode: row.courier_code || "",
  cnoteNo: row.cnote_no || "",
  sellerName: row.seller_name || "",
  bankAccounts: row.bank_accounts || "",
  epaymentLink: row.epayment_link || "",
  orderDetailsLink: row.order_details_link || "",
  receiverDeliveryRate:
    row.receiver_delivery_rate == null
      ? -1
      : Number(row.receiver_delivery_rate),
  receiverRiskLabel: toRiskLevel(row.receiver_risk_label),
  createdAt: row.created_at,
  followUps: row.follow_ups ?? null,
  dispatchEligible: Boolean(row.dispatch_eligible),
  dispatchReason: row.dispatch_reason || "",
  providerDispatchError: row.provider_dispatch_error || null,
  providerOrderId: row.provider_order_id || null,
  adClickIds: row.ad_click_ids || null,
  sourcePath: row.source_page_path || null,
  sourceLabel: row.source_label || null,
  csClosingStatus:
    row.cs_closing_status === "open" ||
    row.cs_closing_status === "closed" ||
    row.cs_closing_status === "lost"
      ? row.cs_closing_status
      : null,
  csClosedAt: row.cs_closed_at || null,
  effectiveCsClosing:
    row.effective_cs_closing === "open" ||
    row.effective_cs_closing === "closed" ||
    row.effective_cs_closing === "lost" ||
    row.effective_cs_closing === "void"
      ? row.effective_cs_closing
      : deriveEffectiveCsClosing({
          shippingStatus: row.shipping_status,
          paymentStatus: row.payment_status,
          csClosingStatus: row.cs_closing_status,
        }),
  csReasonId: row.cs_reason_id == null ? null : Number(row.cs_reason_id),
  csReasonLabel: row.cs_reason_label || null,
  csReasonCategory: row.cs_reason_category || null,
  csNote: row.cs_note || null,
  assignedWhatsappId: row.assigned_whatsapp_id == null ? null : Number(row.assigned_whatsapp_id),
  assignedCsName: row.assigned_cs_name || null,
  assignedWhatsappPhone: row.assigned_whatsapp_phone || null,
  csAssignmentOverflow: Boolean(row.cs_assignment_overflow),
});

const shippingLabels = SHIPPING_STATUS_LABELS;

const shippingStatusStyles: Record<string, string> = {
  pending: "bg-amber-500",
  processing: "bg-sky-500",
  shipped: "bg-blue-600",
  delivered: "bg-emerald-600",
  returned: "bg-rose-600",
  cancelled: "bg-slate-500",
};


const quickStatusFilters = [
  { value: "all", label: "Semua" },
  { value: "pending", label: "Menunggu" },
  { value: "processing", label: "Diproses" },
  { value: "shipped", label: "Dikirim" },
  { value: "delivered", label: "Selesai" },
  { value: "cancelled", label: "Batal" },
];

type QuickStatus = (typeof quickStatusFilters)[number]["value"];
type StatusCounts = Record<QuickStatus, number>;

function HighlightSearchMatch({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  const normalizedQuery = query.trim().toLocaleLowerCase("id-ID");
  if (!normalizedQuery) return text;
  const matchIndex = text.toLocaleLowerCase("id-ID").indexOf(normalizedQuery);
  if (matchIndex < 0) return text;
  const matchEnd = matchIndex + normalizedQuery.length;
  return (
    <>
      {text.slice(0, matchIndex)}
      <mark className="rounded bg-amber-500/25 px-0.5 text-inherit">
        {text.slice(matchIndex, matchEnd)}
      </mark>
      {text.slice(matchEnd)}
    </>
  );
}

function CsStatusBadges({ order }: { order: OrderItem }) {
  const voidOrder = isOrderVoidForCs({ shippingStatus: order.shippingStatus });
  if (voidOrder && !order.csReasonLabel) return null;
  const followed = hasCompletedFollowUp(order.followUps);
  const closing =
    order.effectiveCsClosing ??
    deriveEffectiveCsClosing({
      shippingStatus: order.shippingStatus,
      paymentStatus: order.paymentStatus,
      csClosingStatus: order.csClosingStatus,
    });
  return (
    <div className="flex flex-wrap items-center gap-1">
      {!voidOrder && order.followUps !== null && order.followUps !== undefined && (
        <span
          className={
            followed
              ? "inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
              : "inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
          }
        >
          {followed ? "Sudah FU" : "Belum FU"}
        </span>
      )}
      {!voidOrder && closing === "closed" && (
        <span className="inline-flex items-center rounded-full bg-emerald-700 px-2 py-0.5 text-xs font-medium text-white">
          Closing
        </span>
      )}
      {!voidOrder && closing === "lost" && (
        <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
          Tidak Closing
        </span>
      )}
      {order.csReasonLabel && (
        <span
          className="inline-flex max-w-[180px] items-center truncate rounded-full border border-border bg-muted/80 px-2 py-0.5 text-xs font-medium text-foreground"
          title={order.csNote ? `${order.csReasonLabel} — ${order.csNote}` : order.csReasonLabel}
        >
          {order.csReasonLabel}
        </span>
      )}
      {!voidOrder && order.assignedCsName && (
        <span
          className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground"
          title={order.assignedWhatsappPhone ? `WA CS: ${order.assignedWhatsappPhone}` : undefined}
        >
          CS: {order.assignedCsName}
        </span>
      )}
      {!voidOrder && order.csAssignmentOverflow && (
        <span
          className="inline-flex items-center rounded-full border border-rose-500/30 bg-rose-500/15 px-2 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-400"
          title="Semua kuota harian CS penuh saat order masuk (overflow)"
        >
          Overflow
        </span>
      )}
    </div>
  );
}

function OrderActionMenu({
  order,
  updatingOrderId,
  dispatching,
  onDispatch,
  onDelete,
  onShippingStatusChange,
  onRefreshScoring,
  onCsClosingChange,
}: {
  order: OrderItem;
  updatingOrderId: string | number | null;
  dispatching: boolean;
  onDispatch: (orderId: string) => void;
  onDelete: (orderId: string) => void;
  onShippingStatusChange: (orderId: string, status: string) => void;
  onRefreshScoring: (orderId: string) => void;
  onCsClosingChange: (orderId: string, status: CsClosingStatus) => void;
}) {
  const isUpdating = updatingOrderId === order.id;
  const isVoid = isOrderVoidForCs({ shippingStatus: order.shippingStatus });
  const effectiveClosing =
    order.effectiveCsClosing ??
    deriveEffectiveCsClosing({
      shippingStatus: order.shippingStatus,
      paymentStatus: order.paymentStatus,
      csClosingStatus: order.csClosingStatus,
    });
  const lockedClosedByFlow =
    ["paid", "settled", "success"].includes(order.paymentStatus.toLowerCase()) ||
    ["shipped", "delivered"].includes(order.shippingStatus.toLowerCase());

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isUpdating}
          className="px-3"
        >
          {isUpdating ? (
            <span className="size-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground" aria-hidden="true" />
          ) : (
            <MoreHorizontal className="size-4 text-muted-foreground" />
          )}
          <span>Aksi</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 p-1.5">
        <DropdownMenuLabel className="px-2 py-1 text-xs font-medium text-muted-foreground">
          Order {order.orderNumber}
        </DropdownMenuLabel>
        
        <DropdownMenuItem asChild>
          <a
            href={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
            className="flex cursor-pointer items-center gap-2 px-2 py-2 text-xs font-medium"
          >
            <Eye className="size-4 text-muted-foreground" />
            <span>Lihat Detail Order</span>
          </a>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => onRefreshScoring(order.id)}
          disabled={isUpdating}
          className="flex cursor-pointer items-center gap-2 px-2 py-2 text-xs font-medium"
        >
          <ShieldAlert className="size-4 text-muted-foreground" />
          <span>Cek Risiko RTS (Mengantar)</span>
        </DropdownMenuItem>
        {!isVoid && !lockedClosedByFlow && (
          <DropdownMenuItem
            onClick={() =>
              onCsClosingChange(order.id, effectiveClosing === "closed" ? "open" : "closed")
            }
            disabled={isUpdating}
            className="flex cursor-pointer items-center gap-2 px-2 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-400"
          >
            <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
            <span>{effectiveClosing === "closed" ? "Batalkan Closing" : "Tandai Closing"}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />

        {order.providerOrderId ? (
          <>
            <DropdownMenuLabel className="px-2 py-1 text-xs font-medium text-muted-foreground">
              Update Status Ekspedisi
            </DropdownMenuLabel>
            {Object.entries(shippingLabels).map(([value, label]) => {
              const isCurrent = order.shippingStatus === value;
              return (
                <DropdownMenuItem
                  key={value}
                  onClick={() => onShippingStatusChange(order.id, value)}
                  className={`flex cursor-pointer items-center justify-between px-2 py-1.5 text-xs font-medium ${
                    isCurrent ? "bg-accent text-accent-foreground" : ""
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className={`size-2 rounded-full ${shippingStatusStyles[value] || "bg-muted-foreground"}`} />
                    {label}
                  </span>
                  {isCurrent && <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />}
                </DropdownMenuItem>
              );
            })}
          </>
        ) : order.dispatchEligible ? (
          <DropdownMenuItem
            onClick={() => onDispatch(order.id)}
            disabled={isUpdating || dispatching}
            className="flex cursor-pointer items-center gap-2 px-2 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-400"
          >
            <Truck className="size-4 text-emerald-600 dark:text-emerald-400" />
            <span>Push ke Mengantar</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled className="flex items-center gap-2 px-2 py-2 text-xs font-medium text-muted-foreground">
            <AlertCircle className="size-4 shrink-0 text-amber-500" />
            <span className="truncate">{order.dispatchReason || "Belum siap dipush"}</span>
          </DropdownMenuItem>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          onClick={() => onDelete(order.id)}
          disabled={dispatching}
          className="flex cursor-pointer items-center gap-2 px-2 py-2 text-xs font-medium"
        >
          <Trash2 className="size-4" />
          <span>Hapus Order</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
// The filter menus list the statuses an operator filters by, labelled once.
const SHIPPING_FILTER_OPTIONS: FilterOption<string>[] = [
  { value: "all", label: "Semua status" },
  { value: "pending", label: "Menunggu" },
  { value: "processing", label: "Diproses" },
  { value: "shipped", label: "Dikirim" },
  { value: "delivered", label: "Selesai" },
  { value: "returned", label: "RTS" },
  { value: "cancelled", label: "Batal" },
] as const;
const PAYMENT_FILTER_OPTIONS: FilterOption<string>[] = [
  { value: "all", label: "Semua status" },
  { value: "unpaid", label: "Belum dibayar (online)" },
  { value: "paid", label: "Lunas" },
  { value: "expired", label: "Kedaluwarsa" },
  { value: "failed", label: "Gagal" },
];
const SOURCE_FILTER_OPTIONS: FilterOption<string>[] = [
  { value: "all", label: "Semua traffic" },
  { value: "meta", label: "Meta Ads" },
  { value: "google", label: "Google Ads" },
  { value: "organic", label: "Organic / Direct" },
];

const paymentMethodLabels: Record<string, string> = {
  cod: "COD",
  manual_transfer: "Transfer bank manual",
  bank_transfer: "Virtual Account",
  qris: "QRIS",
  invoice: "Pembayaran online",
};

const formatCurrency = formatIdr;
const formatDateTime = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(date)} WIB`;
};
const crmSteps = ["welcome", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

function RiskBadge({
  level,
  deliveryRate,
  compact = false,
}: {
  level?: RiskLevel | string | null;
  deliveryRate?: number | null;
  /** One small pill for the phone card; the guidance moves to its title. */
  compact?: boolean;
}) {
  const safeLevel: RiskLevel =
    level === "HIGH" || level === "MEDIUM" || level === "LOW" ? level : "UNKNOWN";
  const styles = {
    LOW: {
      badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
      bar: "bg-emerald-500",
      label: "Rendah",
      guidance: "Riwayat pengiriman kuat",
    },
    MEDIUM: {
      badge: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
      bar: "bg-amber-500",
      label: "Sedang",
      guidance: "Konfirmasi sebelum kirim",
    },
    HIGH: {
      badge: "bg-rose-500/15 text-rose-700 dark:text-rose-400",
      bar: "bg-rose-500",
      label: "Tinggi",
      guidance: "Verifikasi sebelum kirim",
    },
    UNKNOWN: {
      badge: "bg-muted text-muted-foreground",
      bar: "bg-muted-foreground/40",
      label: "Belum dinilai",
      guidance: "Periksa riwayat penerima",
    },
  }[safeLevel];

  const hasValidRate =
    typeof deliveryRate === "number" && Number.isFinite(deliveryRate) && deliveryRate >= 0;

  if (compact) {
    return (
      <span
        title={styles.guidance}
        className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ${styles.badge}`}
      >
        RTS {styles.label}{hasValidRate ? ` · sukses ${deliveryRate}%` : ""}
      </span>
    );
  }

  return (
    <div
      className="min-w-36"
      aria-label={
        hasValidRate
          ? `Risiko RTS ${styles.label}, tingkat keberhasilan pengiriman ${deliveryRate} persen`
          : `Risiko RTS ${styles.label}`
      }
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${styles.badge}`}
        >
          RTS {styles.label}
        </span>
        {/* The rate is delivery success, not RTS; unlabelled it read as "RTS 16%" (audit 2026-10-31 L3). */}
        <span className="text-xs text-muted-foreground">
          {hasValidRate ? <>sukses <span className="font-mono font-semibold text-foreground">{deliveryRate}%</span></> : "—"}
        </span>
      </div>
      <div
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
        aria-hidden="true"
      >
        <div
          className={`h-full rounded-full ${styles.bar}`}
          style={{
            width: `${hasValidRate ? Math.max(0, Math.min(100, deliveryRate)) : 0}%`,
          }}
        ></div>
      </div>
      <p className="mt-1.5 text-xs font-medium text-muted-foreground">
        {styles.guidance}
      </p>
    </div>
  );
}

/**
 * An order can be `pending` while its payment instruction is dead — the
 * provider failed at checkout, or the VA expired unpaid. Without this the two
 * were indistinguishable in the list, and an operator would tell a buyer to
 * pay a VA that no longer exists.
 */
/**
 * A prepaid order's payment state: paid, still inside its payment window,
 * expired or failed (the order's own status, or its latest instruction), or
 * refunded. COD has none: it is paid on delivery. The dot beside the method
 * and the delivery column read this one rule.
 */
function prepaidPaymentState(order: { paymentMethod: string; paymentStatus?: string; paymentInstructionStatus?: string }) {
  if (order.paymentMethod === "cod") return null;
  const status = (order.paymentStatus || "").toLowerCase();
  const hint = paymentInstructionHint(order.paymentStatus, order.paymentInstructionStatus);
  if (["paid", "settled", "success"].includes(status)) return { paid: true, dot: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400", label: "Sudah dibayar" };
  if (status === "refunded") return { paid: false, dot: "bg-muted-foreground", text: "text-muted-foreground", label: "Dikembalikan" };
  if (status === "cancelled") return { paid: false, dot: "bg-muted-foreground", text: "text-muted-foreground", label: "Pembayaran dibatalkan" };
  if (["failed", "expired"].includes(status) || hint) {
    const failed = status === "failed" || hint === "failed";
    return { paid: false, dot: "bg-rose-500", text: "text-rose-700 dark:text-rose-400", label: failed ? "Pembayaran gagal" : "Pembayaran kedaluwarsa" };
  }
  return { paid: false, dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-400", label: "Menunggu pembayaran" };
}

/** The payment state as one dot beside the method; the words on hover. */
function PaymentDot({ order }: { order: OrderItem }) {
  const state = prepaidPaymentState(order);
  if (!state) return null;
  return <span role="img" aria-label={state.label} title={state.label} className={`size-2 shrink-0 cursor-help rounded-full ${state.dot}`} />;
}

/** The payment method under the invoice number; a red dot marks a dead instruction. */
function OrderPaymentLine({ order, className = "" }: { order: OrderItem; className?: string }) {
  return (
    <div className={`flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground/80 ${className}`}>
      <span className="truncate">{paymentMethodLabels[order.paymentMethod] || order.paymentMethod}</span>
      <PaymentDot order={order} />
    </div>
  );
}

/**
 * The delivery column's status. A pending prepaid order not yet paid shows
 * its payment state (waiting, expired, failed) instead of the shipping
 * "Menunggu konfirmasi"; COD and paid orders read their shipping status.
 */
function deliveryStatus(order: OrderItem) {
  const payment = prepaidPaymentState(order);
  if (order.shippingStatus === "pending" && payment && !payment.paid) return { label: payment.label, tone: payment.text };
  return { label: shippingLabels[order.shippingStatus] || order.shippingStatus, tone: "text-foreground" };
}

/** Where the order came from: traffic source and page, plain small text. */
/**
 * The traffic source under the invoice. The landing page an order came from
 * (A36) is its tooltip, not a visible line: on a store whose landing pages are
 * named after their products it repeated the Produk column on every row
 * (Paduka, 2026-11-01). The "Halaman sumber" filter and the order detail still
 * show it.
 */
function OrderSourceLine({ order, className = "" }: { order: OrderItem; className?: string }) {
  const page = order.sourceLabel
    ? `Halaman sumber: ${order.sourceLabel}${order.sourcePath ? ` (${order.sourcePath})` : ""}`
    : undefined;
  return (
    <div className={`flex min-w-0 items-center text-xs text-muted-foreground ${className}`} title={page}>
      <TrafficSourceBadge adClickIds={order.adClickIds} plain className="shrink-0" />
    </div>
  );
}

/** Name, WhatsApp, then the area on two lines: "district, city" and the province. */
function BuyerArea({ order, className = "" }: { order: OrderItem; className?: string }) {
  const area = buyerAreaLines(order.district, order.city, order.province);
  if (!area.local && !area.region) {
    return <p className={`text-xs text-muted-foreground ${className}`}>Alamat belum lengkap</p>;
  }
  return (
    <div className={`min-w-0 text-xs leading-5 ${className}`} title={area.full}>
      {area.local && <p className="truncate text-foreground/80">{area.local}</p>}
      {area.region && <p className="truncate text-muted-foreground">{area.region}</p>}
    </div>
  );
}

export function OrdersTable({
  initialOrders,
  initialQuery = "",
}: {
  initialOrders?: OrderItem[];
  // The page's own query string, from `Astro.url.search`. Filters start from
  // it rather than `window.location`, so the server-rendered first paint and
  // the hydrating client agree (a mismatch is React error #418).
  initialQuery?: string;
}) {
  const [initialFilters] = useState(() => initialOrderListFilters(new URLSearchParams(initialQuery)));
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [orders, setOrders] = useState<OrderItem[]>(initialOrders || []);
  const [searchTerm, setSearchTerm] = useState(initialFilters.search);
  const [shippingFilter, setShippingFilter] = useState(initialFilters.shippingFilter);
  const [paymentFilter, setPaymentFilter] = useState(initialFilters.paymentFilter);
  const [dateSelection, setDateSelection] = useState<AdminDateSelection>(initialFilters.dateSelection);
  const [sourceFilter, setSourceFilter] = useState("all");
  // The landing page filter (PRD A36). Opened from Analitik with
  // `?source_slug=`, so it starts from the URL.
  const [sourceSlugFilter, setSourceSlugFilter] = useState(initialFilters.sourceSlugFilter);
  const [followUpFilter, setFollowUpFilter] = useState(initialFilters.followUpFilter || "all");
  const [csClosingFilter, setCsClosingFilter] = useState(initialFilters.csClosingFilter || "all");
  const [assignedCsFilter, setAssignedCsFilter] = useState(initialFilters.assignedCsFilter || "all");
  const [csReasonFilter, setCsReasonFilter] = useState(initialFilters.csReasonFilter || "all");
  const [sourceSlugOptions, setSourceSlugOptions] = useState<FilterOption<string>[] | null>(null);
  const [reasonOptions, setReasonOptions] = useState<FilterOption<string>[] | null>(null);
  const [csOptions, setCsOptions] = useState<FilterOption<string>[] | null>(null);
  const [manualOrderOpen, setManualOrderOpen] = useState(false);
  const [csMeta, setCsMeta] = useState({ unlinkedFallback: false, overflowCount: 0, canReassign: false });
  const [csCounts, setCsCounts] = useState({ unfollowed: 0, followed: 0, closed: 0 });
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<OrdersPagination>({
    page: 1,
    limit: 20,
    totalItems: 0,
    totalPages: 0,
  });
  const [summary, setSummary] = useState<OrdersSummary>({
    totalOrders: 0,
    unpaidCount: 0,
    highRiskCount: 0,
    totalValue: 0,
  });
  const [crmTemplates, setCrmTemplates] = useState({ ...defaultCrmTemplates });
  const [updatingOrderId, setUpdatingOrderId] = useState("");
  const [updateNotice, setUpdateNotice] = useState("");
  const [loading, setLoading] = useState(initialOrders ? false : true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [requestVersion, setRequestVersion] = useState(0);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [dispatching, setDispatching] = useState(false);
  const [pushIds, setPushIds] = useState<string[] | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [bulkUpdating, setBulkUpdating] = useState(false);
  const [bulkStatusTarget, setBulkStatusTarget] = useState("");
  const [statusCounts, setStatusCounts] = useState<StatusCounts>({
    all: 0,
    pending: 0,
    processing: 0,
    shipped: 0,
    delivered: 0,
    cancelled: 0,
  });






  useEffect(() => {
    const controller = new AbortController();
    const delay = orders.length === 0 ? 0 : 250;
    const timer = window.setTimeout(async () => {
      setRefreshing(true);
      setLoadError("");
      try {
        const query = orderListQuery(
          {
            search: searchTerm,
            shippingFilter,
            paymentFilter,
            dateSelection,
            sourceFilter,
            sourceSlugFilter,
            followUpFilter,
            csClosingFilter,
            assignedCsFilter,
            csReasonFilter,
          },
          page,
          !sourceSlugOptions,
        );
        const response = await fetch(`/api/admin/orders?${query}`, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success)
          throw new Error(payload.error || "Daftar order gagal dimuat.");
        const nextOrders: OrderItem[] = Array.isArray(payload.data)
          ? payload.data.map(mapOrder)
          : [];
        if (payload.crm_templates) {
          setCrmTemplates((current) => ({
            ...current,
            ...payload.crm_templates,
          }));
        }
        if (Array.isArray(payload.source_options)) {
          setSourceSlugOptions(
            (payload.source_options as Array<{ value: string; label: string; count: number }>).map((option) => ({
              value: String(option.value),
              label: `${option.label} (${Number(option.count) || 0})`,
            })),
          );
        }
        if (Array.isArray(payload.reason_options)) {
          setReasonOptions(
            (payload.reason_options as Array<{ id: number; label: string; category: string }>).map((option) => ({
              value: String(option.id),
              label: option.label,
            })),
          );
        }
        setOrders(nextOrders);
        setSelectedOrderIds((current) =>
          current.filter((id) =>
            nextOrders.some((order) => order.id === id),
          ),
        );
        setPagination({
          page: Number(payload.pagination?.page) || page,
          limit: Number(payload.pagination?.limit) || 25,
          totalItems: Number(payload.pagination?.total_items) || 0,
          totalPages: Number(payload.pagination?.total_pages) || 0,
        });
        setSummary({
          totalOrders: Number(payload.summary?.total_orders) || 0,
          unpaidCount: Number(payload.summary?.unpaid_count) || 0,
          highRiskCount: Number(payload.summary?.high_risk_count) || 0,
          totalValue: Number(payload.summary?.total_value) || 0,
        });
        setStatusCounts({
          all: Number(payload.status_counts?.all) || 0,
          pending: Number(payload.status_counts?.pending) || 0,
          processing: Number(payload.status_counts?.processing) || 0,
          shipped: Number(payload.status_counts?.shipped) || 0,
          delivered: Number(payload.status_counts?.delivered) || 0,
          cancelled: Number(payload.status_counts?.cancelled) || 0,
        });
        if (payload.cs_counts) {
          setCsCounts({
            unfollowed: Number(payload.cs_counts.unfollowed) || 0,
            followed: Number(payload.cs_counts.followed) || 0,
            closed: Number(payload.cs_counts.closed) || 0,
          });
        }
        if (payload.cs_meta) {
          setCsMeta({
            unlinkedFallback: Boolean(payload.cs_meta.unlinked_fallback),
            overflowCount: Number(payload.cs_meta.overflow_count) || 0,
            canReassign: Boolean(payload.cs_meta.can_reassign),
          });
          if (Array.isArray(payload.cs_meta.cs_options)) {
            setCsOptions(
              (payload.cs_meta.cs_options as Array<{ id: number; label: string }>).map((item) => ({
                value: String(item.id),
                label: item.label,
              })),
            );
          }
        }
      } catch (error) {
        if (!(error instanceof Error && error.name === "AbortError")) {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Daftar order gagal dimuat.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    page,
    paymentFilter,
    requestVersion,
    searchTerm,
    shippingFilter,
    dateSelection,
    sourceFilter,
    sourceSlugFilter,
    followUpFilter,
    csClosingFilter,
    assignedCsFilter,
    csReasonFilter,
  ]);

  // Keep the row's Belum FU / Sudah FU badge and quick-filter counts in sync
  // immediately when a WA chip is clicked or undone in CrmActionGroup (REQ-281).
  useEffect(() => {
    const syncFollowUp = (event: Event) => {
      const detail = (event as CustomEvent<{ orderId: string; row: OrderFollowUp }>).detail;
      if (!detail?.orderId || !detail?.row) return;
      setOrders((current) => {
        let deltaFollowed = 0;
        const next = current.map((order) => {
          if (order.id !== detail.orderId) return order;
          const nextRows = [
            ...(order.followUps ?? []).filter((entry) => entry.step !== detail.row.step),
            detail.row,
          ];
          const isVoid = isOrderVoidForCs({
            shippingStatus: order.shippingStatus,
          });
          if (!isVoid) {
            const wasFollowed = hasCompletedFollowUp(order.followUps);
            const isFollowed = hasCompletedFollowUp(nextRows);
            if (!wasFollowed && isFollowed) deltaFollowed = 1;
            else if (wasFollowed && !isFollowed) deltaFollowed = -1;
          }
          return { ...order, followUps: nextRows };
        });
        if (deltaFollowed !== 0) {
          setCsCounts((prev) => ({
            ...prev,
            unfollowed: Math.max(0, prev.unfollowed - deltaFollowed),
            followed: Math.max(0, prev.followed + deltaFollowed),
          }));
        }
        return next;
      });
    };
    window.addEventListener("adsbook:follow-up-saved", syncFollowUp);
    return () => window.removeEventListener("adsbook:follow-up-saved", syncFollowUp);
  }, []);

  const filteredOrders = orders;
  const firstVisibleOrder =
    pagination.totalItems === 0
      ? 0
      : (pagination.page - 1) * pagination.limit + 1;
  const lastVisibleOrder =
    pagination.totalItems === 0
      ? 0
      : firstVisibleOrder + filteredOrders.length - 1;
  const activeFilterCount = [
    dateSelection.filter !== "all",
    shippingFilter !== "all",
    paymentFilter !== "all",
    sourceFilter !== "all",
    sourceSlugFilter !== "all",
    followUpFilter !== "all",
    csClosingFilter !== "all",
    assignedCsFilter !== "all",
    csReasonFilter !== "all",
  ].filter(Boolean).length;
  const hasFilters =
    searchTerm.trim() !== "" ||
    dateSelection.filter !== "all" ||
    shippingFilter !== "all" ||
    paymentFilter !== "all" ||
    sourceFilter !== "all" ||
    sourceSlugFilter !== "all" ||
    followUpFilter !== "all" ||
    csClosingFilter !== "all" ||
    assignedCsFilter !== "all" ||
    csReasonFilter !== "all";
  const handleCsClosingChange = async (orderId: string, nextStatus: CsClosingStatus) => {
    setUpdatingOrderId(orderId);
    setUpdateNotice("");
    try {
      const response = await fetch(`/api/admin/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-cs-closing", cs_closing_status: nextStatus }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: {
          cs_closing_status?: CsClosingStatus;
          cs_closed_at?: string | null;
          effective_cs_closing?: EffectiveCsClosingStatus;
        };
      };
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error || "Gagal memperbarui status Closing.");
      }
      setOrders((current) =>
        current.map((order) =>
          order.id === orderId
            ? {
                ...order,
                csClosingStatus: payload.data?.cs_closing_status ?? nextStatus,
                csClosedAt: payload.data?.cs_closed_at ?? null,
                effectiveCsClosing: payload.data?.effective_cs_closing ?? nextStatus,
              }
            : order,
        ),
      );
      setUpdateNotice(payload.message || "Status Closing berhasil diperbarui.");
      setRequestVersion((current) => current + 1);
    } catch (error) {
      setUpdateNotice(
        error instanceof Error ? error.message : "Gagal memperbarui status Closing.",
      );
    } finally {
      setUpdatingOrderId("");
    }
  };
  const handleShippingStatusChange = async (
    orderId: string,
    shippingStatus: string,
  ) => {
    setUpdatingOrderId(orderId);
    setUpdateNotice("");
    try {
      const response = await fetch(`/api/admin/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipping_status: shippingStatus }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error || "Gagal memperbarui status pengiriman");
      }
      setOrders((current) =>
        current.map((order) =>
          order.id === orderId ? { ...order, shippingStatus } : order,
        ),
      );
      setUpdateNotice("Status pengiriman berhasil diperbarui.");
    } catch (error) {
      setUpdateNotice(
        error instanceof Error
          ? error.message
          : "Gagal memperbarui status pengiriman.",
      );
    } finally {
      setUpdatingOrderId("");
    }
  };
  const handleRefreshScoring = async (orderId: string) => {
    setUpdatingOrderId(orderId);
    setUpdateNotice("");
    try {
      const response = await fetch(`/api/admin/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh-scoring" }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: {
          receiver_delivery_rate?: number | null;
          receiver_risk_label?: RiskLevel | string | null;
        };
      };
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error || "Gagal memperbarui risiko RTS dari Mengantar.");
      }
      if (payload.data) {
        const nextRate =
          payload.data.receiver_delivery_rate == null
            ? -1
            : Number(payload.data.receiver_delivery_rate);
        const nextRisk = toRiskLevel(payload.data.receiver_risk_label);
        setOrders((current) =>
          current.map((order) =>
            order.id === orderId
              ? { ...order, receiverDeliveryRate: nextRate, receiverRiskLabel: nextRisk }
              : order,
          ),
        );
      }
      setUpdateNotice(payload.message || "Risiko RTS berhasil diperbarui dari Mengantar.");
    } catch (error) {
      setUpdateNotice(
        error instanceof Error ? error.message : "Gagal memperbarui risiko RTS.",
      );
    } finally {
      setUpdatingOrderId("");
    }
  };

  const handleBulkStatusChange = async (shippingStatus: string) => {
    const orderIds = [...selectedOrderIds];
    if (orderIds.length === 0 || !shippingLabels[shippingStatus]) return;
    // A bulk change is one click away from many orders; voiding ones cannot be undone.
    const voids = shippingStatus === "cancelled" || shippingStatus === "returned";
    if (!(await confirm({
      title: `Ubah ${orderIds.length} pesanan ke ${shippingLabels[shippingStatus]}?`,
      description: voids
        ? "Pesanan jadi batal dan tidak bisa dikirim lagi. Langkah ini tidak dapat dibatalkan."
        : "Status pengiriman pesanan terpilih akan diganti.",
      confirmLabel: `Ubah ke ${shippingLabels[shippingStatus]}`,
      cancelLabel: "Kembali",
      tone: voids ? "destructive" : "default",
    }))) return;

    const previousOrders = orders;
    const previousStatusCounts = statusCounts;
    const selectedOrders = previousOrders.filter((order) =>
      orderIds.includes(order.id),
    );
    setBulkUpdating(true);
    setBulkStatusTarget(shippingStatus);
    setUpdateNotice("");
    setOrders((current) =>
      current.map((order) =>
        orderIds.includes(order.id)
          ? { ...order, shippingStatus }
          : order,
      ),
    );
    setStatusCounts((current) => {
      const next = { ...current };
      for (const order of selectedOrders) {
        const previousStatus = order.shippingStatus as QuickStatus;
        if (previousStatus in next && previousStatus !== shippingStatus) {
          next[previousStatus] = Math.max(0, next[previousStatus] - 1);
        }
      }
      if (shippingStatus in next) {
        next[shippingStatus as QuickStatus] += selectedOrders.filter(
          (order) => order.shippingStatus !== shippingStatus,
        ).length;
      }
      return next;
    });

    try {
      const response = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_ids: orderIds, status: shippingStatus }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: { updated_count?: number };
      };
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error || "Gagal memperbarui status order.");
      }
      const updatedCount =
        payload.data?.updated_count == null
          ? orderIds.length
          : Number(payload.data.updated_count);
      setSelectedOrderIds([]);
      setUpdateNotice(
        payload.message ||
          `${updatedCount} order berhasil diubah ke ${shippingLabels[shippingStatus]}.`,
      );
      setRequestVersion((current) => current + 1);
    } catch (error) {
      setOrders(previousOrders);
      setStatusCounts(previousStatusCounts);
      setUpdateNotice(
        error instanceof Error
          ? error.message
          : "Gagal memperbarui status order.",
      );
    } finally {
      setBulkUpdating(false);
      setBulkStatusTarget("");
    }
  };

  // Every push opens the dialog first: drop-off or a scheduled pickup (PRD A46).
  // Whether this dialog sent anything: closing it after Batal keeps the selection.
  const pushSent = useRef(false);
  const dispatchOrders = (orderIds: string[]) => {
    if (!orderIds.length) return;
    pushSent.current = false;
    setPushIds(orderIds);
  };
  const submitPush = async (pickup: MengantarPickupChoice) => {
    const orderIds = pushIds ?? [];
    // Set before the request: a failed answer may still have pushed some.
    pushSent.current = true;
    setDispatching(true);
    setUpdateNotice("");
    try {
      const response = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dispatch-orders", orderIds, pickup }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal push order ke Mengantar.");
      }
      const message = payload.message || "Push selesai.";
      setUpdateNotice(message);
      return { message, results: (payload.data?.results ?? []) as MengantarPushResult[] };
    } finally {
      setDispatching(false);
    }
  };
  const closePush = (open: boolean) => {
    if (open) return;
    setPushIds(null);
    if (!pushSent.current) return;
    setSelectedOrderIds([]);
    setRequestVersion((v) => v + 1);
  };
  const deleteOrders = async (orderIds: string[]) => {
    if (orderIds.length === 0) return;
    if (!(await confirm({ title: `Hapus ${orderIds.length} pesanan?`, description: "Pesanan terhapus permanen dan tidak dapat dikembalikan.", confirmLabel: "Hapus pesanan" }))) {
      return;
    }
    setDispatching(true);
    setUpdateNotice("");
    try {
      const response = await fetch("/api/admin/orders", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: orderIds }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal menghapus pesanan.");
      }
      setUpdateNotice(payload.message || `Berhasil menghapus ${orderIds.length} pesanan.`);
      setSelectedOrderIds([]);
      setRequestVersion((v) => v + 1);
    } catch (error) {
      setUpdateNotice(
        error instanceof Error ? error.message : "Gagal menghapus pesanan.",
      );
    } finally {
      setDispatching(false);
    }
  };

  const resetFilters = () => {
    setSearchTerm("");
    setShippingFilter("all");
    setPaymentFilter("all");
    setDateSelection({ filter: "all", start: "", end: "" });
    setSourceFilter("all");
    setSourceSlugFilter("all");
    setFollowUpFilter("all");
    setCsClosingFilter("all");
    setAssignedCsFilter("all");
    setCsReasonFilter("all");
    setPage(1);
  };
  const crmUrls = useMemo(
    () =>
      new Map(
        orders.map((order) => {
          const urls = Object.fromEntries(
            crmSteps.map((step) => {
              const text = renderCrmMessage(crmTemplates[step], {
                customerName: order.customerName,
                customerPhone: order.customerPhone,
                address: order.address,
                district: order.district,
                city: order.city,
                province: order.province,
                orderNumber: order.orderNumber,
                productName: order.productName,
                variantName: order.variantName,
                items: order.items,
                productPrice: order.productPrice,
                shippingCost: order.shippingCost,
                totalAmount: order.totalAmount,
                courierCode: order.courierCode,
                cnoteNo: order.cnoteNo,
                sellerName: order.sellerName,
                bankAccounts: order.bankAccounts,
                epaymentLink: order.epaymentLink,
                orderDetailsLink: order.orderDetailsLink,
              });
              return [
                String(step),
                buildWaUrl(order.customerPhone, text),
              ] as const;
            }),
          );
          return [order.id, urls] as const;
        }),
      ),
    [crmTemplates, orders],
  );

  const renderCrmActions = (order: OrderItem) => {
    const urls = crmUrls.get(order.id) || {};
    return (
      <CrmActionGroup
        crmUrls={urls}
        orderId={order.id}
        initialRows={order.followUps}
      />
    );
  };
  if (loading)
    return (
      <div
        className="h-96 animate-pulse rounded-lg bg-muted"
        aria-label="Memuat daftar order"
        aria-busy="true"
      />
    );
  if (loadError && orders.length === 0)
    return (
      <DataState
        variant="error"
        title="Order gagal dimuat"
        description={loadError}
        actionLabel="Coba lagi"
        onAction={() => {
          setLoading(true);
          setRequestVersion((current) => current + 1);
        }}
      />
    );

  const dispatchableOrders = filteredOrders.filter((order) => order.dispatchEligible);
  const visibleDispatchableIds = dispatchableOrders.map((order) => order.id);
  const visibleOrderIds = filteredOrders.map((order) => order.id);
  const selectedDispatchIds = visibleDispatchableIds.filter((orderId) =>
    selectedOrderIds.includes(orderId),
  );
  const allVisibleSelected =
    visibleOrderIds.length > 0 &&
    visibleOrderIds.every((orderId) => selectedOrderIds.includes(orderId));
  return (
    <div className="space-y-5">
      {confirmDialog}
      <MengantarPushDialog
        open={pushIds !== null}
        onOpenChange={closePush}
        orderLabels={(pushIds ?? []).map((id) => ({ id, label: orders.find((order) => order.id === id)?.orderNumber ?? `#${id}` }))}
        submit={submitPush}
      />
      {loadError && (
        <div
          className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs font-medium text-destructive sm:flex-row sm:items-center sm:justify-between"
          role="alert"
        >
          <span>{loadError}</span>
          <Button
            variant="secondary"
            onClick={() => setRequestVersion((current) => current + 1)}
            size="lg"
            className="shrink-0"
          >
            Coba lagi
          </Button>
        </div>
      )}
      {csMeta.unlinkedFallback && (
        <div
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs font-medium text-amber-900 dark:text-amber-200"
          role="status"
        >
          Akun CS ini belum ditautkan ke nomor WhatsApp di Pengaturan → Nomor WhatsApp. Menampilkan seluruh pesanan sementara agar tidak ada order terlewat.
        </div>
      )}
      {csMeta.overflowCount > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs font-medium text-rose-800 dark:text-rose-300"
          role="status"
        >
          <span>
            {csMeta.overflowCount} order masuk saat kuota harian semua CS penuh (overflow).
          </span>
          {csMeta.canReassign && (
            <a href="/admin/settings/whatsapp" className="font-semibold underline underline-offset-4">
              Atur kuota & nomor backup
            </a>
          )}
        </div>
      )}
      <section
        className="grid grid-cols-2 gap-3 xl:grid-cols-4"
        aria-label="Ringkasan order"
      >
        <KpiCard
          label="Total order"
          value={summary.totalOrders.toLocaleString("id-ID")}
          note="Semua pesanan masuk"
        />
        <KpiCard
          label="Belum dibayar"
          value={summary.unpaidCount.toLocaleString("id-ID")}
          note="Order online menunggu pembayaran"
          valueClassName="text-amber-700 dark:text-amber-400"
        />
        <KpiCard
          label="Risiko RTS tinggi"
          value={summary.highRiskCount.toLocaleString("id-ID")}
          note="Prioritaskan verifikasi penerima"
          valueClassName="text-rose-700 dark:text-rose-400"
        />
        <KpiCard
          label="Nilai order"
          value={formatCurrency(summary.totalValue)}
          note="Nilai bruto semua status"
        />
      </section>

      <nav
        className="flex gap-2 overflow-x-auto pb-1"
        aria-label="Filter cepat status order"
      >
        {quickStatusFilters.map((filter) => {
          const active = shippingFilter === filter.value;
          return (
            <button
              key={filter.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setShippingFilter(filter.value);
                setPage(1);
              }}
              className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors ${
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-foreground hover:bg-accent"
              }`}
            >
              {filter.value !== "all" && (
                <span
                  className={`size-2 shrink-0 rounded-full ${shippingStatusStyles[filter.value] || "bg-muted-foreground"}`}
                  aria-hidden="true"
                />
              )}
              {filter.label}
              <span
                className={`min-w-5 rounded-full px-1.5 py-0.5 text-xs tabular-nums ${
                  active
                    ? "bg-primary-foreground/20 text-primary-foreground"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                {statusCounts[filter.value]}
              </span>
            </button>
          );
        })}
        <span className="mx-1 hidden h-6 w-px self-center bg-border sm:inline-block" aria-hidden="true" />
        <button
          type="button"
          aria-pressed={followUpFilter === "unfollowed"}
          onClick={() => {
            setFollowUpFilter((current) => (current === "unfollowed" ? "all" : "unfollowed"));
            setPage(1);
          }}
          className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors ${
            followUpFilter === "unfollowed"
              ? "border-amber-600 bg-amber-600 text-white"
              : "border-amber-500/30 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300"
          }`}
        >
          Belum FU
          <span
            className={`min-w-5 rounded-full px-1.5 py-0.5 text-xs tabular-nums ${
              followUpFilter === "unfollowed"
                ? "bg-white/20 text-white"
                : "bg-amber-500/20 text-amber-900 dark:text-amber-200"
            }`}
          >
            {csCounts.unfollowed}
          </span>
        </button>
        <button
          type="button"
          aria-pressed={followUpFilter === "followed"}
          onClick={() => {
            setFollowUpFilter((current) => (current === "followed" ? "all" : "followed"));
            setPage(1);
          }}
          className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors ${
            followUpFilter === "followed"
              ? "border-emerald-700 bg-emerald-700 text-white"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
          }`}
        >
          Sudah FU
          <span
            className={`min-w-5 rounded-full px-1.5 py-0.5 text-xs tabular-nums ${
              followUpFilter === "followed"
                ? "bg-white/20 text-white"
                : "bg-emerald-500/20 text-emerald-800 dark:text-emerald-300"
            }`}
          >
            {csCounts.followed}
          </span>
        </button>
        <button
          type="button"
          aria-pressed={csClosingFilter === "closed"}
          onClick={() => {
            setCsClosingFilter((current) => (current === "closed" ? "all" : "closed"));
            setPage(1);
          }}
          className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors ${
            csClosingFilter === "closed"
              ? "border-emerald-700 bg-emerald-700 text-white"
              : "border-emerald-500/30 bg-card text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400"
          }`}
        >
          Closing
          <span
            className={`min-w-5 rounded-full px-1.5 py-0.5 text-xs tabular-nums ${
              csClosingFilter === "closed"
                ? "bg-white/20 text-white"
                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
            }`}
          >
            {csCounts.closed}
          </span>
        </button>
      </nav>

      {selectedOrderIds.length > 0 && (
        <section
          className="sticky top-3 z-20 flex flex-col gap-3 rounded-lg border border-border bg-card/95 p-4 backdrop-blur sm:flex-row sm:items-center sm:justify-between"
          aria-label="Aksi bulk order"
        >
          <div>
            <p className="text-sm font-semibold text-foreground">
              {selectedOrderIds.length} order dipilih
            </p>
            <button
              type="button"
              onClick={() => setSelectedOrderIds([])}
              className="mt-1 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Batalkan pilihan
            </button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Select
              value={bulkStatusTarget}
              disabled={bulkUpdating || dispatching}
              onValueChange={(value) => {
                if (value) void handleBulkStatusChange(value);
              }}
            >
              <SelectTrigger
                aria-label="Ubah status order terpilih"
                className="w-full min-w-48 sm:w-auto"
              >
                {bulkUpdating ? (
                  <span
                    className="size-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"
                    aria-hidden="true"
                  />
                ) : null}
                <SelectValue placeholder="Ubah status ke…" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(shippingLabels).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedDispatchIds.length > 0 && (
              <Button
                type="button"
                onClick={() => dispatchOrders(selectedDispatchIds)}
                disabled={dispatching || bulkUpdating || updatingOrderId !== ""}
                className="w-full sm:w-auto"
              >
                {dispatching ? (
                  <span
                    className="mr-2 size-4 shrink-0 animate-spin rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground"
                    aria-hidden="true"
                  />
                ) : null}
                Push {selectedDispatchIds.length} ke Mengantar
              </Button>
            )}
            <Button
              type="button"
              variant="destructive"
              onClick={() => void deleteOrders(selectedOrderIds)}
              disabled={dispatching || bulkUpdating}
              className="w-full sm:w-auto"
            >
              Hapus {selectedOrderIds.length} Order
            </Button>
          </div>
        </section>
      )}

      <section className="bg-transparent">
        <div className="pb-5">
          <FilterBar>
            <FilterField label="Cari order" htmlFor="search-order" size="grow">
              <SearchInput
                id="search-order"
                placeholder="Invoice, nama, WA, atau resi"
                value={searchTerm}
                onValueChange={(value) => {
                  setSearchTerm(value);
                  setPage(1);
                }}
              />
            </FilterField>
            {/* Phones: search stays, the rest folds behind "Filter" so the first
                order shows on the first screen; `contents` keeps them flex items. */}
            <Button type="button" variant="outline" className="md:hidden" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
              <Filter aria-hidden="true" />Filter{activeFilterCount ? ` (${activeFilterCount})` : ""}
            </Button>
            <div className={filtersOpen ? "contents" : "contents max-md:hidden"}>
            <FilterField label="Periode order" htmlFor="filter-date" size="sm">
              <AdminDateRangeFilter
                value={dateSelection}
                onChange={(next) => {
                  setDateSelection(next);
                  setPage(1);
                }}
              />
            </FilterField>
            <FilterField label="Status pengiriman" htmlFor="filter-shipping" size="sm">
              <FilterSelect
                id="filter-shipping"
                icon={Truck}
                value={shippingFilter}
                onValueChange={(value) => {
                  setShippingFilter(value);
                  setPage(1);
                }}
                options={SHIPPING_FILTER_OPTIONS}
              />
            </FilterField>
            <FilterField label="Status pembayaran" htmlFor="filter-payment" size="sm">
              <FilterSelect
                id="filter-payment"
                icon={CreditCard}
                value={paymentFilter}
                onValueChange={(value) => {
                  setPaymentFilter(value);
                  setPage(1);
                }}
                options={PAYMENT_FILTER_OPTIONS}
              />
            </FilterField>
            <FilterField label="Sumber lead" htmlFor="filter-source" size="sm">
              <FilterSelect
                id="filter-source"
                icon={Megaphone}
                value={sourceFilter}
                onValueChange={(value) => {
                  setSourceFilter(value);
                  setPage(1);
                }}
                options={SOURCE_FILTER_OPTIONS}
              />
            </FilterField>
            <FilterField label="Halaman sumber" htmlFor="filter-source-page" size="sm">
              <FilterSelect
                id="filter-source-page"
                icon={PanelsTopLeft}
                value={sourceSlugFilter}
                onValueChange={(value) => {
                  setSourceSlugFilter(value);
                  setPage(1);
                }}
                options={[
                  { value: "all", label: "Semua halaman" },
                  { value: SOURCE_SLUG_MANUAL_FILTER, label: "Pesanan manual" },
                  ...(sourceSlugOptions ?? []),
                  ...(sourceSlugFilter !== "all" &&
                  sourceSlugFilter !== SOURCE_SLUG_NONE_FILTER &&
                  sourceSlugFilter !== SOURCE_SLUG_MANUAL_FILTER &&
                  !(sourceSlugOptions ?? []).some((option) => option.value === sourceSlugFilter)
                    ? [{ value: sourceSlugFilter, label: sourceSlugFilter }]
                    : []),
                  { value: SOURCE_SLUG_NONE_FILTER, label: SOURCE_SLUG_NONE_LABEL },
                ]}
              />
            </FilterField>
            {reasonOptions && reasonOptions.length > 0 && (
              <FilterField label="Alasan order" htmlFor="filter-reason" size="sm">
                <FilterSelect
                  id="filter-reason"
                  icon={Tag}
                  value={csReasonFilter}
                  onValueChange={(value) => {
                    setCsReasonFilter(value);
                    setPage(1);
                  }}
                  options={[
                    { value: "all", label: "Semua alasan" },
                    ...reasonOptions,
                    { value: "none", label: "Tanpa alasan" },
                  ]}
                />
              </FilterField>
            )}
            {csOptions && csOptions.length > 0 && (
              <FilterField label="CS tertugas" htmlFor="filter-cs" size="sm">
                <FilterSelect
                  id="filter-cs"
                  icon={Users}
                  value={assignedCsFilter}
                  onValueChange={(value) => {
                    setAssignedCsFilter(value);
                    setPage(1);
                  }}
                  options={[
                    { value: "all", label: "Semua CS" },
                    ...csOptions,
                    { value: "unassigned", label: "Belum di-assign" },
                  ]}
                />
              </FilterField>
            )}
            </div>
            <Button type="button" onClick={() => setManualOrderOpen(true)}>
              <PackagePlus aria-hidden="true" /> Pesanan Manual
            </Button>
            <Button variant="outline" onClick={resetFilters} disabled={!hasFilters}>
              <RotateCcw aria-hidden="true" /> Reset
            </Button>
            <ExportCsvButton
              kind="orders"
              query={new URLSearchParams(
                orderListQuery(
                  {
                    search: searchTerm,
                    shippingFilter,
                    paymentFilter,
                    dateSelection,
                    sourceFilter,
                    sourceSlugFilter,
                    followUpFilter,
                    csClosingFilter,
                    assignedCsFilter,
                    csReasonFilter,
                  },
                  1,
                  false,
                ),
              )}
              title="Semua order dengan filter ini, satu baris per produk"
            />
          </FilterBar>
          <p
            className="mt-3 text-xs font-medium text-muted-foreground"
            aria-live="polite"
          >
            {refreshing
              ? "Memperbarui…"
              : `Menampilkan ${firstVisibleOrder}–${lastVisibleOrder} dari ${pagination.totalItems} order`}
          </p>
          {/* lazy: the ready orders of this page and filter (≤ 20), not every page; the
              endpoint takes 50 a call. Upgrade: a server-side "all ready" query. */}
          {visibleDispatchableIds.length > 0 && selectedOrderIds.length === 0 && (
            <Button type="button" variant="outline" className="mt-3" disabled={dispatching} onClick={() => dispatchOrders(visibleDispatchableIds)}>
              <Truck aria-hidden="true" />
              Push semua yang siap ({visibleDispatchableIds.length}) ke Mengantar
            </Button>
          )}
          {updateNotice && (
            <p className="mt-2 text-xs font-medium text-foreground" role="status">
              {updateNotice}
            </p>
          )}
        </div>


        <div className="grid grid-cols-1 gap-3 py-3 lg:hidden" aria-label="Daftar order mobile">
            {filteredOrders.map((order) => {
              const selected = selectedOrderIds.includes(order.id);
              return (
              <article
                key={order.id}
                className="rounded-lg border border-border bg-card p-3.5 transition-colors"
              >
                <div className="flex items-start gap-2.5">
                  <Checkbox
                    checked={selected}
                    onCheckedChange={(checked) =>
                      setSelectedOrderIds((current) =>
                        checked
                          ? [...new Set([...current, order.id])]
                          : current.filter((id) => id !== order.id),
                      )
                    }
                    aria-label={`Pilih order ${order.orderNumber}`}
                    className="mt-0.5 size-5"
                  />
                  <div className="min-w-0 flex-1">
                    <a
                      href={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
                      className="break-all font-semibold text-foreground hover:underline"
                    >
                      <HighlightSearchMatch text={order.orderNumber} query={searchTerm} />
                    </a>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-xs text-muted-foreground">{formatDateTime(order.createdAt)}</span>
                      <RiskBadge level={order.receiverRiskLabel} deliveryRate={order.receiverDeliveryRate} compact />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <OrderPaymentLine order={order} />
                      <OrderSourceLine order={order} />
                    </div>
                    <div className="mt-1.5">
                      <CsStatusBadges order={order} />
                    </div>
                  </div>
                  <OrderActionMenu
                    order={order}
                    updatingOrderId={updatingOrderId}
                    dispatching={dispatching}
                    onDispatch={(id) => dispatchOrders([id])}
                    onDelete={(id) => void deleteOrders([id])}
                    onShippingStatusChange={(id, status) => void handleShippingStatusChange(id, status)}
                    onRefreshScoring={(id) => void handleRefreshScoring(id)}
                    onCsClosingChange={(id, status) => void handleCsClosingChange(id, status)}
                  />
                </div>

                <div className="mt-3 border-t border-border pt-3 text-sm">
                  <p className="flex min-w-0 items-baseline justify-between gap-2">
                    <a href={`/admin/orders/${encodeURIComponent(order.orderNumber)}`} className="min-w-0 truncate font-semibold text-foreground hover:underline">
                      {order.customerName}
                    </a>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{order.customerPhone}</span>
                  </p>
                  <BuyerArea order={order} className="mt-0.5" />
                  <p className="mt-2 flex min-w-0 items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                      {[order.productName, order.variantName].filter(Boolean).join(" · ") || "Produk"}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-foreground">{formatCurrency(order.totalAmount)}</span>
                  </p>
                  <p className="mt-0.5 flex min-w-0 items-baseline justify-between gap-2 text-xs">
                    <span className={`min-w-0 truncate font-semibold ${deliveryStatus(order).tone}`}>{deliveryStatus(order).label}</span>
                    <span className="shrink-0 font-mono text-muted-foreground">
                      {order.courierCode || "—"}{order.cnoteNo ? ` · ${order.cnoteNo}` : ""}
                    </span>
                  </p>
                </div>

                {order.providerDispatchError && (
                  <p className="mt-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                    <span className="font-semibold">Kendala push:</span> {providerDispatchErrorText(order.providerDispatchError)}
                  </p>
                )}
                <div className="mt-3">{renderCrmActions(order)}</div>
              </article>
            ); })}
          </div>
        <div className="hidden overflow-x-auto rounded-lg border border-border bg-card lg:block" aria-label="Tabel order desktop">
            <Table className="min-w-[1180px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-12 px-4 py-3">
                    <Checkbox
                      checked={
                        allVisibleSelected
                          ? true
                          : selectedOrderIds.some((orderId) =>
                              visibleOrderIds.includes(orderId),
                            )
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(checked) =>
                        setSelectedOrderIds((current) =>
                          checked
                            ? [
                                ...new Set([
                                  ...current,
                                  ...visibleOrderIds,
                                ]),
                              ]
                            : current.filter(
                                (orderId) =>
                                  !visibleOrderIds.includes(orderId),
                              ),
                        )
                      }
                      aria-label="Pilih semua order di halaman ini"
                    />
                  </TableHead>
                  <TableHead className="w-48 border-r border-border px-5 py-3">
                    Invoice
                  </TableHead>
                  <TableHead className="w-52 px-4 py-3">Pemesan</TableHead>
                  <TableHead className="w-44 px-4 py-3">Risiko RTS</TableHead>
                  <TableHead className="w-48 px-4 py-3">Pengiriman</TableHead>
                  <TableHead className="w-48 px-4 py-3 text-right">
                    Produk &amp; Total
                  </TableHead>
                  <TableHead className="w-80 px-4 py-3">WhatsApp CRM</TableHead>
                  <TableHead className="sticky right-0 z-10 w-28 border-l border-border bg-muted px-4 py-3 text-right">
                    Aksi
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredOrders.map((order) => {
                  const selected = selectedOrderIds.includes(order.id);
                  return (
                  <TableRow
                    key={order.id}
                    className="align-top transition-colors"
                  >
                    <TableCell className="px-4 py-4">
                      <Checkbox
                        checked={selected}
                        onCheckedChange={(checked) =>
                          setSelectedOrderIds((current) =>
                            checked
                              ? [...new Set([...current, order.id])]
                              : current.filter((id) => id !== order.id),
                          )
                        }
                        aria-label={`Pilih order ${order.orderNumber}`}
                      />
                    </TableCell>
                    <TableCell className="border-r border-border px-5 py-4">
                      <a
                        href={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
                        className="whitespace-nowrap font-semibold text-foreground hover:underline"
                      >
                        <HighlightSearchMatch
                          text={order.orderNumber}
                          query={searchTerm}
                        />
                      </a>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {formatDateTime(order.createdAt)}
                      </p>
                      <OrderPaymentLine order={order} className="mt-2 w-0 min-w-full" />
                      <OrderSourceLine order={order} className="mt-1 w-0 min-w-full" />
                    </TableCell>
                    <TableCell className="max-w-[210px] px-4 py-4">
                      <a
                        href={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
                        className="block truncate font-semibold text-foreground hover:underline"
                      >
                        {order.customerName}
                      </a>
                      <p className="mt-1 font-mono text-xs text-muted-foreground">
                        {order.customerPhone}
                      </p>
                      <BuyerArea order={order} className="mt-1" />
                    </TableCell>
                    <TableCell className="px-4 py-4">
                      <RiskBadge
                        level={order.receiverRiskLabel}
                        deliveryRate={order.receiverDeliveryRate}
                      />
                    </TableCell>
                    <TableCell className="px-4 py-4">
                      <p className={`font-semibold ${deliveryStatus(order).tone}`}>
                        {deliveryStatus(order).label}
                      </p>
                      <p className="mt-1 font-mono text-xs text-muted-foreground">
                        {order.courierCode}
                        {order.cnoteNo
                          ? ` · ${order.cnoteNo}`
                          : " · resi belum tersedia"}
                      </p>
                      {order.providerDispatchError && (
                        <p className="mt-1 max-w-[200px] text-xs font-semibold leading-tight text-destructive">
                          Error: {providerDispatchErrorText(order.providerDispatchError)}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-4 text-right">
                      {order.productName && (
                        <p className="ml-auto max-w-[180px] truncate text-xs font-semibold text-foreground">
                          {order.productName}
                        </p>
                      )}
                      {order.variantName && (
                        <p className="ml-auto mt-0.5 max-w-[180px] truncate text-xs text-muted-foreground">
                          {order.variantName}
                        </p>
                      )}
                      <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                        {formatCurrency(order.totalAmount)}
                      </p>
                    </TableCell>
                    <TableCell className="px-4 py-4">
                      <div className="w-80 space-y-1.5 whitespace-normal">
                        <CsStatusBadges order={order} />
                        {renderCrmActions(order)}
                      </div>
                    </TableCell>
                    <TableCell className="sticky right-0 z-10 border-l border-border bg-card px-4 py-4 text-right">
                      <OrderActionMenu
                        order={order}
                        updatingOrderId={updatingOrderId}
                        dispatching={dispatching}
                        onDispatch={(id) => dispatchOrders([id])}
                        onDelete={(id) => void deleteOrders([id])}
                        onShippingStatusChange={(id, status) => void handleShippingStatusChange(id, status)}
                        onRefreshScoring={(id) => void handleRefreshScoring(id)}
                        onCsClosingChange={(id, status) => void handleCsClosingChange(id, status)}
                      />
                    </TableCell>
                  </TableRow>
                ); })}
              </TableBody>
            </Table>
          </div>

        {pagination.totalPages > 1 && (
          <div className="mt-3 rounded-lg border border-border bg-card px-4 py-3 md:px-5">
            <Pagination>
              <PaginationContent className="w-full justify-between">
                <div className="flex items-center">
                  <p className="text-xs font-medium text-muted-foreground">
                    Halaman {pagination.page} dari {pagination.totalPages}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <PaginationItem>
                    <PaginationPrevious
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        if (!refreshing && pagination.page > 1)
                          setPage((c) => Math.max(1, c - 1));
                      }}
                      className={
                        refreshing || pagination.page <= 1
                          ? "pointer-events-none opacity-50"
                          : "cursor-pointer"
                      }
                    />
                  </PaginationItem>
                  <PaginationItem className="hidden sm:block">
                    <PaginationLink href="#" isActive>
                      {pagination.page}
                    </PaginationLink>
                  </PaginationItem>
                  {pagination.totalPages > pagination.page && (
                    <PaginationItem className="hidden sm:block">
                      <PaginationEllipsis />
                    </PaginationItem>
                  )}
                  <PaginationItem>
                    <PaginationNext
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        if (
                          !refreshing &&
                          pagination.page < pagination.totalPages
                        )
                          setPage((c) =>
                            Math.min(pagination.totalPages, c + 1),
                          );
                      }}
                      className={
                        refreshing || pagination.page >= pagination.totalPages
                          ? "pointer-events-none opacity-50"
                          : "cursor-pointer"
                      }
                    />
                  </PaginationItem>
                </div>
              </PaginationContent>
            </Pagination>
          </div>
        )}

        {filteredOrders.length === 0 && (
          <DataState
            variant="filtered-empty"
            title="Order tidak ditemukan"
            description="Ubah kata pencarian atau reset filter untuk melihat semua order."
            actionLabel="Reset filter"
            onAction={resetFilters}
            className="mt-3"
          />
        )}
      </section>
      <ManualOrderDialog
        open={manualOrderOpen}
        onOpenChange={setManualOrderOpen}
        onCreated={() => {
          setPage(1);
          setRequestVersion((v) => v + 1);
        }}
      />
    </div>
  );
}
