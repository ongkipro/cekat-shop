import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Loader2, MapPin, PackagePlus, Truck } from "lucide-react";
import { formatIdr } from "../../lib/format-idr";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";

type ManualVariantOption = {
  id: number;
  product_id: number;
  product_title: string;
  variant_title: string;
  sku: string;
  price: number;
  weight_grams: number;
};

type ManualBankAccount = {
  id: number;
  bank_code: string;
  account_holder: string;
  account_number: string;
};

type ManualCsOption = {
  id: number;
  label: string;
  phone: string;
};

type LocationOption = {
  _id?: string;
  id?: string;
  label?: string;
  SUBDISTRICT_NAME?: string;
  DISTRICT_NAME?: string;
  CITY_NAME?: string;
  PROVINCE_NAME?: string;
  ZIP_CODE?: string;
  subdistrict_name?: string;
  district_name?: string;
  city_name?: string;
  province_name?: string;
  zip_code?: string;
};

type QuotedRateOption = {
  courier_service_id: number;
  courier_code: string;
  courier_service: string;
  shipping_cost: number;
  etd: string;
  cod_service_fee: number;
  cod_service_fee_vat: number;
  total_amount: number;
};

function generateSubmitToken() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `manual-${crypto.randomUUID()}`;
  }
  return `manual-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;
}

export function ManualOrderDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onCreated: (orderNumber: string) => void;
}) {
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [variants, setVariants] = useState<ManualVariantOption[]>([]);
  const [bankAccounts, setBankAccounts] = useState<ManualBankAccount[]>([]);
  const [csOptions, setCsOptions] = useState<ManualCsOption[]>([]);
  const [canSelectCs, setCanSelectCs] = useState(false);
  const [mengantarConfigured, setMengantarConfigured] = useState(true);

  const [submitToken, setSubmitToken] = useState(generateSubmitToken);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [address, setAddress] = useState("");
  const [locationQuery, setLocationQuery] = useState("");
  const [locationResults, setLocationResults] = useState<LocationOption[]>([]);
  const [searchingLocation, setSearchingLocation] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState<{
    id: string;
    district: string;
    city: string;
    province: string;
    postalCode: string;
    label: string;
  } | null>(null);

  const [variantId, setVariantId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [paymentMethod, setPaymentMethod] = useState<"cod" | "manual_transfer">("cod");
  const [sellerBankAccountId, setSellerBankAccountId] = useState("");
  const [assignedWhatsappId, setAssignedWhatsappId] = useState("auto");
  const [csNote, setCsNote] = useState("");

  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [rates, setRates] = useState<QuotedRateOption[]>([]);
  const [selectedRateKey, setSelectedRateKey] = useState("");
  const [phoneBlockedWarning, setPhoneBlockedWarning] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSubmitToken(generateSubmitToken());
    setSubmitError("");
    setQuoteError("");
    setLoadingOptions(true);
    fetch("/api/admin/orders/manual", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) {
          throw new Error(json.error || "Gagal memuat opsi pesanan manual.");
        }
        const d = json.data;
        const nextVariants: ManualVariantOption[] = Array.isArray(d.variants) ? d.variants : [];
        const nextBanks: ManualBankAccount[] = Array.isArray(d.bank_accounts) ? d.bank_accounts : [];
        setVariants(nextVariants);
        setBankAccounts(nextBanks);
        setCsOptions(Array.isArray(d.cs_options) ? d.cs_options : []);
        setCanSelectCs(Boolean(d.can_select_cs));
        setMengantarConfigured(Boolean(d.mengantar_configured));
        if (nextVariants.length > 0 && !variantId) {
          setVariantId(String(nextVariants[0].id));
        }
        if (nextBanks.length > 0 && !sellerBankAccountId) {
          setSellerBankAccountId(String(nextBanks[0].id));
        }
        if (!d.can_select_cs && d.default_whatsapp_id) {
          setAssignedWhatsappId(String(d.default_whatsapp_id));
        }
      })
      .catch((error) => {
        setSubmitError(error instanceof Error ? error.message : "Gagal memuat data.");
      })
      .finally(() => setLoadingOptions(false));
  }, [open]);

  // Debounced kecamatan search via existing /api/admin/ongkir?action=search-address
  useEffect(() => {
    if (!open) return;
    const keyword = locationQuery.trim();
    if (keyword.length < 3 || (selectedLocation && keyword === selectedLocation.label)) {
      setLocationResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearchingLocation(true);
      try {
        const res = await fetch(
          `/api/admin/ongkir?action=search-address&keyword=${encodeURIComponent(keyword)}`,
          { headers: { Accept: "application/json" } },
        );
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success && Array.isArray(json.data)) {
          setLocationResults(json.data.slice(0, 8));
        } else {
          setLocationResults([]);
        }
      } catch {
        setLocationResults([]);
      } finally {
        setSearchingLocation(false);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, locationQuery, selectedLocation]);

  // Fetch authoritative server shipping quote whenever destination / variant / qty / payment changes
  useEffect(() => {
    if (!open || !selectedLocation?.id || !variantId) {
      setRates([]);
      setSelectedRateKey("");
      return;
    }
    let cancelled = false;
    setQuoting(true);
    setQuoteError("");
    fetch("/api/admin/orders/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "quote",
        variant_id: variantId,
        quantity,
        payment_method: paymentMethod,
        destination_area_id: selectedLocation.id,
        province: selectedLocation.province,
        customer_phone: customerPhone,
      }),
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !json.success) {
          setRates([]);
          setSelectedRateKey("");
          setQuoteError(json.error || "Gagal menghitung tarif kurir.");
          return;
        }
        const nextRates: QuotedRateOption[] = Array.isArray(json.data?.rates) ? json.data.rates : [];
        setRates(nextRates);
        setPhoneBlockedWarning(Boolean(json.data?.phone_blocked_warning));
        if (nextRates.length > 0) {
          setSelectedRateKey(`${nextRates[0].courier_code}::${nextRates[0].courier_service}`);
        } else {
          setSelectedRateKey("");
          setQuoteError("Tidak ada layanan kurir tersedia untuk kecamatan ini.");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRates([]);
          setQuoteError("Gagal menghubungi server untuk hitung ongkir.");
        }
      })
      .finally(() => {
        if (!cancelled) setQuoting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedLocation, variantId, quantity, paymentMethod, customerPhone]);

  const selectedVariant = useMemo(
    () => variants.find((v) => String(v.id) === variantId) ?? null,
    [variants, variantId],
  );
  const selectedRate = useMemo(
    () => rates.find((r) => `${r.courier_code}::${r.courier_service}` === selectedRateKey) ?? null,
    [rates, selectedRateKey],
  );

  function resetForm() {
    setCustomerName("");
    setCustomerPhone("");
    setAddress("");
    setLocationQuery("");
    setLocationResults([]);
    setSelectedLocation(null);
    setQuantity(1);
    setPaymentMethod("cod");
    setCsNote("");
    setRates([]);
    setSelectedRateKey("");
    setQuoteError("");
    setSubmitError("");
    setPhoneBlockedWarning(false);
    setSubmitToken(generateSubmitToken());
  }

  async function handleSubmit(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedLocation || !selectedRate || !variantId) {
      setSubmitError("Lengkapi produk, kecamatan tujuan, dan layanan kurir terlebih dahulu.");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const res = await fetch("/api/admin/orders/manual", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          submit_token: submitToken,
          customer_name: customerName.trim(),
          customer_phone: customerPhone.trim(),
          address: address.trim(),
          province: selectedLocation.province,
          city: selectedLocation.city,
          district: selectedLocation.district,
          postal_code: selectedLocation.postalCode,
          destination_area_id: selectedLocation.id,
          variant_id: variantId,
          quantity,
          payment_method: paymentMethod,
          seller_bank_account_id:
            paymentMethod === "manual_transfer" && sellerBankAccountId
              ? Number(sellerBankAccountId)
              : undefined,
          courier_code: selectedRate.courier_code,
          courier_service: selectedRate.courier_service,
          courier_service_id: selectedRate.courier_service_id,
          assigned_whatsapp_id: canSelectCs ? assignedWhatsappId : undefined,
          cs_note: csNote.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal membuat pesanan manual.");
      }
      const orderNumber = String(json.data?.order_number || "");
      toast.success(json.message || `Pesanan manual ${orderNumber} berhasil dibuat.`);
      resetForm();
      onOpenChange(false);
      onCreated(orderNumber);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Gagal membuat pesanan manual.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PackagePlus className="size-4 text-muted-foreground" aria-hidden="true" />
            Buat Pesanan Manual
          </DialogTitle>
          <DialogDescription>
            Input pesanan dari WhatsApp atau telepon. Harga produk, ongkir, dan biaya COD dihitung oleh server dan pesanan mendarat di status Menunggu (belum dipush ke Mengantar).
          </DialogDescription>
        </DialogHeader>

        {loadingOptions ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            Memuat katalog produk dan rekening…
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {!mengantarConfigured && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300" role="alert">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>API Mengantar belum dikonfigurasi. Lengkapi API key Mengantar di Profil & Integrasi untuk pencarian kecamatan dan tarif ongkir.</span>
              </div>
            )}

            {phoneBlockedWarning && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300" role="alert">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>Peringatan: nomor HP ini tercatat di daftar blokir anti-spam toko. Pastikan pembeli sudah terverifikasi sebelum melanjutkan.</span>
              </div>
            )}

            {/* 1. Buyer info */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="block font-medium text-foreground">Nama pembeli</span>
                <Input
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="Nama lengkap penerima"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                />
              </label>
              <label className="space-y-1 text-sm">
                <span className="block font-medium text-foreground">No. WhatsApp</span>
                <Input
                  type="tel"
                  required
                  placeholder="081234567890"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                />
              </label>
            </div>

            <label className="block space-y-1 text-sm">
              <span className="block font-medium text-foreground">Alamat lengkap</span>
              <Textarea
                required
                minLength={10}
                maxLength={500}
                placeholder="Jl. Merdeka No. 10, RT 01/RW 02, patokan rumah"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>

            {/* 2. Kecamatan search */}
            <div className="space-y-1.5 text-sm">
              <label htmlFor="manual-order-location" className="flex items-center gap-1.5 font-medium text-foreground">
                <MapPin className="size-3.5 text-muted-foreground" aria-hidden="true" />
                Kecamatan tujuan
              </label>
              <Input
                id="manual-order-location"
                type="text"
                placeholder="Ketik minimal 3 huruf nama kecamatan (mis. Gambir)"
                value={locationQuery}
                onChange={(e) => {
                  setLocationQuery(e.target.value);
                  if (selectedLocation && e.target.value !== selectedLocation.label) {
                    setSelectedLocation(null);
                  }
                }}
              />
              {searchingLocation && (
                <p className="text-xs text-muted-foreground">Mencari kecamatan…</p>
              )}
              {locationResults.length > 0 && !selectedLocation && (
                <ul className="max-h-44 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-card">
                  {locationResults.map((loc, idx) => {
                    const locId = String(loc._id || loc.id || idx);
                    const district = loc.DISTRICT_NAME || loc.SUBDISTRICT_NAME || loc.district_name || loc.subdistrict_name || loc.label || "";
                    const city = loc.CITY_NAME || loc.city_name || "";
                    const province = loc.PROVINCE_NAME || loc.province_name || "";
                    const postalCode = loc.ZIP_CODE || loc.zip_code || "";
                    const label = loc.label || [district, city, province].filter(Boolean).join(", ");
                    return (
                      <li key={locId}>
                        <button
                          type="button"
                          className="w-full px-3 py-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
                          onClick={() => {
                            setSelectedLocation({
                              id: locId,
                              district: district || label,
                              city: city || district || label,
                              province: province || city || "DKI Jakarta",
                              postalCode: /^\d{5}$/.test(postalCode) ? postalCode : "",
                              label,
                            });
                            setLocationQuery(label);
                            setLocationResults([]);
                          }}
                        >
                          {label}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {selectedLocation && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400">
                  Terpilih: {selectedLocation.district}, {selectedLocation.city}, {selectedLocation.province}
                </p>
              )}
            </div>

            {/* 3. Product variant & quantity */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
              <div className="space-y-1 text-sm">
                <span className="block font-medium text-foreground">Produk & varian</span>
                <Select value={variantId} onValueChange={(v) => { if (v) setVariantId(v); }}>
                  <SelectTrigger aria-label="Pilih produk dan varian">
                    <SelectValue placeholder="Pilih varian produk" />
                  </SelectTrigger>
                  <SelectContent>
                    {variants.map((v) => (
                      <SelectItem key={v.id} value={String(v.id)}>
                        {v.product_title} — {v.variant_title} ({formatIdr(v.price)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <label className="space-y-1 text-sm">
                <span className="block font-medium text-foreground">Jumlah</span>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={quantity}
                  onChange={(e) => setQuantity(Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                />
              </label>
            </div>

            {/* 4. Payment & CS delegation */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1 text-sm">
                <span className="block font-medium text-foreground">Metode pembayaran</span>
                <Select
                  value={paymentMethod}
                  onValueChange={(v) => setPaymentMethod(v as "cod" | "manual_transfer")}
                >
                  <SelectTrigger aria-label="Metode pembayaran">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cod">COD (Bayar di Tempat)</SelectItem>
                    <SelectItem value="manual_transfer" disabled={bankAccounts.length === 0}>
                      Transfer Manual {bankAccounts.length === 0 ? "(belum ada rekening)" : ""}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {paymentMethod === "manual_transfer" && bankAccounts.length > 0 && (
                <div className="space-y-1 text-sm">
                  <span className="block font-medium text-foreground">Rekening tujuan</span>
                  <Select value={sellerBankAccountId} onValueChange={(v) => { if (v) setSellerBankAccountId(v); }}>
                    <SelectTrigger aria-label="Rekening transfer manual">
                      <SelectValue placeholder="Pilih rekening" />
                    </SelectTrigger>
                    <SelectContent>
                      {bankAccounts.map((b) => (
                        <SelectItem key={b.id} value={String(b.id)}>
                          {b.bank_code.toUpperCase()} · {b.account_number} ({b.account_holder})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {canSelectCs && (
                <div className="space-y-1 text-sm">
                  <span className="block font-medium text-foreground">Delegasi CS</span>
                  <Select value={assignedWhatsappId} onValueChange={(v) => { if (v) setAssignedWhatsappId(v); }}>
                    <SelectTrigger aria-label="Delegasi CS order manual">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">Otomatis (Rotasi Kuota WIB)</SelectItem>
                      {csOptions.map((cs) => (
                        <SelectItem key={cs.id} value={String(cs.id)}>
                          {cs.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>

            {/* 5. Server-quoted courier rates */}
            <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                <span className="flex items-center gap-1.5">
                  <Truck className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Layanan kurir & rincian total (dihitung server)
                </span>
                {quoting && <span className="text-muted-foreground">Menghitung ongkir…</span>}
              </div>

              {quoteError && (
                <p className="text-xs text-destructive" role="alert">
                  {quoteError}
                </p>
              )}

              {!selectedLocation && !quoteError && (
                <p className="text-xs text-muted-foreground">
                  Pilih kecamatan tujuan untuk menampilkan layanan kurir dan estimasi ongkir.
                </p>
              )}

              {rates.length > 0 && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {rates.map((r) => {
                    const key = `${r.courier_code}::${r.courier_service}`;
                    const active = key === selectedRateKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedRateKey(key)}
                        className={`flex items-center justify-between rounded-md border px-3 py-2 text-left text-xs transition-colors ${
                          active
                            ? "border-primary bg-primary/10 text-foreground"
                            : "border-border bg-card text-foreground hover:bg-accent"
                        }`}
                      >
                        <span>
                          <strong className="block uppercase">
                            {r.courier_code} · {r.courier_service}
                          </strong>
                          <span className="text-muted-foreground">{r.etd || "Estimasi reguler"}</span>
                        </span>
                        <span className="font-mono font-semibold">{formatIdr(r.shipping_cost)}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedVariant && selectedRate && (
                <div className="space-y-1 border-t border-border pt-2.5 text-xs">
                  <div className="flex justify-between text-muted-foreground">
                    <span>
                      Subtotal ({quantity} × {formatIdr(selectedVariant.price)})
                    </span>
                    <span className="font-mono">{formatIdr(selectedVariant.price * quantity)}</span>
                  </div>
                  <div className="flex justify-between text-muted-foreground">
                    <span>Ongkir ({selectedRate.courier_code.toUpperCase()})</span>
                    <span className="font-mono">{formatIdr(selectedRate.shipping_cost)}</span>
                  </div>
                  {paymentMethod === "cod" && selectedRate.cod_service_fee > 0 && (
                    <div className="flex justify-between text-muted-foreground">
                      <span>Biaya penanganan COD</span>
                      <span className="font-mono">
                        {formatIdr(selectedRate.cod_service_fee + selectedRate.cod_service_fee_vat)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-border pt-1.5 text-sm font-semibold text-foreground">
                    <span>Total tagihan</span>
                    <span className="font-mono">{formatIdr(selectedRate.total_amount)}</span>
                  </div>
                </div>
              )}
            </div>

            {/* 6. Optional CS note */}
            <label className="block space-y-1 text-sm">
              <span className="block font-medium text-foreground">Catatan CS (opsional)</span>
              <Input
                type="text"
                maxLength={500}
                placeholder="Mis. Order masuk via WA CS, minta kirim sore"
                value={csNote}
                onChange={(e) => setCsNote(e.target.value)}
              />
            </label>

            {submitError && (
              <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
                {submitError}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
                Batal
              </Button>
              <Button
                type="submit"
                disabled={submitting || quoting || !selectedLocation || !selectedRate || !variantId}
              >
                {submitting ? "Menyimpan…" : "Simpan Pesanan Manual"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
