import { useEffect, useMemo, useState, type SubmitEvent } from "react";
import { Globe, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import {
  CUSTOM_DOMAINS_MAX,
  normalizeCustomHostname,
  type CustomDomainMode,
  type CustomDomainRecord,
} from "../../lib/custom-domains";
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

const ENDPOINT = "/api/admin/settings/domains";
const NO_ROOT_LP = "none";

type LpOption = { id: string; slug: string; title: string; is_active: boolean };
type ApiAnswer = {
  data?: CustomDomainRecord[];
  landing_pages?: LpOption[];
  error?: string;
};

const MODE_ITEMS: Record<CustomDomainMode, string> = {
  lp_only: "LP Only (Anti-Spy — blokir katalog & admin)",
  full_store: "Full Store (tampilkan seluruh toko)",
};

async function send(method: string, body?: unknown): Promise<{ rows: CustomDomainRecord[]; landingPages: LpOption[] }> {
  const response = await fetch(ENDPOINT, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as ApiAnswer;
  if (!response.ok) throw new Error(answer.error || "Permintaan gagal. Coba lagi.");
  return { rows: answer.data ?? [], landingPages: answer.landing_pages ?? [] };
}

export default function CustomDomains() {
  const [rows, setRows] = useState<CustomDomainRecord[] | null>(null);
  const [landingPages, setLandingPages] = useState<LpOption[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [hostname, setHostname] = useState("");
  const [mode, setMode] = useState<CustomDomainMode>("lp_only");
  const [rootLpId, setRootLpId] = useState(NO_ROOT_LP);
  const [hostError, setHostError] = useState<string | null>(null);

  const [editing, setEditing] = useState<CustomDomainRecord | null>(null);
  const [editHostname, setEditHostname] = useState("");
  const [editMode, setEditMode] = useState<CustomDomainMode>("lp_only");
  const [editRootLpId, setEditRootLpId] = useState(NO_ROOT_LP);
  const { confirm, dialog } = useConfirm();

  const lpItems = useMemo(() => {
    const map: Record<string, string> = { [NO_ROOT_LP]: "404 di root / (hanya slug terikat)" };
    for (const lp of landingPages) {
      map[lp.id] = `/${lp.slug} — ${lp.title}${lp.is_active ? "" : " (Draft)"}`;
    }
    return map;
  }, [landingPages]);

  useEffect(() => {
    send("GET")
      .then((res) => {
        setRows(res.rows);
        setLandingPages(res.landingPages);
      })
      .catch((error: Error) => setLoadError(error.message));
  }, []);

  async function run(action: () => Promise<{ rows: CustomDomainRecord[]; landingPages: LpOption[] }>) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await action();
      setRows(res.rows);
      if (res.landingPages.length > 0 || landingPages.length === 0) setLandingPages(res.landingPages);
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
    const cleaned = normalizeCustomHostname(hostname);
    if (!cleaned) {
      setHostError("Masukkan domain valid, contoh: promo-otomotif.com");
      return;
    }
    setHostError(null);
    if (
      await run(() =>
        send("POST", {
          hostname: cleaned,
          mode,
          root_landing_page_id: rootLpId === NO_ROOT_LP ? null : rootLpId,
        }),
      )
    ) {
      setHostname("");
      setMode("lp_only");
      setRootLpId(NO_ROOT_LP);
    }
  }

  async function saveEdit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const cleaned = normalizeCustomHostname(editHostname);
    if (!cleaned) {
      setMessage("Masukkan domain valid, contoh: promo-otomotif.com");
      return;
    }
    if (
      await run(() =>
        send("PATCH", {
          id: editing.id,
          hostname: cleaned,
          mode: editMode,
          root_landing_page_id: editRootLpId === NO_ROOT_LP ? null : editRootLpId,
        }),
      )
    ) {
      setEditing(null);
    }
  }

  async function remove(row: CustomDomainRecord) {
    const ok = await confirm({
      title: `Hapus domain ${row.hostname}?`,
      description: "Landing page yang terikat ke domain ini akan kembali ke domain utama toko.",
      confirmLabel: "Hapus domain",
    });
    if (ok) await run(() => send("DELETE", { id: row.id }));
  }

  if (loadError) {
    return <DataState variant="error" title="Daftar custom domain gagal dimuat" description={loadError} />;
  }
  if (!rows) {
    return (
      <div role="status" aria-busy="true" className="space-y-4">
        <Skeleton className="h-56 rounded-lg" />
        <Skeleton className="h-44 rounded-lg" />
        <span className="sr-only">Memuat daftar custom domain.</span>
      </div>
    );
  }

  const full = rows.length >= CUSTOM_DOMAINS_MAX;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card">
        <div className="border-b border-border p-5 md:p-6">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <p className="text-sm font-semibold text-foreground">
              {rows.length}/{CUSTOM_DOMAINS_MAX} custom domain terdaftar
            </p>
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Pengaturan ini mengatur routing di dalam Worker. Pastikan domain sudah diarahkan ke Worker ini lewat
            Cloudflare Dashboard (Workers &amp; Pages → Settings → Domains &amp; Routes → Custom Domain, atau Cloudflare
            for SaaS). Setelah menambah domain, ikat landing page dari halaman edit Landing Page.
          </p>
        </div>

        {rows.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground md:p-6">
            Belum ada custom domain — tambahkan domain iklan pertama di bawah.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-3 p-4 md:px-6">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <p className="truncate font-mono text-sm font-semibold text-foreground">{row.hostname}</p>
                    <span
                      className={
                        row.mode === "lp_only"
                          ? "inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                          : "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                      }
                    >
                      {row.mode === "lp_only" ? "LP Only (Anti-Spy)" : "Full Store"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {row.landing_page_count} landing page terikat
                    {row.root_landing_page_slug ? ` · root / → /${row.root_landing_page_slug}` : " · root / → 404"}
                  </p>
                </div>
                <Switch
                  checked={row.is_active}
                  disabled={busy}
                  aria-label={`${row.is_active ? "Nonaktifkan" : "Aktifkan"} ${row.hostname}`}
                  onCheckedChange={(checked) =>
                    run(() => send("PATCH", { id: row.id, is_active: checked }))
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  disabled={busy}
                  aria-label={`Ubah ${row.hostname}`}
                  onClick={() => {
                    setEditing(row);
                    setEditHostname(row.hostname);
                    setEditMode(row.mode);
                    setEditRootLpId(row.root_landing_page_id ?? NO_ROOT_LP);
                  }}
                >
                  <Pencil aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-lg"
                  disabled={busy}
                  aria-label={`Hapus ${row.hostname}`}
                  onClick={() => remove(row)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {message && (
          <p role="alert" className="mx-5 mb-4 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive md:mx-6">
            {message}
          </p>
        )}
      </section>

      <form onSubmit={add} noValidate className="rounded-lg border border-border bg-card p-5 md:p-6">
        <p className="mb-4 text-sm font-semibold text-foreground">Tambah custom domain</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Hostname</span>
            <Input
              value={hostname}
              placeholder="promo-otomotif.com"
              aria-invalid={hostError ? true : undefined}
              className="font-mono"
              onChange={(event) => setHostname(event.target.value)}
            />
          </label>
          <div className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Mode isolasi</span>
            <Select value={mode} items={MODE_ITEMS} onValueChange={(value) => setMode((value as CustomDomainMode) ?? "lp_only")}>
              <SelectTrigger className="w-full" aria-label="Pilih mode isolasi domain">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(MODE_ITEMS).map(([val, text]) => (
                  <SelectItem key={val} value={val}>
                    {text}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Landing page root / (opsional)</span>
            <Select value={rootLpId} items={lpItems} onValueChange={(value) => setRootLpId(value ?? NO_ROOT_LP)}>
              <SelectTrigger className="w-full" aria-label="Pilih landing page root">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(lpItems).map(([val, text]) => (
                  <SelectItem key={val} value={val}>
                    {text}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-3">
          <p className={`text-xs ${hostError ? "text-destructive" : "text-muted-foreground"}`}>
            {hostError || "Domain utama tetap memakai 0 D1 read; perubahan domain aktif langsung setelah disimpan."}
          </p>
          <Button type="submit" disabled={busy || full}>
            <Plus aria-hidden="true" />
            Tambah domain
          </Button>
        </div>
      </form>

      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={saveEdit} noValidate className="space-y-4">
            <DialogHeader>
              <DialogTitle>Ubah custom domain</DialogTitle>
              <DialogDescription>Perubahan routing berlaku segera (edge cache hingga 120 detik).</DialogDescription>
            </DialogHeader>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Hostname</span>
              <Input
                value={editHostname}
                className="font-mono"
                onChange={(event) => setEditHostname(event.target.value)}
              />
            </label>
            <div className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Mode isolasi</span>
              <Select value={editMode} items={MODE_ITEMS} onValueChange={(value) => setEditMode((value as CustomDomainMode) ?? "lp_only")}>
                <SelectTrigger className="w-full" aria-label="Pilih mode isolasi domain">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(MODE_ITEMS).map(([val, text]) => (
                    <SelectItem key={val} value={val}>
                      {text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="block">
              <span className="mb-1.5 block text-xs font-medium text-muted-foreground">Landing page root / (opsional)</span>
              <Select value={editRootLpId} items={lpItems} onValueChange={(value) => setEditRootLpId(value ?? NO_ROOT_LP)}>
                <SelectTrigger className="w-full" aria-label="Pilih landing page root">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(lpItems).map(([val, text]) => (
                    <SelectItem key={val} value={val}>
                      {text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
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
