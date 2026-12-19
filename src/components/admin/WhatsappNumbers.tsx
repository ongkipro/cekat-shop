import { useEffect, useMemo, useState, type SubmitEvent } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  formatWhatsappDisplay,
  normalizeWhatsappPhone,
  WHATSAPP_DAILY_LIMIT_MAX,
  WHATSAPP_LABEL_MAX,
  WHATSAPP_NUMBERS_MAX,
  whatsappShareSummary,
  type AssignableCsOperator,
  type WhatsappNumber,
} from "../../lib/whatsapp-numbers";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { DataState } from "./dashboard-primitives";
import { useConfirm } from "./useConfirm";

const ENDPOINT = "/api/admin/whatsapp-numbers";
const PHONE_HINT = "Nomor Indonesia, contoh 081234567890 (0 = kuota harian tak terbatas).";
const NO_OPERATOR = "none";

type ApiAnswer = {
  data?: WhatsappNumber[];
  operators?: AssignableCsOperator[];
  error?: string;
};

async function send(method: string, body?: unknown): Promise<{ rows: WhatsappNumber[]; operators: AssignableCsOperator[] }> {
  const response = await fetch(ENDPOINT, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as ApiAnswer;
  if (!response.ok) throw new Error(answer.error || "Permintaan gagal. Coba lagi.");
  return { rows: answer.data ?? [], operators: answer.operators ?? [] };
}

/**
 * Pengaturan → Nomor WhatsApp (PRD A35, A48 REQ-283).
 * Manages up to 30 CS WhatsApp numbers, linked operator accounts, WIB daily
 * lead limits, and backup overflow flags.
 */
export default function WhatsappNumbers() {
  const [rows, setRows] = useState<WhatsappNumber[] | null>(null);
  const [operators, setOperators] = useState<AssignableCsOperator[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [label, setLabel] = useState("");
  const [phone, setPhone] = useState("");
  const [operatorId, setOperatorId] = useState(NO_OPERATOR);
  const [dailyLimit, setDailyLimit] = useState("0");
  const [isBackup, setIsBackup] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const [editing, setEditing] = useState<WhatsappNumber | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editOperatorId, setEditOperatorId] = useState(NO_OPERATOR);
  const [editDailyLimit, setEditDailyLimit] = useState("0");
  const [editIsBackup, setEditIsBackup] = useState(false);
  const { confirm, dialog } = useConfirm();

  const operatorItems = useMemo(() => {
    const map: Record<string, string> = { [NO_OPERATOR]: "Tanpa akun tertaut" };
    for (const op of operators) {
      map[String(op.id)] = `${op.username} (${op.role === "customer_service" ? "CS" : op.role})`;
    }
    return map;
  }, [operators]);

  useEffect(() => {
    send("GET")
      .then((res) => {
        setRows(res.rows);
        setOperators(res.operators);
      })
      .catch((error: Error) => setLoadError(error.message));
  }, []);

  async function run(action: () => Promise<{ rows: WhatsappNumber[]; operators: AssignableCsOperator[] }>) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await action();
      setRows(res.rows);
      if (res.operators.length > 0 || operators.length === 0) setOperators(res.operators);
      return true;
    } catch (error) {
      setMessage((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!normalizeWhatsappPhone(phone)) {
      setPhoneError(PHONE_HINT);
      return;
    }
    setPhoneError(null);
    const parsedLimit = Number.parseInt(dailyLimit || "0", 10);
    if (
      await run(() =>
        send("POST", {
          label,
          phone,
          admin_credential_id: operatorId === NO_OPERATOR ? null : Number(operatorId),
          daily_lead_limit: Number.isFinite(parsedLimit) ? parsedLimit : 0,
          is_backup: isBackup,
        }),
      )
    ) {
      setLabel("");
      setPhone("");
      setOperatorId(NO_OPERATOR);
      setDailyLimit("0");
      setIsBackup(false);
    }
  }

  async function saveEdit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    if (!normalizeWhatsappPhone(editPhone)) {
      setMessage(PHONE_HINT);
      return;
    }
    const parsedLimit = Number.parseInt(editDailyLimit || "0", 10);
    if (
      await run(() =>
        send("PATCH", {
          id: editing.id,
          label: editLabel,
          phone: editPhone,
          admin_credential_id: editOperatorId === NO_OPERATOR ? null : Number(editOperatorId),
          daily_lead_limit: Number.isFinite(parsedLimit) ? parsedLimit : 0,
          is_backup: editIsBackup,
        }),
      )
    ) {
      setEditing(null);
    }
  }

  async function remove(row: WhatsappNumber) {
    const ok = await confirm({
      title: "Hapus nomor WhatsApp?",
      description: `${formatWhatsappDisplay(row.phone)} tidak akan menerima order baru dari halaman terima kasih.`,
      confirmLabel: "Hapus nomor",
    });
    if (ok) await run(() => send("DELETE", { id: row.id }));
  }

  if (loadError) {
    return <DataState variant="error" title="Nomor WhatsApp gagal dimuat" description={loadError} />;
  }
  if (!rows) {
    return (
      <div role="status" aria-busy="true" className="space-y-4">
        <Skeleton className="h-56 rounded-lg" />
        <Skeleton className="h-44 rounded-lg" />
        <span className="sr-only">Memuat nomor WhatsApp.</span>
      </div>
    );
  }

  const active = rows.filter((row) => row.is_active).length;
  const full = rows.length >= WHATSAPP_NUMBERS_MAX;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card">
        <div className="border-b border-border p-5 md:p-6">
          <p className="text-sm font-semibold text-foreground">
            {whatsappShareSummary(active)} · {rows.length}/{WHATSAPP_NUMBERS_MAX} slot
          </p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Atur akun CS tertaut, kuota order harian WIB (0 = tak terbatas; lead tertinggal tidak memotong kuota),
            dan status nomor cadangan (backup) untuk menampung order saat kuota CS utama penuh. Delegasi per produk
            diatur di katalog atau formulir produk.
          </p>
        </div>

        {rows.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground md:p-6">Belum ada nomor — tambahkan nomor CS pertama.</p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const used = row.today_count ?? 0;
              const capped = row.daily_lead_limit > 0 && used >= row.daily_lead_limit;
              return (
                <li key={row.id} className="flex flex-wrap items-center gap-3 p-4 md:px-6">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {row.label || "Tanpa label"}
                      </p>
                      {row.is_backup && (
                        <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                          Backup
                        </span>
                      )}
                      {row.admin_username && (
                        <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                          Akun: {row.admin_username}
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-sm text-muted-foreground">{formatWhatsappDisplay(row.phone)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={
                        capped
                          ? "rounded-full border border-rose-500/30 bg-rose-500/15 px-2.5 py-0.5 font-medium tabular-nums text-rose-700 dark:text-rose-400"
                          : "rounded-full bg-muted px-2.5 py-0.5 font-medium tabular-nums text-muted-foreground"
                      }
                    >
                      Hari ini: {used}
                      {row.daily_lead_limit > 0 ? ` / ${row.daily_lead_limit}` : " (tak terbatas)"}
                    </span>
                    {!row.is_active && <span className="text-muted-foreground">Nonaktif</span>}
                  </div>
                  <Switch
                    checked={row.is_active}
                    disabled={busy}
                    aria-label={`${row.is_active ? "Nonaktifkan" : "Aktifkan"} ${formatWhatsappDisplay(row.phone)}`}
                    onCheckedChange={(checked) =>
                      run(() => send("PATCH", { id: row.id, is_active: checked }))
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    disabled={busy}
                    aria-label={`Ubah ${formatWhatsappDisplay(row.phone)}`}
                    onClick={() => {
                      setEditing(row);
                      setEditLabel(row.label);
                      setEditPhone(formatWhatsappDisplay(row.phone));
                      setEditOperatorId(
                        row.admin_credential_id ? String(row.admin_credential_id) : NO_OPERATOR,
                      );
                      setEditDailyLimit(String(row.daily_lead_limit ?? 0));
                      setEditIsBackup(Boolean(row.is_backup));
                    }}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-lg"
                    disabled={busy}
                    aria-label={`Hapus ${formatWhatsappDisplay(row.phone)}`}
                    onClick={() => remove(row)}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        {message && (
          <p role="alert" className="mx-5 mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive md:mx-6">
            {message}
          </p>
        )}
      </section>

      <form onSubmit={add} noValidate className="rounded-lg border border-border bg-card p-5 md:p-6">
        <p className="mb-4 text-sm font-semibold text-foreground">Tambah nomor</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Label (opsional)</span>
            <Input
              value={label}
              maxLength={WHATSAPP_LABEL_MAX}
              placeholder="Contoh: CS Rani"
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Nomor WhatsApp</span>
            <Input
              value={phone}
              inputMode="tel"
              autoComplete="tel"
              placeholder="081234567890"
              aria-invalid={phoneError ? true : undefined}
              aria-describedby="wa-phone-hint"
              className="font-mono"
              onChange={(event) => setPhone(event.target.value)}
            />
          </label>
          <div className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Akun CS tertaut</span>
            <Select
              value={operatorId}
              items={operatorItems}
              onValueChange={(value) => setOperatorId(value ?? NO_OPERATOR)}
            >
              <SelectTrigger className="w-full" aria-label="Pilih akun operator CS">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(operatorItems).map(([value, text]) => (
                  <SelectItem key={value} value={value}>
                    {text}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Kuota harian (WIB)</span>
            <Input
              type="number"
              inputMode="numeric"
              min="0"
              max={WHATSAPP_DAILY_LIMIT_MAX}
              step="1"
              value={dailyLimit}
              onChange={(event) => setDailyLimit(event.target.value)}
            />
          </label>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2.5 text-xs font-medium text-foreground">
            <Switch checked={isBackup} disabled={busy} onCheckedChange={setIsBackup} />
            <span>Nomor cadangan (backup, dipakai saat semua CS utama mencapai kuota harian)</span>
          </label>
          <Button type="submit" disabled={busy || full}>
            <Plus aria-hidden="true" />
            Tambah
          </Button>
        </div>
        <p id="wa-phone-hint" className={`mt-2 text-xs ${phoneError ? "text-destructive" : "text-muted-foreground"}`}>
          {full ? `Maksimal ${WHATSAPP_NUMBERS_MAX} nomor. Hapus satu nomor untuk menambah yang baru.` : phoneError || PHONE_HINT}
        </p>
      </form>

      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={saveEdit} noValidate className="space-y-4">
            <DialogHeader>
              <DialogTitle>Ubah nomor WhatsApp</DialogTitle>
              <DialogDescription>Perubahan langsung dipakai untuk order berikutnya.</DialogDescription>
            </DialogHeader>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Label (opsional)</span>
              <Input value={editLabel} maxLength={WHATSAPP_LABEL_MAX} onChange={(event) => setEditLabel(event.target.value)} />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Nomor WhatsApp</span>
              <Input
                value={editPhone}
                inputMode="tel"
                className="font-mono"
                onChange={(event) => setEditPhone(event.target.value)}
              />
            </label>
            <div className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Akun CS tertaut</span>
              <Select
                value={editOperatorId}
                items={operatorItems}
                onValueChange={(value) => setEditOperatorId(value ?? NO_OPERATOR)}
              >
                <SelectTrigger className="w-full" aria-label="Pilih akun operator CS">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(operatorItems).map(([value, text]) => (
                    <SelectItem key={value} value={value}>
                      {text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Kuota harian WIB (0 = tak terbatas)</span>
              <Input
                type="number"
                inputMode="numeric"
                min="0"
                max={WHATSAPP_DAILY_LIMIT_MAX}
                step="1"
                value={editDailyLimit}
                onChange={(event) => setEditDailyLimit(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-2.5 text-xs font-medium text-foreground">
              <Switch checked={editIsBackup} disabled={busy} onCheckedChange={setEditIsBackup} />
              <span>Jadikan nomor backup (overflow)</span>
            </label>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">Batal</Button>
              </DialogClose>
              <Button type="submit" disabled={busy}>Simpan</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {dialog}
    </div>
  );
}
