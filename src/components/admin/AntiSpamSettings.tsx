import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, ShieldBan, Tag, Trash2 } from "lucide-react";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { Badge } from "../ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { SearchInput } from "./filter-bar";
import {
  ORDER_REASON_CATEGORIES,
  ORDER_REASON_CATEGORY_LABELS,
  type OrderReasonCategory,
  type OrderReasonRecord,
} from "../../lib/order-reasons";

type BlockedPhoneRow = {
  id: number;
  phone_normalized: string;
  reason: string;
  blocked_by: string;
  created_at: string;
};

type AntiSpamConfig = {
  checkout_min_address_chars: number;
  checkout_rate_limit_max: number;
  checkout_rate_limit_window_min: number;
};

const CATEGORY_BADGE_CLASS: Record<OrderReasonCategory, string> = {
  closing: "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  cancel: "border-rose-500/30 bg-rose-500/15 text-rose-700 dark:text-rose-400",
  lost: "border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-300",
};

export default function AntiSpamSettings() {
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<AntiSpamConfig>({
    checkout_min_address_chars: 10,
    checkout_rate_limit_max: 10,
    checkout_rate_limit_window_min: 1,
  });
  const [savingConfig, setSavingConfig] = useState(false);

  const [blockedPhones, setBlockedPhones] = useState<BlockedPhoneRow[]>([]);
  const [phoneSearch, setPhoneSearch] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newPhoneReason, setNewPhoneReason] = useState("");
  const [addingPhone, setAddingPhone] = useState(false);

  const [reasons, setReasons] = useState<OrderReasonRecord[]>([]);
  const [newReasonLabel, setNewReasonLabel] = useState("");
  const [newReasonCategory, setNewReasonCategory] = useState<OrderReasonCategory>("cancel");
  const [addingReason, setAddingReason] = useState(false);

  const loadAll = useCallback(async (search = "") => {
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : "";
      const [antiRes, reasonRes] = await Promise.all([
        fetch(`/api/admin/settings/anti-spam${qs}`, { headers: { Accept: "application/json" } }),
        fetch("/api/admin/order-reasons?include_inactive=1", { headers: { Accept: "application/json" } }),
      ]);
      const [antiJson, reasonJson] = await Promise.all([
        antiRes.json().catch(() => ({})),
        reasonRes.json().catch(() => ({})),
      ]);
      if (!antiRes.ok || !antiJson.success) {
        throw new Error(antiJson.error || "Gagal memuat pengaturan anti-spam.");
      }
      if (antiJson.data?.config) {
        setConfig(antiJson.data.config);
      }
      setBlockedPhones(Array.isArray(antiJson.data?.blocked_phones) ? antiJson.data.blocked_phones : []);
      if (reasonRes.ok && reasonJson.success) {
        setReasons(Array.isArray(reasonJson.data) ? reasonJson.data : []);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal memuat pengaturan.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function saveConfig(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setSavingConfig(true);
    try {
      const res = await fetch("/api/admin/settings/anti-spam", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal menyimpan aturan anti-spam.");
      }
      if (json.data) setConfig(json.data);
      toast.success(json.message || "Aturan anti-spam tersimpan.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal menyimpan aturan.");
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleAddPhone(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newPhone.trim()) return;
    setAddingPhone(true);
    try {
      const res = await fetch("/api/admin/settings/anti-spam", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: newPhone.trim(), reason: newPhoneReason.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal memblokir nomor.");
      }
      toast.success(json.message || "Nomor ditambahkan ke daftar blokir.");
      setNewPhone("");
      setNewPhoneReason("");
      await loadAll(phoneSearch);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal memblokir nomor.");
    } finally {
      setAddingPhone(false);
    }
  }

  async function handleDeletePhone(id: number) {
    try {
      const res = await fetch("/api/admin/settings/anti-spam", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal menghapus nomor.");
      }
      setBlockedPhones((prev) => prev.filter((item) => item.id !== id));
      toast.success("Nomor dihapus dari daftar blokir.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal menghapus nomor.");
    }
  }

  async function handleAddReason(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newReasonLabel.trim()) return;
    setAddingReason(true);
    try {
      const res = await fetch("/api/admin/order-reasons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: newReasonLabel.trim(), category: newReasonCategory }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Gagal menambah alasan.");
      }
      toast.success(json.message || "Alasan ditambahkan.");
      setNewReasonLabel("");
      await loadAll(phoneSearch);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal menambah alasan.");
    } finally {
      setAddingReason(false);
    }
  }

  async function handleToggleReason(item: OrderReasonRecord) {
    try {
      const res = await fetch("/api/admin/order-reasons", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, is_active: item.is_active !== 1 }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal mengubah status alasan.");
      setReasons((prev) =>
        prev.map((row) => (row.id === item.id ? { ...row, is_active: item.is_active === 1 ? 0 : 1 } : row)),
      );
      toast.success("Status alasan diperbarui.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal mengubah status alasan.");
    }
  }

  async function handleDeleteReason(id: number) {
    try {
      const res = await fetch("/api/admin/order-reasons", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) throw new Error(json.error || "Gagal menghapus alasan.");
      toast.success(json.message || "Alasan dihapus.");
      await loadAll(phoneSearch);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal menghapus alasan.");
    }
  }

  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2" role="status" aria-busy="true">
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Memuat pengaturan anti-spam…</CardContent></Card>
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Memuat daftar alasan order…</CardContent></Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        {/* 1. Checkout Anti-Spam Rules */}
        <Card>
          <CardHeader className="border-b">
            <CardTitle as="h3" className="flex items-center gap-2 font-semibold">
              <ShieldBan className="size-4 text-muted-foreground" aria-hidden="true" />
              Aturan Validasi & Rate Limit Checkout
            </CardTitle>
            <CardDescription>
              Diterapkan di seluruh pintu checkout publik (form lengkap, middle form, headless API, dan abandoned capture).
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5">
            <form onSubmit={saveConfig} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="space-y-1.5 text-sm">
                  <span className="block font-medium text-foreground">Min. karakter alamat</span>
                  <Input
                    type="number"
                    min={10}
                    max={150}
                    value={config.checkout_min_address_chars}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, checkout_min_address_chars: Number(e.target.value) || 10 }))
                    }
                  />
                  <span className="block text-xs text-muted-foreground">Bawaan 10 (rentang 10–150)</span>
                </label>

                <label className="space-y-1.5 text-sm">
                  <span className="block font-medium text-foreground">Maks. submit / IP</span>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={config.checkout_rate_limit_max}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, checkout_rate_limit_max: Number(e.target.value) || 10 }))
                    }
                  />
                  <span className="block text-xs text-muted-foreground">Bawaan 10 per jendela</span>
                </label>

                <label className="space-y-1.5 text-sm">
                  <span className="block font-medium text-foreground">Jendela waktu (menit)</span>
                  <Input
                    type="number"
                    min={1}
                    max={60}
                    value={config.checkout_rate_limit_window_min}
                    onChange={(e) =>
                      setConfig((c) => ({ ...c, checkout_rate_limit_window_min: Number(e.target.value) || 1 }))
                    }
                  />
                  <span className="block text-xs text-muted-foreground">Bawaan 1 menit (1–60)</span>
                </label>
              </div>
              <div className="flex justify-end">
                <Button type="submit" disabled={savingConfig}>
                  {savingConfig ? "Menyimpan…" : "Simpan aturan checkout"}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        {/* 2. Phone Blocklist */}
        <Card>
          <CardHeader className="border-b">
            <CardTitle as="h3" className="font-semibold">
              Daftar Blokir Nomor HP / WhatsApp
            </CardTitle>
            <CardDescription>
              Nomor dinormalisasi otomatis (`08…`, `+62…`, `0062…` → `62…`). Pembeli yang diblokir mendapat penolakan umum tanpa membocorkan blocklist.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 p-5">
            <form onSubmit={handleAddPhone} className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_auto]">
              <Input
                type="tel"
                placeholder="081234567890"
                aria-label="Nomor WhatsApp yang diblokir"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                required
              />
              <Input
                type="text"
                placeholder="Alasan (opsional, mis. RTS berulang)"
                aria-label="Alasan blokir nomor"
                maxLength={200}
                value={newPhoneReason}
                onChange={(e) => setNewPhoneReason(e.target.value)}
              />
              <Button type="submit" disabled={addingPhone || !newPhone.trim()}>
                <Plus className="mr-1.5 size-4" aria-hidden="true" />
                Blokir
              </Button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <SearchInput
                value={phoneSearch}
                onValueChange={(value) => {
                  setPhoneSearch(value);
                  void loadAll(value);
                }}
                placeholder="Cari nomor atau alasan…"
                className="w-full sm:max-w-xs"
              />
              <span className="text-xs text-muted-foreground">
                {blockedPhones.length} nomor diblokir
              </span>
            </div>

            {blockedPhones.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                Belum ada nomor yang diblokir.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {blockedPhones.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-foreground">{item.phone_normalized}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {item.reason || "Tanpa catatan"} · oleh {item.blocked_by || "admin"}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Hapus blokir ${item.phone_normalized}`}
                      onClick={() => void handleDeletePhone(item.id)}
                    >
                      <Trash2 className="size-4 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 3. Structured Close / Cancel / Lost Reasons (REQ-292) */}
      <Card>
        <CardHeader className="border-b">
          <CardTitle as="h3" className="flex items-center gap-2 font-semibold">
            <Tag className="size-4 text-muted-foreground" aria-hidden="true" />
            Alasan Cepat Order (Closing, Tidak Closing & Batal)
          </CardTitle>
          <CardDescription>
            Pilihan 1-klik bagi CS saat menandai Closing, Tidak Closing, atau membatalkan pesanan. Dapat difilter di daftar Pesanan dan ekspor CSV.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 p-5">
          <form onSubmit={handleAddReason} className="grid grid-cols-1 gap-2.5 sm:grid-cols-[180px_1fr_auto]">
            <Select
              value={newReasonCategory}
              onValueChange={(v) => setNewReasonCategory(v as OrderReasonCategory)}
            >
              <SelectTrigger aria-label="Kategori alasan">
                <SelectValue placeholder="Pilih kategori" />
              </SelectTrigger>
              <SelectContent>
                {ORDER_REASON_CATEGORIES.map((cat) => (
                  <SelectItem key={cat} value={cat}>
                    {ORDER_REASON_CATEGORY_LABELS[cat]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="text"
              placeholder="Contoh: Ongkir terlalu mahal / Fix COD via WA"
              aria-label="Label alasan order"
              maxLength={80}
              value={newReasonLabel}
              onChange={(e) => setNewReasonLabel(e.target.value)}
              required
            />
            <Button type="submit" disabled={addingReason || newReasonLabel.trim().length < 2}>
              <Plus className="mr-1.5 size-4" aria-hidden="true" />
              Tambah alasan
            </Button>
          </form>

          {reasons.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              Belum ada alasan cepat. Tambahkan alasan untuk memudahkan pelaporan CS.
            </p>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {reasons.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Badge variant="outline" className={CATEGORY_BADGE_CLASS[item.category]}>
                      {ORDER_REASON_CATEGORY_LABELS[item.category]}
                    </Badge>
                    <span
                      className={
                        item.is_active === 1
                          ? "font-medium text-foreground"
                          : "text-muted-foreground line-through"
                      }
                    >
                      {item.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleToggleReason(item)}
                    >
                      {item.is_active === 1 ? "Nonaktifkan" : "Aktifkan"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Hapus alasan ${item.label}`}
                      onClick={() => void handleDeleteReason(item.id)}
                    >
                      <Trash2 className="size-4 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
