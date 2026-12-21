import { formatIdr } from "@/lib/format-idr";
import { isVoidOrder } from "@/lib/order-lifecycle";
import { deriveEffectiveCsClosing, type CsClosingStatus, type EffectiveCsClosingStatus } from "@/lib/order-cs-state";
import type { OrderReasonCategory, OrderReasonRecord } from "@/lib/order-reasons";
import { acceptedShipmentId, isDispatchOutcomeUnknown } from "@/lib/payment-dispatch-policy";
import { useConfirm } from "./useConfirm";
import { calculateCodCustomerTotal, calculateCodFeeBreakdown, paymentFeeIsSellers } from "@/lib/payment-fee-policy";
import { TrafficSourceBadge } from "./TrafficSourceBadge";
import { type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildWaUrl, defaultCrmTemplates, renderCrmMessage } from "../../lib/crm-template";
import { CrmActionGroup } from "./CrmActionGroup";
import { PaymentSwitchDialog } from "./PaymentSwitchDialog";
import { MengantarPushDialog } from "./MengantarPushDialog";
import type { MengantarPickupChoice } from "@/lib/mengantar-order";
import { CRM_STEPS } from "./CrmActionButton";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Badge } from "../ui/badge";
import { Button, buttonVariants } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "../ui/dialog";
import { toast } from "sonner";
import { SHIPPING_STATUS_LABELS } from "@/lib/shipping-status";
import { courierServiceLabel } from "@/lib/courier-names";
import { DistrictCombobox, type DistrictOption } from "@/components/admin/DistrictCombobox";
import { FilterSelect } from "@/components/admin/filter-bar";
import { etaLabel } from "@/lib/rate-check";
import {
  CURRENT_WEIGHT_LABEL,
  RECORDED_WEIGHT_LABEL,
  formatGrams,
  formatWeight,
  quoteUnitWeightKg,
  summarizeOrderWeight,
} from "@/lib/weight";
import { cn } from "@/lib/utils";
import { groupLocationResults } from "../../lib/location-search";
import {
  ArrowLeft,
  Copy,
  Check,
  Phone,
  MapPin,
  Package,
  Truck,
  CreditCard,
  ShieldAlert,
  MessageSquare,
  Trash2,
  ExternalLink,
  RefreshCw,
  Edit3,
  Loader2,
  Lock as LockIcon,
  Send,
} from "lucide-react";

type OrderItem = {
  id: number | string;
  variant_id: number;
  quantity: number;
  unit_price: number;
  variant_title: string | null;
  variant_sku: string | null;
  variant_compare_price?: number | null;
  weight_grams?: number | null;
  weight_recorded?: boolean;
  product_title: string | null;
};

type ReceiverPerformance = {
  checkedAt?: string;
  grade?: string | null;
  totals?: {
    total?: number;
    delivered?: number;
    rts?: number;
    undelivered?: number;
    inProgress?: number;
  };
};

type PaymentDetails = {
  provider_transaction_id: string | null;
  reference_id: string;
  channel_code: string;
  fee_bearer: string | null;
  status: string;
  amount: number;
  admin_fee: number;
  total_amount: number;
  expires_at: string | null;
  paid_at: string | null;
  failed_reason: string | null;
};

type Order = {
  id: number | string;
  order_number: string;
  warehouse_id: number | null;
  warehouse_name: string | null;
  customer_name: string;
  customer_phone: string;
  address: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  postal_code: string | null;
  destination_area_id: string | null;
  total_amount: number;
  shipping_cost: number;
  discount_amount?: number;
  cod_service_fee: number;
  cod_service_fee_vat: number;
  cod_fee_bearer: "buyer" | "seller";
  payment_method: string;
  /** Set when an operator moved this order off COD (src/lib/payment-switch.ts). */
  payment_switched_from?: string | null;
  payment_switched_at?: string | null;
  payment_switched_by?: string | null;
  /** COD only: whether it can still move to transfer/VA, and the total then. */
  payment_switch?: { available: boolean; reason: string | null; total_amount: number } | null;
  /** The buyer's /payment page for an unpaid prepaid order (fragment locator). */
  payment_link?: string | null;
  /** Follow-up context served with the order (templates, store, accounts, buyer links). */
  crm?: {
    templates?: Record<string, string>;
    seller_name?: string;
    bank_accounts?: string;
    epayment_link?: string | null;
    order_details_link?: string | null;
  };
  payment_status: string;
  shipping_status: string;
  /** Set once the order is void; see `isVoidOrder`. */
  stock_restored_at?: string | null;
  confirmed_at: string | null;
  cs_closing_status?: CsClosingStatus | null;
  cs_closed_at?: string | null;
  effective_cs_closing?: EffectiveCsClosingStatus;
  cs_reason_id?: number | null;
  cs_reason_label?: string | null;
  cs_reason_category?: OrderReasonCategory | null;
  cs_note?: string | null;
  assigned_whatsapp_id?: number | null;
  assigned_cs_id?: number | null;
  assigned_cs_name?: string | null;
  assigned_whatsapp_phone?: string | null;
  cs_assignment_overflow?: boolean;
  can_reassign_cs?: boolean;
  cs_options?: Array<{ id: number; label: string; phone: string; is_active: boolean }>;
  courier_code: string | null;
  courier_service: string | null;
  cnote_no: string | null;
  provider_order_id: string | null;
  provider_dispatch_error: string | null;
  dispatchEligible?: boolean;
  dispatchReason?: string | null;
  receiver_delivery_rate: number | null;
  receiver_risk_label: string | null;
  receiver_performance: ReceiverPerformance | null;
  /** "not-whitelisted" when Mengantar refused the lookup for this account. */
  receiver_performance_unavailable?: string | null;
  receiver_performance_checked_at: string | null;
  ad_click_ids?: string | null;
  source_page_path?: string | null;
  created_at: string;
  kelola?: KelolaSync | null;
  payment: PaymentDetails | null;
  items: OrderItem[];
};

type KelolaSync = {
  configured: boolean;
  synced_at: string | null;
  attempts: number;
  last_error: string | null;
  voided: boolean;
};

type LocationOption = {
  id: string;
  label: string;
  district: string;
  subdistrict_name?: string;
  city: string;
  province: string;
  postal_code?: string;
};

type ShippingRate = {
  courier_service_id: number;
  courier_code: string;
  courier_service: string;
  shipping_cost: number;
  estimated_days?: string;
};

const shippingLabels = SHIPPING_STATUS_LABELS;

const shippingStatusBadges: Record<string, string> = {
  abandoned: "border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-400",
  pending: "border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300",
  processing: "border-sky-500/30 bg-sky-500/15 text-sky-700 dark:text-sky-300",
  shipped: "border-blue-500/30 bg-blue-500/15 text-blue-700 dark:text-blue-300",
  delivered: "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  returned: "border-rose-500/40 bg-rose-500/20 text-rose-800 dark:text-rose-300",
  cancelled: "border-border bg-muted text-muted-foreground",
};

const shippingStatusDots: Record<string, string> = {
  abandoned: "bg-rose-500",
  pending: "bg-amber-500",
  processing: "bg-sky-500",
  shipped: "bg-blue-500",
  delivered: "bg-emerald-500",
  returned: "bg-rose-600",
  cancelled: "bg-slate-400",
};

const paymentLabels: Record<string, string> = {
  unpaid: "Belum dibayar",
  pending: "Menunggu pembayaran",
  paid: "Lunas",
  settled: "Lunas",
  success: "Lunas",
  expired: "Kedaluwarsa",
  failed: "Gagal",
  refunded: "Dikembalikan",
};

const paymentMethodLabels: Record<string, string> = {
  cod: "COD",
  manual_transfer: "Transfer bank manual",
  bank_transfer: "Virtual Account",
  qris: "QRIS",
  invoice: "Pembayaran online",
};

const currency = formatIdr;

