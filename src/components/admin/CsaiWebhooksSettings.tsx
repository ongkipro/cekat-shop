import { useEffect, useState } from "react";
import { Eye, EyeOff, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { DataState, KpiCard } from "./dashboard-primitives";
import { cn } from "../../lib/utils";

export type CsaiDeliveryLogItem = {
  id: number;
  unique_id: string;
  event_type: string;
  order_id: number;
  status: string;
  attempts: number;
  last_status_code: number | null;
  last_error: string | null;
  next_retry_at: string | null;
  delivered_at: string | null;
  created_at: string;
};

export type CsaiWebhookStatusPayload = {
  configured: boolean;
  webhook_url_masked: string;
  abandoned_grace_minutes: number;
  summary: {
    last_delivered_at: string | null;
    delivered_24h: number;
    pending_24h: number;
    failed_24h: number;
  };
  recent_deliveries: CsaiDeliveryLogItem[];
};

const GRACE_PRESETS = [15, 20, 25, 30] as const;

function formatWib(iso: string | null): string {
  if (!iso) return "Belum ada";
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

function statusMeta(status: string) {
  if (status === "delivered") {
    return { label: "Terkirim", tone: "text-emerald-700 dark:text-emerald-400" };
  }
  if (status === "pending") {
    return { label: "Menunggu retry", tone: "text-amber-700 dark:text-amber-400" };
  }
  return { label: "Gagal", tone: "text-rose-700 dark:text-rose-400" };
}

export function CsaiWebhooksSettings({
  initialData,
}: {
  initialData?: CsaiWebhookStatusPayload;
}) {
  const [data, setData] = useState<CsaiWebhookStatusPayload | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [loadError, setLoadError] = useState("");

  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [graceMinutes, setGraceMinutes] = useState(
    String(initialData?.abandoned_grace_minutes ?? 20),
  );
  const [clearEndpoint, setClearEndpoint] = useState(false);
  const [busyAction, setBusyAction] = useState<"" | "save" | "test" | "retry">("");
  const [formError, setFormError] = useState("");
  const [formNotice, setFormNotice] = useState("");

  async function loadStatus() {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/api/admin/plugins/csai-webhooks", {
        headers: { Accept: "application/json" },
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        data?: { csai_webhooks?: CsaiWebhookStatusPayload };
      };
      if (!response.ok || !body.data?.csai_webhooks) {
        throw new Error(body.error || "Gagal memuat pengaturan Csai Webhooks.");
      }
      setData(body.data.csai_webhooks);
      setGraceMinutes(String(body.data.csai_webhooks.abandoned_grace_minutes));
    } catch (error) {
      setLoadError(
        error instanceof Error ? error.message : "Gagal memuat pengaturan Csai Webhooks.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialData) void loadStatus();
  }, [initialData]);

  async function handleSave(event: { preventDefault: () => void }) {
    event.preventDefault();
    setFormError("");
    setFormNotice("");
    setBusyAction("save");
    try {
      const payload = clearEndpoint
        ? { action: "save", webhook_url: null }
        : {
            action: "save",
            webhook_url: webhookUrl.trim() || undefined,
            webhook_secret: webhookSecret.trim() || undefined,
            abandoned_grace_minutes: Number.parseInt(graceMinutes, 10),
          };
      const response = await fetch("/api/admin/plugins/csai-webhooks", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        data?: { csai_webhooks?: CsaiWebhookStatusPayload };
      };
      if (!response.ok) {
        const msg = body.error || "Gagal menyimpan pengaturan webhook.";
        setFormError(msg);
        toast.error(msg);
        return;
      }
      if (body.data?.csai_webhooks) {
        setData(body.data.csai_webhooks);
        setGraceMinutes(String(body.data.csai_webhooks.abandoned_grace_minutes));
      }
      setWebhookUrl("");
      setWebhookSecret("");
      setShowSecret(false);
      setClearEndpoint(false);
      const okMsg = body.message || "Pengaturan Csai Webhooks tersimpan.";
      setFormNotice(okMsg);
      toast.success(okMsg);
    } catch {
      const msg = "Gagal terhubung ke server.";
      setFormError(msg);
      toast.error(msg);
    } finally {
      setBusyAction("");
    }
  }

  async function handleAction(action: "test" | "retry") {
    setFormError("");
    setFormNotice("");
    setBusyAction(action);
    try {
      const response = await fetch("/api/admin/plugins/csai-webhooks", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        data?: { csai_webhooks?: CsaiWebhookStatusPayload };
      };
      if (!response.ok) {
        const msg = body.error || "Permintaan gagal diproses.";
        setFormError(msg);
        toast.error(msg);
        return;
      }
      if (body.data?.csai_webhooks) setData(body.data.csai_webhooks);
      const msg = body.message || "Selesai.";
      setFormNotice(msg);
      toast.success(msg);
    } catch {
      const msg = "Gagal terhubung ke server.";
      setFormError(msg);
      toast.error(msg);
    } finally {
      setBusyAction("");
    }
  }

  if (loading) {
    return (
      <div aria-busy="true" aria-label="Memuat pengaturan Csai Webhooks" className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <DataState
        variant="error"
        title="Pengaturan Csai Webhooks belum dapat dimuat"
        description={loadError || "Pastikan plugin Csai Outbound Webhooks sudah aktif."}
        actionLabel="Coba lagi"
        onAction={() => void loadStatus()}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {/* KPI summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <KpiCard
          label="Status Koneksi"
          value={data.configured ? "Terkonfigurasi" : "Belum diatur"}
          valueClassName={
            data.configured
              ? "text-emerald-700 dark:text-emerald-400"
              : "text-muted-foreground"
          }
          note={`Grace abandoned: ${data.abandoned_grace_minutes} menit`}
        />
        <KpiCard
          label="Terkirim (24j)"
          value={String(data.summary.delivered_24h)}
          note={`Terakhir: ${formatWib(data.summary.last_delivered_at)}`}
        />
        <KpiCard
          label="Menunggu Retry"
          value={String(data.summary.pending_24h)}
          valueClassName={
            data.summary.pending_24h > 0 ? "text-amber-700 dark:text-amber-400" : undefined
          }
          note="Dicoba ulang otomatis tiap jam"
        />
        <KpiCard
          label="Gagal (24j)"
          value={String(data.summary.failed_24h)}
          valueClassName={
            data.summary.failed_24h > 0 ? "text-rose-700 dark:text-rose-400" : undefined
          }
          note="Batas jendela retry 24 jam"
        />
      </div>

      {/* Configuration form */}
      <Card className="gap-0 py-0">
        <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <CardTitle as="h3" className="text-sm font-semibold text-foreground md:text-base">
              Endpoint & Signing Secret
            </CardTitle>
            <CardDescription className="mt-0.5 text-xs">
              Hanya menerima URL HTTPS publik (host lokal/privat/metadata ditolak). Header: <code className="font-mono">X-AdsBook-Signature: sha256=HMAC(timestamp.body)</code>.
            </CardDescription>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ShieldCheck className="size-4" aria-hidden="true" />
            Secret write-only
          </span>
        </CardHeader>
        <CardContent className="p-4">
          <form onSubmit={handleSave} className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="csai-webhook-url" className="text-xs font-medium text-foreground">
                  URL Endpoint Webhook (HTTPS)
                </label>
                <Input
                  id="csai-webhook-url"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={webhookUrl}
                  onChange={(event) => setWebhookUrl(event.target.value)}
                  placeholder={data.webhook_url_masked || "https://hooks.csai.example/v1/adsbook"}
                  disabled={clearEndpoint}
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">
                  {data.configured
                    ? `Aktif saat ini: ${data.webhook_url_masked}. Kosongkan bila tidak ingin mengubah URL.`
                    : "Masukkan endpoint HTTPS publik penerima event dari Csai."}
                </p>
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <label htmlFor="csai-webhook-secret" className="text-xs font-medium text-foreground">
                  Signing Secret (minimal 16 karakter)
                </label>
                <div className="flex items-center gap-2">
                  <Input
                    id="csai-webhook-secret"
                    type={showSecret ? "text" : "password"}
                    autoComplete="new-password"
                    spellCheck={false}
                    value={webhookSecret}
                    onChange={(event) => setWebhookSecret(event.target.value)}
                    placeholder={data.configured ? "•••••••••••• (tersimpan)" : "Tempel signing secret"}
                    disabled={clearEndpoint}
                    className="min-w-0 flex-1 font-mono"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={showSecret ? "Sembunyikan secret" : "Tampilkan secret"}
                    aria-pressed={showSecret}
                    onClick={() => setShowSecret((prev) => !prev)}
                  >
                    {showSecret ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Secret tidak pernah ditampilkan kembali setelah disimpan. Kosongkan untuk mempertahankan secret lama.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2 border-t border-border pt-4">
              <label htmlFor="csai-grace-minutes" className="text-xs font-medium text-foreground">
                Grace Period Event <code className="font-mono">abandoned.captured</code> (15–30 menit)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="csai-grace-minutes"
                  type="number"
                  min={15}
                  max={30}
                  value={graceMinutes}
                  onChange={(event) => setGraceMinutes(event.target.value)}
                  disabled={clearEndpoint}
                  className="w-24 tabular-nums"
                />
                <div className="flex flex-wrap gap-1.5">
                  {GRACE_PRESETS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      variant={Number(graceMinutes) === preset ? "default" : "outline"}
                      disabled={clearEndpoint}
                      onClick={() => setGraceMinutes(String(preset))}
                    >
                      {preset} mnt
                    </Button>
                  ))}
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                Lead yang berubah menjadi order sebelum batas ini tidak akan pernah memicu <code className="font-mono">abandoned.captured</code>.
              </p>
            </div>

            {data.configured && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={clearEndpoint}
                  onChange={(event) => setClearEndpoint(event.target.checked)}
                  className="size-4 accent-foreground"
                />
                <span>Hapus konfigurasi endpoint & secret (hentikan pengiriman event sementara)</span>
              </label>
            )}

            {formError && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {formError}
              </p>
            )}
            {formNotice && (
              <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {formNotice}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!data.configured || busyAction !== ""}
                  onClick={() => void handleAction("test")}
                >
                  <Send aria-hidden="true" />
                  {busyAction === "test" ? "Menguji..." : "Tes Koneksi"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!data.configured || busyAction !== ""}
                  onClick={() => void handleAction("retry")}
                >
                  <RefreshCw className={cn(busyAction === "retry" && "animate-spin")} aria-hidden="true" />
                  {busyAction === "retry" ? "Mengirim..." : "Kirim Ulang Tertunda"}
                </Button>
              </div>
              <Button type="submit" disabled={busyAction !== ""}>
                {busyAction === "save" ? "Menyimpan..." : "Simpan Pengaturan"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Delivery log */}
      <Card className="gap-0 py-0">
        <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <CardTitle as="h3" className="text-sm font-semibold text-foreground md:text-base">
              Log Pengiriman Terbaru
            </CardTitle>
            <CardDescription className="mt-0.5 text-xs">
              20 pengiriman terakhir yang dicatat di tabel plugin (<code className="font-mono">unique_id</code> untuk deduplikasi di Csai).
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {data.recent_deliveries.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">
              Belum ada pengiriman event webhook.
            </p>
          ) : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="px-3 text-xs uppercase text-muted-foreground">Event</TableHead>
                      <TableHead className="px-3 text-xs uppercase text-muted-foreground">Delivery ID</TableHead>
                      <TableHead className="px-3 text-xs uppercase text-muted-foreground">Status</TableHead>
                      <TableHead className="px-3 text-right text-xs uppercase text-muted-foreground">Percobaan</TableHead>
                      <TableHead className="px-3 text-right text-xs uppercase text-muted-foreground">HTTP</TableHead>
                      <TableHead className="px-3 text-xs uppercase text-muted-foreground">Waktu</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.recent_deliveries.map((item) => {
                      const st = statusMeta(item.status);
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="px-3 font-mono text-xs font-medium text-foreground">
                            {item.event_type}
                          </TableCell>
                          <TableCell className="max-w-xs truncate px-3 font-mono text-xs text-muted-foreground" title={item.unique_id}>
                            {item.unique_id}
                          </TableCell>
                          <TableCell className="px-3 text-xs">
                            <span className={cn("font-medium", st.tone)}>{st.label}</span>
                            {item.last_error && (
                              <div className="max-w-xs truncate text-xs text-destructive" title={item.last_error}>
                                {item.last_error}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="px-3 text-right tabular-nums text-xs">
                            {item.attempts}
                          </TableCell>
                          <TableCell className="px-3 text-right font-mono tabular-nums text-xs">
                            {item.last_status_code ?? "—"}
                          </TableCell>
                          <TableCell className="px-3 text-xs text-muted-foreground">
                            {formatWib(item.delivered_at ?? item.created_at)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              <div className="divide-y divide-border md:hidden">
                {data.recent_deliveries.map((item) => {
                  const st = statusMeta(item.status);
                  return (
                    <div key={item.id} className="flex flex-col gap-1 px-4 py-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-foreground">{item.event_type}</span>
                        <span className={cn("font-medium", st.tone)}>{st.label}</span>
                      </div>
                      <div className="truncate font-mono text-muted-foreground">{item.unique_id}</div>
                      <div className="flex items-center justify-between gap-2 text-muted-foreground">
                        <span>{item.attempts}× · HTTP {item.last_status_code ?? "—"}</span>
                        <span>{formatWib(item.delivered_at ?? item.created_at)}</span>
                      </div>
                      {item.last_error && (
                        <p className="break-words text-destructive">{item.last_error}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