const formatDate = (value: string | null) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Jakarta",
  }).format(date)} WIB`;
};

function EditCustomerDialog({
  order,
  onUpdated,
}: {
  order: Order;
  onUpdated: (order: Order) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!order.provider_order_id && new URLSearchParams(window.location.search).get("edit") === "shipping") {
      setOpen(true);
    }
  }, [order.provider_order_id]);
  const [loading, setLoading] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const submitErrorRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [shippingRates, setShippingRates] = useState<ShippingRate[]>([]);
  const [useSubdistrict] = useState(false);
  const [selectedCourierServiceId, setSelectedCourierServiceId] = useState("");
  const [formData, setFormData] = useState({
    customer_name: order.customer_name || "",
    customer_phone: order.customer_phone || "",
    address: order.address || "",
    district: order.district || "",
    city: order.city || "",
    province: order.province || "",
    postal_code: order.postal_code || "",
    destination_area_id: order.destination_area_id || "",
  });

  useEffect(() => {
    setFormData({
      customer_name: order.customer_name || "",
      customer_phone: order.customer_phone || "",
      address: order.address || "",
      district: order.district || "",
      city: order.city || "",
      province: order.province || "",
      postal_code: order.postal_code || "",
      destination_area_id: order.destination_area_id || "",
    });
    setShowValidation(false);
  }, [order, open]);

  useEffect(() => {
    if (submitError) submitErrorRef.current?.focus();
  }, [submitError]);

  const customerEditable = !order.provider_order_id;
  const courierEditable =
    customerEditable &&
    order.payment_method === "cod" &&
    order.shipping_status === "pending";
  const locationEditable = courierEditable;
  const firstItem = order.items?.[0];

  // The combobox shows labels; saving needs the full row behind one.
  const locationRows = useRef(new Map<string, LocationOption>());
  const searchLocations = useCallback(
    async (query: string, signal: AbortSignal): Promise<DistrictOption[]> => {
      const response = await fetch(`/api/locations?search=${encodeURIComponent(query)}`, { headers: { Accept: "application/json" }, signal });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || "Gagal mencari kecamatan");
      const items = ((payload.items && payload.items.length ? payload.items : payload.alternatives) || payload.locations || []) as LocationOption[];
      const rows = useSubdistrict ? items : groupLocationResults(items).map((group) => group.items[0]);
      for (const row of rows) locationRows.current.set(String(row.id), row);
      return rows.map((row) => ({ id: String(row.id), label: row.label, detail: [row.district, row.city, row.province].filter(Boolean).join(", ") }));
    },
    [useSubdistrict],
  );

  useEffect(() => {
    if (
      !open ||
      !courierEditable ||
      !formData.destination_area_id ||
      !firstItem
    ) {
      setShippingRates([]);
      setSelectedCourierServiceId("");
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({
      destination_id: formData.destination_area_id,
      payment_method: order.payment_method || "cod",
      quantity: String(firstItem?.quantity || 1),
    });
    // The weight recorded on the order line, not the variant's current one:
    // the save re-quotes and dispatch ships at this weight (A-397). Sent in kg,
    // which the rate route reads as kg up to 100 kg a unit.
    // lazy: a unit over 100 kg would be read as grams; the save caps variants
    // at 50 kg (A-398). Upgrade path: an explicit unit on the rate route.
    const unitWeightKg = quoteUnitWeightKg(firstItem.weight_grams);
    if (unitWeightKg === null) params.set("variant_id", String(firstItem.variant_id || 1));
    else params.set("weight", String(unitWeightKg));
    // The same warehouse the save re-quotes from (PRD A42, REQ-241): the
    // order's own while it is active, else the one chosen by province.
    if (order.warehouse_id) params.set("warehouse_id", String(order.warehouse_id));
    if (formData.province) params.set("province", formData.province);
    setRatesLoading(true);
    void fetch(`/api/shipping-rates?${params}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) {
          throw new Error(payload.error || "Tarif pengiriman gagal dimuat.");
        }
        const rates = ((payload.items || payload.rates || []) as ShippingRate[]);
        setShippingRates(rates);
        const current = rates.find(
          (rate) =>
            rate.courier_code === order.courier_code &&
            rate.courier_service === order.courier_service
        );
        setSelectedCourierServiceId(
          current ? String(current.courier_service_id) : ""
        );
      })
      .catch((reason) => {
        if (!(reason instanceof Error && reason.name === "AbortError")) {
          setShippingRates([]);
          setSelectedCourierServiceId("");
          toast.error(
            reason instanceof Error
              ? reason.message
              : "Tarif pengiriman gagal dimuat."
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setRatesLoading(false);
      });
    return () => controller.abort();
  }, [
    firstItem,
    formData.destination_area_id,
    formData.province,
    open,
    order.warehouse_id,
    order.courier_code,
    order.courier_service,
    courierEditable,
  ]);

  const selectedRate = shippingRates.find(
    (rate) => String(rate.courier_service_id) === selectedCourierServiceId
  );
  const editableFields = [
    "customer_name",
    "customer_phone",
    "address",
    "district",
    "city",
    "province",
    "postal_code",
    "destination_area_id",
  ] as const;
  const customerDirty = editableFields.some(
    (field) => formData[field].trim() !== String(order[field] || "").trim(),
  );
  const isFieldDirty = (field: (typeof editableFields)[number]) =>
    formData[field].trim() !== String(order[field] || "").trim();
  const fieldErrors = {
    customer_name:
      isFieldDirty("customer_name") && formData.customer_name.trim().length < 2
        ? "Nama minimal 2 karakter."
        : "",
    customer_phone:
      isFieldDirty("customer_phone") &&
      !/^(08|628)\d{8,11}$/.test(formData.customer_phone.replace(/[^\d]/g, ""))
        ? "Nomor HP harus berisi 10–13 digit, misalnya 081234567890."
        : "",
    address:
      isFieldDirty("address") && formData.address.trim().length < 10
        ? "Alamat lengkap minimal 10 karakter."
        : "",
    district:
      isFieldDirty("district") && formData.district.trim().length < 2
        ? "Pilih kecamatan dari hasil pencarian."
        : "",
    city:
      isFieldDirty("city") && formData.city.trim().length < 2
        ? "Kota/kabupaten belum valid."
        : "",
    province:
      isFieldDirty("province") && formData.province.trim().length < 2
        ? "Provinsi belum valid."
        : "",
    postal_code:
      isFieldDirty("postal_code") &&
      Boolean(formData.postal_code) &&
      !/^\d{5}$/.test(formData.postal_code)
        ? "Kode pos harus 5 digit."
        : "",
    destination_area_id: "",
  } satisfies Record<(typeof editableFields)[number], string>;
  const selectedRateChanged = Boolean(
    courierEditable &&
    selectedRate &&
    (selectedRate.courier_code !== order.courier_code ||
      selectedRate.courier_service !== order.courier_service ||
      formData.destination_area_id !== String(order.destination_area_id || "")),
  );
  const locationChanged =
    formData.destination_area_id.trim() !==
    String(order.destination_area_id || "").trim();
  const rateRequired = courierEditable && locationChanged && !selectedRate;
  const formValid =
    !Object.values(fieldErrors).some(Boolean) &&
    !rateRequired;

  const handleSubmit = async (
    event: SyntheticEvent<HTMLFormElement, SubmitEvent>
  ) => {
    event.preventDefault();
    setShowValidation(true);
    if (!customerEditable || (!customerDirty && !selectedRateChanged)) return;
    if (!formValid) {
      window.requestAnimationFrame(() => {
        formRef.current
          ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-validation-error="true"]')
          ?.focus();
      });
      return;
    }
    setLoading(true);
    setSubmitError("");
    try {
      const customerPayload = Object.fromEntries(
        editableFields
          .filter((field) => formData[field].trim() !== String(order[field] || "").trim())
          .map((field) => [field, formData[field].trim()]),
      );
      const shippingPayload =
        selectedRateChanged && selectedRate
          ? {
              destination_area_id: formData.destination_area_id,
              courier_code: selectedRate.courier_code,
              courier_service_id: selectedRate.courier_service_id,
            }
          : {};
      const response = await fetch(
        `/api/admin/orders/${encodeURIComponent(String(order.id))}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...customerPayload, ...shippingPayload }),
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal menyimpan data.");
      }
      onUpdated({ ...order, ...payload.data });
      setOpen(false);
      toast.success("Data pembeli dan pengiriman berhasil diperbarui.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Terjadi kesalahan.";
      setSubmitError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
    {!customerEditable && (
      <span className="hidden items-center gap-1 text-xs text-slate-500 lg:inline-flex">
        <LockIcon className="size-3.5" aria-hidden="true" /> Terkunci, shipment sudah dibuat
      </span>
    )}
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!loading) {
        setSubmitError("");
        setOpen(nextOpen);
      }
    }}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={!customerEditable}
          title={!customerEditable ? "Data terkunci karena shipment Mengantar sudah dibuat." : undefined}
        >
          <Edit3 aria-hidden="true" />
          Edit pembeli & alamat
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] overflow-y-auto p-0 sm:max-w-4xl rounded-xl">
        <DialogHeader className="border-b border-slate-100 px-6 py-4 text-left">
          <DialogTitle className="text-base font-semibold text-slate-900">
            Edit Pembeli & Pengiriman
          </DialogTitle>
          <DialogDescription className="text-xs">
            Data pembeli dapat diperbarui sebelum shipment dibuat. Kurir hanya dapat diganti untuk order COD yang masih menunggu.
          </DialogDescription>
        </DialogHeader>
        <form ref={formRef} onSubmit={handleSubmit} noValidate className="grid grid-cols-1 gap-6 px-6 py-5 md:grid-cols-[minmax(0,1fr)_17rem]">
          {/* Two columns: what the operator edits on the left, what it costs
              and the save action on the right, where they stay in view. */}
          <div className="min-w-0 space-y-4">
          {submitError && (
            <div ref={submitErrorRef} className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800" role="alert" tabIndex={-1}>
              {submitError}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs font-semibold text-slate-700">
              <span>Nama Lengkap</span>
              <Input
                id="edit-customer-name"
                name="customer_name"
                value={formData.customer_name}
                onChange={(e) => setFormData({ ...formData, customer_name: e.target.value })}
                autoComplete="name"
                maxLength={100}
                aria-invalid={showValidation && Boolean(fieldErrors.customer_name)}
                aria-describedby={fieldErrors.customer_name ? "edit-customer-name-error" : undefined}
                className="font-semibold"
              />
              {showValidation && fieldErrors.customer_name && (
                <span id="edit-customer-name-error" className="block text-xs font-semibold text-rose-700">
                  {fieldErrors.customer_name}
                </span>
              )}
            </label>
            <label className="block space-y-1 text-xs font-semibold text-slate-700">
              <span>Nomor WhatsApp / HP</span>
              <Input
                id="edit-customer-phone"
                name="customer_phone"
                value={formData.customer_phone}
                onChange={(e) => setFormData({ ...formData, customer_phone: e.target.value })}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                maxLength={40}
                aria-invalid={showValidation && Boolean(fieldErrors.customer_phone)}
                aria-describedby={fieldErrors.customer_phone ? "edit-customer-phone-error" : undefined}
                className="font-semibold font-mono"
              />
              {showValidation && fieldErrors.customer_phone && (
                <span id="edit-customer-phone-error" className="block text-xs font-semibold text-rose-700">
                  {fieldErrors.customer_phone}
                </span>
              )}
            </label>
          </div>

          <label className="block space-y-1 text-xs font-semibold text-slate-700">
            <span>Alamat Jalan / Rumah</span>
            <Textarea
              id="edit-customer-address"
              name="address"
              value={formData.address}
              onChange={(e) => setFormData({ ...formData, address: e.target.value })}
              autoComplete="street-address"
              maxLength={500}
              aria-invalid={showValidation && Boolean(fieldErrors.address)}
              aria-describedby={fieldErrors.address ? "edit-customer-address-error" : undefined}
              rows={2}
              className="resize-y"
              placeholder="Contoh: Jl. Merdeka No. 12 RT 01/02"
            />
            {showValidation && fieldErrors.address && (
              <span id="edit-customer-address-error" className="block text-xs font-semibold text-rose-700">
                {fieldErrors.address}
              </span>
            )}
          </label>

          <div className="space-y-2 border-t border-slate-100 pt-3">
            <div className="space-y-1.5">
              <label htmlFor="edit-customer-location-search" className="text-sm font-medium text-slate-700">Kecamatan tujuan</label>
              <DistrictCombobox
                id="edit-customer-location-search"
                minChars={2}
                disabled={!locationEditable}
                placeholder="Ketik minimal 2 huruf, misalnya Kebayoran Baru"
                value={formData.destination_area_id ? { id: formData.destination_area_id, label: [formData.district, formData.city].filter(Boolean).join(", ") } : null}
                onChange={(option) => {
                  const loc = option ? locationRows.current.get(option.id) : undefined;
                  if (!loc) return;
                  setFormData({
                    ...formData,
                    district: loc.district || "",
                    city: loc.city || "",
                    province: loc.province || "",
                    postal_code: loc.postal_code || formData.postal_code || "",
                    destination_area_id: String(loc.id || (loc as any).location_id || "").trim(),
                  });
                }}
                search={searchLocations}
              />
            </div>

            <p className="text-xs text-slate-500">
              {formData.district
                ? [formData.district, formData.city, formData.province, formData.postal_code].filter(Boolean).join(", ")
                : "Belum ada kecamatan tujuan."}
            </p>
          </div>

          {/* Opsi Kurir & Biaya Pengiriman (Ongkir) */}
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <Truck className="size-4 text-emerald-600" />
                <span>Pilih Kurir & Biaya Pengiriman (Ongkir)</span>
              </span>
              {ratesLoading && (
                <span className="text-xs text-emerald-600 font-semibold flex items-center gap-1 animate-pulse">
                  <Loader2 className="size-3 animate-spin" /> Memuat tarif...
                </span>
              )}
            </div>

            {ratesLoading ? (
              <div className="space-y-2">
                <div className="h-12 w-full rounded-xl bg-slate-100 animate-pulse border border-slate-200" />
                <div className="h-12 w-full rounded-xl bg-slate-100 animate-pulse border border-slate-200" />
              </div>
            ) : shippingRates.length > 0 ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Pilihan kurir dan ongkir">
                {shippingRates.map((rate) => {
                  const isSelected = String(rate.courier_service_id) === selectedCourierServiceId;
                  return (
                    <button
                      key={rate.courier_service_id}
                      type="button"
                      onClick={() => setSelectedCourierServiceId(String(rate.courier_service_id))}
                      role="radio"
                      aria-checked={isSelected}
                      className={cn(
                        "flex w-full items-center justify-between rounded-lg border p-2.5 text-left transition-colors",
                        isSelected
                          ? "border-emerald-600 bg-emerald-50/60 ring-1 ring-emerald-600/30 shadow-xs"
                          : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={cn(
                            "size-4 rounded-full border flex items-center justify-center transition-colors shrink-0",
                            isSelected ? "border-emerald-600 bg-emerald-600" : "border-slate-300 bg-white"
                          )}
                        >
                          {isSelected && <Check className="size-2.5 text-white stroke-[3]" />}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-slate-900">
                              {courierServiceLabel(rate.courier_code, rate.courier_service)}
                            </span>
                          </div>
                          {etaLabel(rate.estimated_days ?? "") && (
                            <span className="mt-0.5 block text-xs text-slate-500">{etaLabel(rate.estimated_days ?? "")}</span>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="font-semibold text-xs text-emerald-700">
                          {currency(rate.shipping_cost)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : !courierEditable ? (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                <span className="font-semibold block text-slate-800">Biaya Ongkir Terkunci</span>
                <span>
                  Layanan pengiriman & ongkir saat ini:{" "}
                  <strong className="text-slate-900">
                    {order.courier_code ? courierServiceLabel(order.courier_code, order.courier_service) : "Belum ditentukan"}
                  </strong>{" "}
                  ({currency(order.shipping_cost || 0)})
                </span>
              </div>
            ) : formData.destination_area_id ? (
              <p className="text-xs text-amber-700 font-semibold bg-amber-50 p-3 rounded-xl border border-amber-200">
                Tidak ada pilihan kurir otomatis yang tersedia untuk lokasi ini ({formData.district || formData.destination_area_id}). Silakan ketik dan pilih ulang kecamatan dari menu pencarian di atas.
              </p>
            ) : (
              <p className="text-xs text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-200 font-medium">
                Cari & pilih kecamatan pada kolom pencarian di atas untuk menampilkan opsi kurir & biaya pengiriman.
              </p>
            )}
            {showValidation && rateRequired && (
              <p
                tabIndex={-1}
                data-validation-error="true"
                className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-800"
                role="alert"
              >
                Pilih layanan kurir untuk lokasi COD yang baru sebelum menyimpan.
              </p>
            )}
          </div>

          </div>
          <aside className="space-y-3 md:sticky md:top-0 md:self-start">
          {/* Ringkasan Real-Time Total Order (Preview) */}
          {(() => {
            const itemTotal =
              (order.items || []).reduce(
                (acc, item) => acc + Number(item.unit_price || 0) * Number(item.quantity || 1),
                0
              ) || Math.max(0, Number(order.total_amount || 0) - Number(order.shipping_cost || 0));
            const newShippingCost = selectedRate
              ? Number(selectedRate.shipping_cost || 0)
              : Number(order.shipping_cost || 0);
            const discount = Number(order.discount_amount || 0);
            const orderAmount = Math.max(0, itemTotal - discount + newShippingCost);
            const codFee = order.payment_method === "cod"
              ? calculateCodFeeBreakdown(orderAmount)
              : null;
            const newTotalAmount = order.payment_method === "cod"
              ? calculateCodCustomerTotal(orderAmount, order.cod_fee_bearer)
              : orderAmount;
            return (
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-1.5 text-xs">
                <span className="block text-sm font-semibold text-slate-900">Total setelah disimpan</span>
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal Produk</span>
                  <span className="font-semibold text-slate-900">{currency(itemTotal)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Ongkir</span>
                  <span className="font-semibold text-emerald-700">{currency(newShippingCost)}</span>
                </div>
                {discount > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Diskon</span>
                    <span className="font-semibold text-slate-900">−{currency(discount)}</span>
                  </div>
                )}
                {codFee && order.cod_fee_bearer === "buyer" && (
                  <div className="flex justify-between text-slate-600">
                    <span>Fee COD + PPN</span>
                    <span className="font-semibold text-slate-900">{currency(codFee.totalFee)}</span>
                  </div>
                )}
                <div className="flex justify-between font-semibold text-sm text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Total tagihan</span>
                  <span className="text-emerald-700">{currency(newTotalAmount)}</span>
                </div>
              </div>
            );
          })()}
          <DialogFooter className="flex-col gap-2 sm:flex-col">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={loading}
              className="w-full"
            >
              Batal
            </Button>
            <Button
              type="submit"
              disabled={loading || (!customerDirty && !selectedRateChanged)}
              className="w-full"
            >
              {loading ? "Menyimpan..." : "Simpan Perubahan"}
            </Button>
          </DialogFooter>
          </aside>
        </form>
      </DialogContent>
    </Dialog>
    </div>
  );
}

export function OrderDetail({
  invoice,
  mayReleaseDispatch = false,
}: {
  invoice: string;
  // Owner and admin only; the API refuses anyone else (403).
  mayReleaseDispatch?: boolean;
}) {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const pushAccepted = useRef(false);
  const [notice, setNotice] = useState("");
  const [copiedTarget, setCopiedTarget] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [orderReasons, setOrderReasons] = useState<OrderReasonRecord[]>([]);
  const [csNoteDraft, setCsNoteDraft] = useState("");
  const [closingDialogMode, setClosingDialogMode] = useState<"closed" | "lost" | "cancel" | null>(null);
  const [selectedReasonId, setSelectedReasonId] = useState<string>("none");
  const [dialogNote, setDialogNote] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");

    void fetch(`/api/admin/orders/${encodeURIComponent(invoice)}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) throw new Error(payload.error || "Detail order tidak ditemukan.");
        return payload.data as Order;
      })
      .then((data) => {
        setOrder(data);
        setCsNoteDraft(data.cs_note ?? "");
      })
      .catch((reason) => {
        if (!(reason instanceof Error && reason.name === "AbortError")) {
          setError(reason instanceof Error ? reason.message : "Detail order gagal dimuat.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [invoice, reloadKey]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/order-reasons", {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success && Array.isArray(json.data)) {
          setOrderReasons(json.data as OrderReasonRecord[]);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const allCrmMessages = useMemo<Record<string, string>>(() => {
    if (!order) return {};
    const crm = order.crm;
    const safePhone = String(order.customer_phone || "").trim();
    const items = Array.isArray(order.items) ? order.items : [];
    const messages: Record<string, string> = {};
    for (const step of CRM_STEPS) {
      messages[step.key] = renderCrmMessage(crm?.templates?.[step.key] || defaultCrmTemplates[step.key] || "", {
        customerName: order.customer_name || "Pelanggan",
        customerPhone: safePhone,
        address: order.address || undefined,
        district: order.district || "",
        city: order.city || undefined,
        province: order.province || "",
        postalCode: order.postal_code || undefined,
        orderNumber: order.order_number,
        productName:
          items
            .map((item) => item.product_title || item.variant_title)
            .filter(Boolean)
            .join(", ") || "Produk",
        items: items.map((item) => ({
          productName: item.product_title || item.variant_title,
          variantName: item.variant_title,
          quantity: item.quantity || 1,
          unitPrice: item.unit_price || 0,
          comparePrice: item.variant_compare_price ?? null,
        })),
        productPrice: items.reduce(
          (total, item) =>
            total + (item.quantity || 1) * (item.unit_price || 0),
          0,
        ),
        shippingCost: order.shipping_cost || 0,
        totalAmount: order.total_amount || 0,
        courierCode: order.courier_code || "",
        cnoteNo: order.cnote_no || undefined,
        sellerName: crm?.seller_name || "",
        bankAccounts: crm?.bank_accounts || "",
        epaymentLink: crm?.epayment_link || "",
        orderDetailsLink: crm?.order_details_link || "",
      });
    }
    return messages;
  }, [order]);

  const allCrmUrls = useMemo<Record<string, string>>(() => {
    if (!order) return {};
    const safePhone = String(order.customer_phone || "").trim();
    return Object.fromEntries(
      CRM_STEPS.map((step) => [
        step.key,
        buildWaUrl(safePhone, allCrmMessages[step.key] || ""),
      ]),
    );
  }, [allCrmMessages, order]);

  const copyToClipboard = async (
    text: string,
    target: string,
    label: string,
  ) => {
    if (!text.trim()) {
      toast.error(`${label} belum tersedia.`);
      return;
    }
    try {
      if (!navigator.clipboard) {
        throw new Error("Clipboard API tidak tersedia");
      }
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      toast.success(`${label} berhasil disalin.`);
      window.setTimeout(
        () =>
          setCopiedTarget((current) => (current === target ? "" : current)),
        2000,
      );
    } catch {
      toast.error(`${label} gagal disalin. Periksa izin clipboard browser.`);
    }
  };

  const updateStatus = async (
    shippingStatus: string,
    extra?: { cs_reason_id?: number | null; cs_note?: string | null },
  ) => {
    if (!order) return;
    const previous = order.shipping_status;
    setOrder({ ...order, shipping_status: shippingStatus });
    setSaving(true);
    setNotice("Menyimpan status pengiriman…");
    try {
      const response = await fetch(
        `/api/admin/orders/${encodeURIComponent(String(order.id))}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            shipping_status: shippingStatus,
            ...(extra?.cs_reason_id !== undefined ? { cs_reason_id: extra.cs_reason_id } : {}),
            ...(extra?.cs_note !== undefined ? { cs_note: extra.cs_note } : {}),
          }),
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Status pengiriman gagal diperbarui.");
      }
      setNotice(payload.message || "Status pengiriman berhasil diperbarui.");
      toast.success("Status pengiriman berhasil diperbarui.");
      if (shippingStatus === "cancelled") {
        setReloadKey((value) => value + 1);
      }
    } catch (reason) {
      setOrder((current) => (current ? { ...current, shipping_status: previous } : current));
      const msg = reason instanceof Error ? reason.message : "Status pengiriman gagal diperbarui.";
      setNotice(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  // A manual transfer lands in the seller's own account, so the operator is the
  // only one who can confirm it. Marking it paid also sends the order's Meta
  // Purchase from the server: the buyer left /thanks long before.
  const confirmManualTransfer = async () => {
    if (!order) return;
    if (
      !(await confirm({
        title: `Transfer ${order.order_number} sudah masuk?`,
        description: `Pastikan ${currency(order.total_amount || 0)} sudah diterima di rekening toko. Order ditandai lunas dan Purchase dikirim ke Meta.`,
        confirmLabel: "Ya, transfer diterima",
        tone: "default",
      }))
    ) {
      return;
    }
    setSaving(true);
    setNotice("Menyimpan konfirmasi transfer…");
    try {
      const response = await fetch(
        `/api/admin/orders/${encodeURIComponent(String(order.id))}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ payment_status: "paid" }),
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Konfirmasi transfer gagal disimpan.");
      }
      // A paid order has nothing left to pay: the FU chips must stop sending
      // the payment link, as the server stops issuing one (buyerPaymentPath).
      setOrder((current) =>
        current
          ? { ...current, ...payload.data, crm: current.crm && { ...current.crm, epayment_link: null } }
          : current,
      );
      setNotice(payload.message || "Transfer dikonfirmasi.");
      toast.success(payload.message || "Transfer dikonfirmasi.");
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Konfirmasi transfer gagal disimpan.";
      setNotice(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  // The push opens the dialog first: drop-off or a scheduled pickup (PRD A46).
  const pushToMengantar = () => {
    if (order) setPushOpen(true);
  };
  const submitPush = async (pickup: MengantarPickupChoice) => {
    if (!order) throw new Error("Order belum dimuat.");
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dispatch-order", pickup }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Order gagal dikirim ke Mengantar.");
      }
      setOrder((current) => (current ? { ...current, ...payload.data } : current));
      pushAccepted.current = true;
      const message = payload.message || "Shipment diterima Mengantar.";
      setNotice(message);
      return {
        message,
        results: [{ orderId: order.id, status: payload.data?.dispatch_status || "dispatched", cnoteNo: payload.data?.cnote_no || undefined }],
      };
    } finally {
      setSaving(false);
    }
  };
  const closePush = (open: boolean) => {
    if (open) return;
    setPushOpen(false);
    if (pushAccepted.current && order) window.location.assign(`/admin/shipping?order=${encodeURIComponent(order.order_number)}`);
  };

  const linkAcceptedDispatch = async () => {
    if (!order) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "link-accepted-dispatch" }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || "Gagal menautkan paket Mengantar.");
      toast.success(payload.message || "Paket Mengantar ditautkan.");
      setReloadKey((value) => value + 1);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Gagal menautkan paket Mengantar.");
    } finally {
      setSaving(false);
    }
  };
  const releaseUnknownDispatch = async () => {
    if (!order) return;
    if (!(await confirm({
      title: "Izinkan push ulang?",
      description: `Pastikan ${order.order_number} tidak ada di dashboard Mengantar. Kalau ternyata sudah ada, push ulang membuat paket kedua.`,
      confirmLabel: "Sudah dicek, izinkan",
    }))) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "release-dispatch-unknown" }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || "Gagal mengizinkan push ulang.");
      toast.success(payload.message || "Order boleh di-push ulang.");
      setReloadKey((value) => value + 1);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Gagal mengizinkan push ulang.");
    } finally {
      setSaving(false);
    }
  };

  const updateCsClosing = async (
    nextStatus: CsClosingStatus,
    extra?: { cs_reason_id?: number | null; cs_note?: string | null },
  ) => {
    if (!order) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set-cs-closing",
          cs_closing_status: nextStatus,
          ...(extra?.cs_reason_id !== undefined ? { cs_reason_id: extra.cs_reason_id } : {}),
          ...(extra?.cs_note !== undefined ? { cs_note: extra.cs_note } : {}),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal memperbarui status Closing.");
      }
      toast.success(payload.message || "Status Closing diperbarui.");
      setReloadKey((value) => value + 1);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Gagal memperbarui status Closing.");
    } finally {
      setSaving(false);
    }
  };

  const saveCsNoteOnly = async () => {
    if (!order) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-cs-note", cs_note: csNoteDraft }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal menyimpan catatan CS.");
      }
      toast.success(payload.message || "Catatan CS tersimpan.");
      setReloadKey((value) => value + 1);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Gagal menyimpan catatan CS.");
    } finally {
      setSaving(false);
    }
  };

  const openReasonDialog = (mode: "closed" | "lost" | "cancel") => {
    setClosingDialogMode(mode);
    setSelectedReasonId("none");
    setDialogNote(order?.cs_note ?? "");
  };

  const submitReasonDialog = async () => {
    if (!closingDialogMode) return;
    const reasonId = selectedReasonId !== "none" ? Number(selectedReasonId) : null;
    const note = dialogNote.trim() || null;
    const mode = closingDialogMode;
    setClosingDialogMode(null);
    if (mode === "cancel") {
      await updateStatus("cancelled", { cs_reason_id: reasonId, cs_note: note });
    } else {
      await updateCsClosing(mode, { cs_reason_id: reasonId, cs_note: note });
    }
  };

  const reassignCs = async (value: string) => {
    if (!order) return;
    setSaving(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reassign-cs",
          whatsapp_number_id: value === "unassigned" ? null : Number(value),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal mengalihkan CS.");
      }
      toast.success(payload.message || "CS berhasil dialihkan.");
      setReloadKey((current) => current + 1);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Gagal mengalihkan CS.");
    } finally {
      setSaving(false);
    }
  };

  const deleteOrder = async () => {
    if (!order) return;
    if (!(await confirm({ title: `Hapus pesanan ${order.order_number}?`, description: "Pesanan terhapus permanen dan tidak dapat dikembalikan.", confirmLabel: "Hapus pesanan" }))) {
      return;
    }
    setSaving(true);
    setNotice("Menghapus order…");
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "DELETE",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal menghapus order.");
      }
      toast.success(`Order ${order.order_number} berhasil dihapus.`);
      window.location.assign("/admin/orders");
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Gagal menghapus order.";
      setNotice(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };
  const refreshRtsScoring = async () => {
    if (!order) return;
    setSaving(true);
    setNotice("Memeriksa risiko RTS dari Mengantar…");
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh-scoring" }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: Partial<typeof order>;
      };
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Gagal memperbarui risiko RTS dari Mengantar.");
      }
      toast.success(payload.message || "Risiko RTS berhasil diperbarui dari Mengantar.");
      setNotice(payload.message || "");
      if (payload.data) {
        setOrder((prev) => (prev ? { ...prev, ...payload.data } : prev));
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Gagal memperbarui risiko RTS.";
      setNotice(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const [kelolaPending, setKelolaPending] = useState(false);
  const pushToKelola = async () => {
    if (!order) return;
    setKelolaPending(true);
    try {
      const response = await fetch(`/api/admin/orders/${encodeURIComponent(String(order.id))}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "push-kelola" }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: { kelola?: KelolaSync };
      };
      if (payload.data?.kelola) {
        const kelola = payload.data.kelola;
        setOrder((prev) => (prev ? { ...prev, kelola } : prev));
      }
      if (!response.ok || !payload.success) throw new Error(payload.error || "Gagal mengirim order ke Kelola.");
      toast.success(payload.message || "Order terkirim ke Kelola.");
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : "Gagal mengirim order ke Kelola.");
    } finally {
      setKelolaPending(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-24 animate-pulse rounded-lg bg-muted" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <div className="h-48 animate-pulse rounded-lg bg-muted" />
            <div className="h-64 animate-pulse rounded-lg bg-muted" />
          </div>
          <div className="space-y-6">
            <div className="h-40 animate-pulse rounded-lg bg-muted" />
            <div className="h-64 animate-pulse rounded-lg bg-muted" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !order) {
    return (
      <section className="mx-auto my-12 max-w-xl rounded-lg border border-destructive/30 bg-card p-8 text-center" role="alert">
        <ShieldAlert className="mx-auto mb-3 size-10 text-destructive" />
        <h2 className="text-xl font-semibold text-foreground">Detail Order Tidak Ditemukan</h2>
        <p className="mt-2 text-xs text-muted-foreground">{error || "Sistem tidak dapat menemukan record invoice ini."}</p>
        <a href="/admin/orders" className={buttonVariants({ className: "mt-6" })}>
          <ArrowLeft className="size-4" />
          Kembali ke Daftar Order
        </a>
      </section>
    );
  }

  const safePhone = String(order.customer_phone || "").trim();
  const waNumber = safePhone.replace(/\D/g, "").replace(/^0/, "62");
  const riskValue = String(order.receiver_risk_label || "").toUpperCase();
  const risk = riskValue.includes("HIGH")
    ? { label: "Risiko tinggi", style: "border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-400", dot: "bg-rose-500" }
    : riskValue.includes("MEDIUM")
    ? { label: "Risiko sedang", style: "border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300", dot: "bg-amber-500" }
    : riskValue.includes("LOW")
    ? { label: "Risiko rendah", style: "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400", dot: "bg-emerald-500" }
    : { label: "Belum dinilai", style: "border-border bg-muted text-muted-foreground", dot: "bg-muted-foreground" };

  const paymentStatus = String(order.payment_status || "unpaid").toLowerCase();
  const paymentPaid = ["paid", "settled", "success"].includes(paymentStatus);
  const paymentFailed = ["failed", "expired"].includes(paymentStatus);
  const paymentRefunded = paymentStatus === "refunded";

  const paymentDotColor = paymentPaid
    ? "bg-emerald-500"
    : paymentFailed
      ? "bg-rose-500"
      : paymentRefunded
        ? "bg-purple-500"
        : "bg-amber-500";

  const paymentStatusStyle = paymentPaid
    ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
    : paymentFailed
      ? "border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-400"
      : paymentRefunded
        ? "border-purple-500/30 bg-purple-500/15 text-purple-700 dark:text-purple-300"
        : "border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300";

  const paymentReady =
    order.payment_method === "cod" ||
    ["paid", "settled", "success"].includes(order.payment_status);

  const shippingDataComplete = Boolean(
    order.address &&
      order.address.trim().length >= 10 &&
      order.district &&
      order.city &&
      order.province &&
      order.destination_area_id &&
      order.courier_code &&
      order.courier_service &&
      order.warehouse_id
  );

  const canConfirm =
    order.shipping_status === "pending" &&
    paymentReady &&
    shippingDataComplete &&
    !order.provider_order_id;

  const statusOptions =
    order.shipping_status === "pending"
      ? ["pending", "cancelled"]
      : order.shipping_status === "cancelled"
      ? ["cancelled"]
      : ["processing", "shipped", "delivered", "returned", "cancelled"];

  const items = Array.isArray(order.items) ? order.items : [];
  const weight = summarizeOrderWeight(items);
  const formattedAddress = [
    order.address,
    order.district,
    order.city,
    order.province,
    order.postal_code,
  ]
    .filter(Boolean)
    .join(", ");
  const deliveryTotals = order.receiver_performance?.totals;

  return (
    <div className="space-y-6 pb-16">
      {confirmDialog}
      <MengantarPushDialog
        open={pushOpen}
        onOpenChange={closePush}
        orderLabels={[{ id: order.id, label: order.order_number }]}
        submit={submitPush}
      />
      {/* Top Navigation & Action Header */}
      <section className="rounded-lg border border-border bg-card p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
          <a
            href="/admin/orders"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>Kembali ke daftar order</span>
          </a>

          <div className="flex items-center gap-2">
            <EditCustomerDialog order={order} onUpdated={setOrder} />

            <Button
              type="button"
              variant="destructive"
              onClick={() => void deleteOrder()}
              disabled={saving}
            >
              <Trash2 aria-hidden="true" />
              Hapus
            </Button>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={`gap-1.5 text-xs font-medium ${paymentStatusStyle}`}>
                <span className={`size-1.5 shrink-0 rounded-full ${paymentDotColor}`} aria-hidden="true" />
                {paymentLabels[paymentStatus] || order.payment_status}
              </Badge>
              <Badge variant="outline" className={`gap-1.5 text-xs font-medium ${shippingStatusBadges[order.shipping_status] || "bg-muted text-muted-foreground"}`}>
                <span className={`size-1.5 shrink-0 rounded-full ${shippingStatusDots[order.shipping_status] || "bg-muted-foreground"}`} aria-hidden="true" />
                {shippingLabels[order.shipping_status] || order.shipping_status}
              </Badge>
              <Badge variant="outline" className={`gap-1.5 text-xs font-medium ${risk.style}`}>
                <span className={`size-1.5 shrink-0 rounded-full ${risk.dot}`} aria-hidden="true" />
                {risk.label}
              </Badge>
              <TrafficSourceBadge adClickIds={order.ad_click_ids} />
              {order.source_page_path && (
                <Badge variant="outline" className="max-w-full gap-1.5 truncate border-violet-500/30 bg-violet-500/15 text-xs font-medium text-violet-700 dark:text-violet-300" title={order.source_page_path}>
                  <span className="size-1.5 shrink-0 rounded-full bg-current opacity-80" aria-hidden="true" />
                  {order.source_page_path}
                </Badge>
              )}
            </div>

            <div className="mt-2 flex items-center gap-3">
              <h2 className="font-mono text-xl font-semibold tracking-tight text-foreground md:text-2xl">
                {order.order_number}
              </h2>
              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(
                    order.order_number,
                    "invoice",
                    "Nomor order",
                  )
                }
                className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                title="Salin nomor order"
              >
                {copiedTarget === "invoice" ? (
                  <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="size-3.5" />
                )}
                <span>{copiedTarget === "invoice" ? "Tersalin" : "Salin"}</span>
              </button>
            </div>

            <p className="mt-1 text-xs text-muted-foreground">
              Dibuat pada {formatDate(order.created_at)} · ID Internal <span className="font-mono font-semibold text-foreground">{order.id}</span>
            </p>
          </div>

          <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">Status</span>
              <div className="w-52">
                <FilterSelect
                  id="order-shipping-status"
                  ariaLabel="Status pengiriman"
                  icon={Truck}
                  value={order.shipping_status}
                  onValueChange={(value) => {
                    if (value === "cancelled" && order.shipping_status !== "cancelled") {
                      openReasonDialog("cancel");
                      return;
                    }
                    void updateStatus(value);
                  }}
                  disabled={saving}
                  options={statusOptions.map((value) => ({ value, label: shippingLabels[value] || value }))}
                />
              </div>
            </div>

            {safePhone && (
              <a
                href={`https://wa.me/${waNumber}`}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "waDone" })}
              >
                <Phone className="size-3.5" />
                <span>Chat WhatsApp</span>
              </a>
            )}
          </div>
        </div>

        {notice && (
          <div className="mt-3 flex items-center justify-between rounded-md bg-muted px-3.5 py-2 text-xs font-medium text-foreground">
            <span>{notice}</span>
            {saving && <RefreshCw className="size-3.5 animate-spin text-muted-foreground" />}
          </div>
        )}
      </section>

      {/* Main Grid: Left Column (Details) + Right Column (Summary & Actions) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left Column: Customer, Address & Products */}
        <div className="space-y-6 lg:col-span-2">
          {/* Customer & Address Card */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b border-border bg-muted/40 p-4 sm:px-6">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <MapPin className="size-4 text-muted-foreground" />
                <span>Pembeli &amp; alamat</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-5 p-5 sm:p-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <span className="block text-xs text-muted-foreground">Nama Lengkap</span>
                  <p className="mt-1 text-base font-semibold text-foreground">{order.customer_name || "—"}</p>
                </div>
                <div>
                  <span className="block text-xs text-muted-foreground">Nomor HP / WhatsApp</span>
                  <p className="mt-1 font-mono text-sm font-semibold text-foreground">{safePhone || "—"}</p>
                </div>
              </div>

              <div className="border-t border-border pt-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="block text-xs text-muted-foreground">
                    Alamat Jalan
                  </span>
                  <button
                    type="button"
                    disabled={!formattedAddress}
                    onClick={() =>
                      void copyToClipboard(
                        formattedAddress,
                        "address",
                        "Alamat pelanggan",
                      )
                    }
                    className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    title="Salin alamat lengkap pelanggan"
                  >
                    {copiedTarget === "address" ? (
                      <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {copiedTarget === "address" ? "Tersalin" : "Salin alamat"}
                  </button>
                </div>
                <p className="mt-1 text-sm font-semibold leading-relaxed text-foreground">
                  {order.address || "Alamat jalan belum diisi"}
                </p>
                <p className="mt-1 text-xs font-medium text-muted-foreground">
                  {[order.district, order.city, order.province].filter(Boolean).join(", ")} {order.postal_code || ""}
                </p>
                {order.destination_area_id && (
                  <p className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 font-mono text-xs text-muted-foreground">
                    <span>ID Area Mengantar:</span>
                    <strong className="font-semibold text-foreground">{order.destination_area_id}</strong>
                  </p>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Ordered Products Card */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border bg-muted/40 p-4 sm:px-6">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Package className="size-4 text-muted-foreground" />
                <span>Produk</span>
              </CardTitle>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">
                {items.length} item
              </span>
            </CardHeader>
            <CardContent className="divide-y divide-border p-0">
              {items.length === 0 ? (
                <div className="p-6 text-center text-xs font-medium text-muted-foreground">
                  Rincian item produk belum tersedia.
                </div>
              ) : (
                items.map((item, index) => {
                  const itemWeight = weight.items[index];
                  return (
                  <div key={item.id} className="flex items-center justify-between gap-4 p-4 transition-colors hover:bg-muted/30 sm:p-5">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-foreground">
                        {item.product_title || "Produk"}
                      </h3>
                      <p className="mt-0.5 text-xs font-medium text-muted-foreground">
                        {item.variant_title || "Standard"}
                        {item.variant_sku ? ` · SKU: ${item.variant_sku}` : ""}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Berat:{" "}
                        {itemWeight?.unit != null && itemWeight.line != null ? (
                          <>
                            {item.quantity > 1 ? `${item.quantity} x ${formatGrams(itemWeight.unit)} = ` : ""}
                            <span className="font-semibold text-foreground">
                              {formatWeight(itemWeight.line)}
                            </span>
                            {` · ${itemWeight.recorded ? RECORDED_WEIGHT_LABEL : CURRENT_WEIGHT_LABEL}`}
                          </>
                        ) : (
                          "tidak diketahui (varian sudah dihapus)"
                        )}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold tabular-nums text-foreground">
                        {currency(item.unit_price * item.quantity)}
                      </p>
                      <p className="mt-0.5 text-xs font-medium tabular-nums text-muted-foreground">
                        {item.quantity} x {currency(item.unit_price)}
                      </p>
                    </div>
                  </div>
                  );
                })
              )}
              {items.length > 0 && (
                <div className="bg-muted/40 p-4 sm:px-5">
                  <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                    <span className="font-medium text-muted-foreground">Total berat</span>
                    <span className="font-semibold tabular-nums text-foreground">
                      {weight.total != null ? formatWeight(weight.total) : "Tidak diketahui"}
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {weight.recorded
                      ? "Berat saat order, dipakai saat kirim ke Mengantar."
                      : "Berat varian saat ini, dipakai saat kirim ke Mengantar."}
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Mengantar Expedition & Tracking Card */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b border-border bg-muted/40 p-4 sm:px-6">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Truck className="size-4 text-muted-foreground" />
                <span>Pengiriman</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 p-5 sm:p-6">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs text-muted-foreground">Kurir &amp; Layanan</span>
                  <p className="mt-1 text-sm font-semibold text-foreground">
                    {order.courier_code ? courierServiceLabel(order.courier_code, order.courier_service) : "Belum dipilih"}
                  </p>
                </div>
                <div>
                  <span className="block text-xs text-muted-foreground">Nomor Resi</span>
                  <div className="mt-1 flex items-center gap-2">
                    <p className={`min-w-0 break-all font-mono text-sm font-semibold ${order.cnote_no ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                      {order.cnote_no || "Belum diterbitkan"}
                    </p>
                    {order.cnote_no && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyToClipboard(
                            order.cnote_no || "",
                            "tracking",
                            "Nomor resi",
                          )
                        }
                        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                        title="Salin resi"
                      >
                        {copiedTarget === "tracking" ? (
                          <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 border-t border-border pt-4">
                <div>
                  <span className="block text-xs text-muted-foreground">Gudang Pengirim</span>
                  <p className="mt-1 text-xs font-semibold text-foreground">
                    {order.warehouse_name || "Default Warehouse"}
                  </p>
                </div>
                <div>
                  <span className="block text-xs text-muted-foreground">ID Provider Order</span>
                  <p className="mt-1 break-all font-mono text-xs font-semibold text-foreground">
                    {order.provider_order_id || "—"}
                  </p>
                </div>
              </div>

              {order.provider_dispatch_error && isDispatchOutcomeUnknown(order.provider_dispatch_error) ? (
                <div role="status" className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                  <p className="font-semibold">Hasil push ke Mengantar belum pasti</p>
                  {acceptedShipmentId(order.provider_dispatch_error) ? (
                    <>
                      <p className="leading-relaxed">Mengantar sudah menerima paket ini (ID {acceptedShipmentId(order.provider_dispatch_error)}), tetapi hasilnya gagal disimpan di sini. Jangan push ulang: tautkan paketnya, lalu resi terisi saat sinkron status.</p>
                      <Button type="button" variant="outline" className="self-start" disabled={saving} onClick={() => void linkAcceptedDispatch()}>
                        Tautkan paket Mengantar
                      </Button>
                    </>
                  ) : (
                    <p className="leading-relaxed">Koneksi terputus atau respons tidak terbaca, jadi paket mungkin sudah dibuat. Cari {order.order_number} di dashboard Mengantar. Push ulang hanya kalau paketnya memang belum ada, supaya tidak terkirim dua kali.</p>
                  )}
                  {acceptedShipmentId(order.provider_dispatch_error) ? null : mayReleaseDispatch ? (
                    <Button type="button" variant="outline" className="self-start" disabled={saving} onClick={() => void releaseUnknownDispatch()}>
                      Sudah dicek, izinkan push ulang
                    </Button>
                  ) : (
                    <p className="leading-relaxed">Setelah dicek, owner atau admin yang dapat mengizinkan push ulang.</p>
                  )}
                </div>
              ) : order.provider_dispatch_error ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs font-semibold text-destructive">
                  <p className="font-semibold">Gagal Push ke Mengantar:</p>
                  <p className="mt-0.5 font-normal leading-relaxed">{order.provider_dispatch_error}</p>
                </div>
              ) : null}

              {order.shipping_status === "pending" ? (
                <div className="pt-2">
                  <Button
                    type="button"
                    onClick={pushToMengantar}
                    disabled={saving || !canConfirm}
                    className="w-full"
                  >
                    {!paymentReady
                      ? order.payment_method === "manual_transfer"
                        ? "Menunggu Konfirmasi Transfer"
                        : "Menunggu Pembayaran Online"
                      : !shippingDataComplete
                      ? "Lengkapi Alamat & Ekspedisi"
                      : "Push Order ke Mengantar"}
                  </Button>
                </div>
              ) : (
                <a
                  href={`/admin/shipping?order=${encodeURIComponent(order.order_number)}`}
                  className={buttonVariants({ variant: "outline", className: "mt-2 w-full" })}
                >
                  <ExternalLink className="mr-1.5 size-3.5" />
                  Lihat Manajemen Resi &amp; Tracking
                </a>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Financials, Risk & CRM */}
        <div className="space-y-6">
          {/* Payment Summary Card */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b border-border bg-muted/40 p-4 sm:px-6">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <CreditCard className="size-4 text-muted-foreground" />
                <span>Pembayaran</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 p-5 text-xs sm:p-6">
              <div className="flex items-center justify-between">
                <span className="font-medium text-muted-foreground">Metode Pembayaran</span>
                <span className="font-semibold text-foreground">
                  {paymentMethodLabels[order.payment_method] || String(order.payment_method || "COD").toUpperCase()}
                </span>
              </div>

              {order.payment_switched_at && (
                <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                  Diganti dari {String(order.payment_switched_from || "cod").toUpperCase()} pada {formatDate(order.payment_switched_at)}
                  {order.payment_switched_by ? ` oleh ${order.payment_switched_by}` : ""}.
                </p>
              )}
              {order.payment_switch?.available ? (
                <PaymentSwitchDialog
                  invoice={order.order_number}
                  totalAmount={order.payment_switch.total_amount}
                  onSwitched={() => setReloadKey((value) => value + 1)}
                />
              ) : order.payment_switch?.reason && !isVoidOrder(order) ? (
                <p className="text-muted-foreground">Ganti ke transfer/VA tidak tersedia: {order.payment_switch.reason}</p>
              ) : null}
              {order.payment_link && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(`${window.location.origin}${order.payment_link}`)
                      .then(() => toast.success("Link pembayaran disalin. Kirim ke pembeli."))
                      .catch(() => toast.error("Link gagal disalin."));
                  }}
                >
                  Salin link pembayaran
                </Button>
              )}

              <div className="flex items-center justify-between">
                <span className="font-medium text-muted-foreground">Status Pembayaran</span>
                <span className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium ${paymentStatusStyle}`}>
                  <span className={`size-1.5 shrink-0 rounded-full ${paymentDotColor}`} aria-hidden="true" />
                  {paymentLabels[paymentStatus] || order.payment_status}
                </span>
              </div>

              {order.payment_method === "manual_transfer" &&
                !paymentPaid &&
                !paymentFailed &&
                !isVoidOrder(order) && (
                  <Button
                    type="button"
                    onClick={() => void confirmManualTransfer()}
                    disabled={saving}
                    className="w-full"
                  >
                    Transfer Diterima
                  </Button>
                )}

              <div className="space-y-2 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-muted-foreground">Subtotal Produk</span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {currency(items.reduce((sum, item) => sum + (item.unit_price * item.quantity), 0))}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-muted-foreground">Biaya Ongkir</span>
                  <span className="font-semibold tabular-nums text-foreground">{currency(order.shipping_cost || 0)}</span>
                </div>

                {order.payment_method === "cod" && (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-muted-foreground">Biaya COD (3%)</span>
                      <span className="font-semibold tabular-nums text-foreground">{currency(order.cod_service_fee || 0)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-muted-foreground">PPN 11% (dari Fee COD)</span>
                      <span className="font-semibold tabular-nums text-foreground">{currency(order.cod_service_fee_vat || 0)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-muted-foreground">Penanggung Fee COD</span>
                      <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${order.cod_fee_bearer === "buyer" ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" : "bg-amber-500/15 text-amber-800 dark:text-amber-300"}`}>
                        {order.cod_fee_bearer === "buyer" ? "Pembeli" : "Seller"}
                      </span>
                    </div>
                  </>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-foreground/20 pt-3">
                <span className="text-sm font-semibold text-foreground">Total Tagihan</span>
                <span className="text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                  {currency(order.total_amount || 0)}
                </span>
              </div>

              {order.payment_method !== "cod" && order.payment && Number(order.payment.admin_fee) > 0 && (() => {
                const payment = order.payment;
                const sellers = paymentFeeIsSellers(payment);
                return (
                  <div className="space-y-2 rounded-md bg-muted/50 p-3">
                    {!sellers && (
                      <>
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-medium text-muted-foreground">Biaya admin {payment.channel_code} (pembeli)</span>
                          <span className="font-semibold tabular-nums text-foreground">{currency(payment.admin_fee)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="font-medium text-muted-foreground">Ditagih ke pembeli</span>
                          <span className="font-semibold tabular-nums text-foreground">{currency(payment.total_amount)}</span>
                        </div>
                      </>
                    )}
                    <div className={`flex items-center justify-between gap-3 ${sellers ? "" : "border-t border-border pt-2"}`}>
                      <span className="font-semibold text-foreground">Diterima toko</span>
                      <span className="font-semibold tabular-nums text-foreground">
                        {currency(sellers ? Math.max(0, payment.total_amount - payment.admin_fee) : payment.amount)}
                      </span>
                    </div>
                  </div>
                );
              })()}
            </CardContent>
          </Card>

          {/* Receiver Risk Card */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="border-b border-border bg-muted/40 p-4 sm:px-6">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ShieldAlert className="size-4 text-muted-foreground" />
                <span>Riwayat penerima (RTS)</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 p-5 text-xs sm:p-6">
              <div className="flex items-baseline justify-between">
                <span className="font-mono text-2xl font-semibold tabular-nums text-foreground">
                  {order.receiver_delivery_rate == null ? "—" : `${order.receiver_delivery_rate}%`}
                </span>
                <span className={`rounded-md border px-2 py-0.5 text-xs font-medium ${risk.style}`}>
                  {risk.label}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {order.receiver_performance?.grade && order.receiver_performance.grade !== "-"
                  ? `Skor Mengantar ${order.receiver_performance.grade} dari seluruh riwayat nomor ini.`
                  : "Paket terkirim dari seluruh riwayat nomor ini."}
              </p>

              {order.receiver_performance_unavailable === "not-whitelisted" && !order.receiver_risk_label && (
                <p role="status" className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-300">
                  Akses skor penerima Mengantar belum aktif untuk akun ini. Minta whitelist
                  Receiver Score ke CS Mengantar; order akan dinilai otomatis setelah akses dibuka.
                </p>
              )}

              {deliveryTotals && typeof deliveryTotals === "object" && (
                <dl className="grid grid-cols-3 gap-2 border-y border-border py-2 text-center">
                  <div><dt className="text-xs text-muted-foreground">Terkirim</dt><dd className="font-mono text-base font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{deliveryTotals.delivered ?? 0}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">RTS</dt><dd className="font-mono text-base font-semibold tabular-nums text-rose-700 dark:text-rose-400">{deliveryTotals.rts ?? 0}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Diproses</dt><dd className="font-mono text-base font-semibold tabular-nums text-sky-700 dark:text-sky-400">{deliveryTotals.inProgress ?? 0}</dd></div>
                </dl>
              )}

              <Button
                type="button"
                variant="outline"
                onClick={() => void refreshRtsScoring()}
                disabled={saving}
                className="w-full"
              >
                <RefreshCw className={cn(saving && "animate-spin")} aria-hidden="true" />
                {saving ? "Memeriksa…" : "Perbarui riwayat"}
              </Button>
            </CardContent>
          </Card>

          {order.kelola?.configured && (
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="border-b border-border bg-muted/40 p-4 sm:px-6">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Send className="size-4 text-muted-foreground" />
                  <span>Kelola CRM</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 p-5 text-xs sm:p-6">
                {order.kelola.synced_at ? (
                  <>
                    <p className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-400">
                      <Check className="size-4" aria-hidden="true" />
                      Terkirim {formatDate(order.kelola.synced_at)}
                    </p>
                    {order.payment_switched_at && order.payment_switched_at > order.kelola.synced_at && (
                      <p role="status" className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-medium text-amber-900 dark:text-amber-200">
                        Pembayaran diganti ke {paymentMethodLabels[order.payment_method] || order.payment_method} setelah order terkirim. Kelola masih mencatat COD — perbarui pembayaran dan nilai COD di Kelola secara manual.
                      </p>
                    )}
                  </>
                ) : order.kelola.voided ? (
                  <p className="text-muted-foreground">Order dibatalkan, tidak dikirim ke Kelola.</p>
                ) : (
                  <>
                    <p className={cn("font-medium", order.kelola.attempts > 0 ? "text-destructive" : "text-muted-foreground")}>
                      {order.kelola.attempts > 0
                        ? `Belum diterima Kelola (${order.kelola.attempts}× dicoba)`
                        : "Belum terkirim ke Kelola"}
                    </p>
                    {order.kelola.last_error && (
                      <p className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 font-mono text-destructive">{order.kelola.last_error}</p>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void pushToKelola()}
                      disabled={kelolaPending}
                      className="w-full"
                    >
                      <RefreshCw className={cn(kelolaPending && "animate-spin")} aria-hidden="true" />
                      {kelolaPending ? "Mengirim…" : order.kelola.attempts > 0 ? "Kirim ulang ke Kelola" : "Kirim ke Kelola"}
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          )}

          {/* CRM WhatsApp Quick Actions */}
          <Card className="gap-0 overflow-hidden py-0">
            <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border bg-muted/40 p-4 sm:px-6">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <MessageSquare className="size-4 text-muted-foreground" />
                <span>Follow-up WhatsApp</span>
                {(() => {
                  const effectiveClosing =
                    order.effective_cs_closing ??
                    deriveEffectiveCsClosing({
                      shippingStatus: order.shipping_status,
                      paymentStatus: order.payment_status,
                      stockRestoredAt: order.stock_restored_at,
                      csClosingStatus: order.cs_closing_status,
                    });
                  return effectiveClosing === "closed" ? (
                    <span className="inline-flex items-center rounded-full bg-emerald-700 px-2 py-0.5 text-xs font-medium text-white">
                      Closing
                    </span>
                  ) : null;
                })()}
              </CardTitle>
              <a href="/admin/settings/crm" className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                Pengaturan
              </a>
            </CardHeader>
            <CardContent className="space-y-3 p-4 sm:p-5">
              {(order.assigned_cs_name || (order.can_reassign_cs && (order.cs_options?.length ?? 0) > 0)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
                  <div className="text-xs">
                    <span className="text-muted-foreground">CS tertugas: </span>
                    <span className="font-semibold text-foreground">
                      {order.assigned_cs_name || "Belum di-assign"}
                    </span>
                    {order.cs_assignment_overflow && (
                      <span className="ml-1.5 inline-flex items-center rounded-full border border-rose-500/30 bg-rose-500/15 px-2 py-0.5 text-xs font-medium text-rose-700 dark:text-rose-400">
                        Overflow
                      </span>
                    )}
                  </div>
                  {order.can_reassign_cs && (order.cs_options?.length ?? 0) > 0 && (() => {
                    const items: Record<string, string> = { unassigned: "Belum di-assign" };
                    for (const opt of order.cs_options ?? []) {
                      items[String(opt.id)] = `${opt.label}${opt.is_active ? "" : " (Nonaktif)"}`;
                    }
                    const currentVal = order.assigned_whatsapp_id ? String(order.assigned_whatsapp_id) : "unassigned";
                    return (
                      <Select
                        value={currentVal}
                        items={items}
                        disabled={saving}
                        onValueChange={(val) => {
                          if (val && val !== currentVal) void reassignCs(val);
                        }}
                      >
                        <SelectTrigger className="w-48" aria-label="Alihkan CS order">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(items).map(([val, text]) => (
                            <SelectItem key={val} value={val}>
                              {text}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    );
                  })()}
                </div>
              )}
              {(() => {
                const voidOrder = isVoidOrder(order);
                const lockedClosedByFlow =
                  ["paid", "settled", "success"].includes(order.payment_status.toLowerCase()) ||
                  ["shipped", "delivered"].includes(order.shipping_status.toLowerCase());
                const effectiveClosing =
                  order.effective_cs_closing ??
                  deriveEffectiveCsClosing({
                    shippingStatus: order.shipping_status,
                    paymentStatus: order.payment_status,
                    stockRestoredAt: order.stock_restored_at,
                    csClosingStatus: order.cs_closing_status,
                  });
                if (voidOrder || lockedClosedByFlow) return null;
                return (
                  <div className="space-y-2 rounded-md border border-border bg-muted/40 px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        {effectiveClosing === "closed"
                          ? "Pembeli sudah konfirmasi Closing (tidak mengubah status kurir/Meta)."
                          : effectiveClosing === "lost"
                            ? "Order ditandai Tidak Closing oleh CS."
                            : "Tandai Closing atau Tidak Closing sesuai hasil follow-up WhatsApp."}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {effectiveClosing !== "closed" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="waDone"
                            disabled={saving}
                            onClick={() => {
                              const hasClosingReasons = orderReasons.some((r) => r.category === "closing");
                              if (hasClosingReasons) openReasonDialog("closed");
                              else void updateCsClosing("closed");
                            }}
                          >
                            Tandai Closing
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={saving}
                            onClick={() => void updateCsClosing("open")}
                          >
                            Batalkan Closing
                          </Button>
                        )}
                        {effectiveClosing !== "lost" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={saving}
                            onClick={() => openReasonDialog("lost")}
                          >
                            Tidak Closing
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
              {(order.cs_reason_label || order.cs_note) && (
                <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
                  {order.cs_reason_label && (
                    <p className="font-medium text-foreground">
                      Alasan:{" "}
                      <span className="inline-flex items-center rounded-full border border-border bg-card px-2 py-0.5 text-xs">
                        {order.cs_reason_label}
                      </span>
                    </p>
                  )}
                  {order.cs_note && (
                    <p className="mt-1 text-muted-foreground">Catatan CS: {order.cs_note}</p>
                  )}
                </div>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  type="text"
                  maxLength={500}
                  aria-label="Catatan CS order"
                  placeholder="Tambah / ubah catatan CS untuk order ini…"
                  value={csNoteDraft}
                  onChange={(e) => setCsNoteDraft(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || csNoteDraft.trim() === (order.cs_note ?? "").trim()}
                  onClick={() => void saveCsNoteOnly()}
                >
                  Simpan catatan
                </Button>
              </div>
              <CrmActionGroup
                crmUrls={allCrmUrls}
                orderId={order.id}
              />
            </CardContent>
          </Card>
        </div>
      </div>
      <Dialog open={closingDialogMode !== null} onOpenChange={(open) => { if (!open) setClosingDialogMode(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {closingDialogMode === "cancel"
                ? `Batalkan ${order.order_number}`
                : closingDialogMode === "lost"
                  ? `Tandai Tidak Closing — ${order.order_number}`
                  : `Tandai Closing — ${order.order_number}`}
            </DialogTitle>
            <DialogDescription>
              Pilih alasan cepat (opsional) dan catatan agar histori CS tercatat rapi.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {(() => {
              const targetCategory: OrderReasonCategory =
                closingDialogMode === "cancel"
                  ? "cancel"
                  : closingDialogMode === "lost"
                    ? "lost"
                    : "closing";
              const matching = orderReasons.filter((r) => r.category === targetCategory);
              if (matching.length === 0) {
                return (
                  <p className="text-xs text-muted-foreground">
                    Belum ada daftar alasan untuk kategori ini. Kelola di Pengaturan → Anti-Spam &amp; Alasan Order.
                  </p>
                );
              }
              return (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pilih alasan cepat">
                  {matching.map((item) => {
                    const active = selectedReasonId === String(item.id);
                    return (
                      <Button
                        key={item.id}
                        type="button"
                        size="sm"
                        variant={active ? "default" : "outline"}
                        onClick={() =>
                          setSelectedReasonId((cur) => (cur === String(item.id) ? "none" : String(item.id)))
                        }
                      >
                        {item.label}
                      </Button>
                    );
                  })}
                </div>
              );
            })()}
            <label className="block space-y-1 text-sm">
              <span className="block font-medium text-foreground">Catatan (opsional)</span>
              <Textarea
                maxLength={500}
                placeholder="Tulis detail singkat bila diperlukan…"
                value={dialogNote}
                onChange={(e) => setDialogNote(e.target.value)}
              />
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setClosingDialogMode(null)}>
              Batal
            </Button>
            <Button
              type="button"
              variant={closingDialogMode === "cancel" ? "destructive" : "default"}
              disabled={saving}
              onClick={() => void submitReasonDialog()}
            >
              {closingDialogMode === "cancel"
                ? "Konfirmasi Batalkan Order"
                : closingDialogMode === "lost"
                  ? "Simpan Tidak Closing"
                  : "Simpan Closing"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
