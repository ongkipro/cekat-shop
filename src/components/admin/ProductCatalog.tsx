import { useEffect, useMemo, useState } from "react";
import {
  Code2,
  ExternalLink,
  MoreHorizontal,
  Trash2,
  ChevronDown,
  Package,
  Pencil,
  Copy,
  Plus,
  Eye,
  Filter,
  Tags,
  Users,
} from "lucide-react";
import { catalogProductIdOrNull } from "../../lib/catalog-feed";
import { formatWhatsappDisplay } from "../../lib/whatsapp-numbers";
import { toast } from "sonner";
import { DataState, KpiCard } from "./dashboard-primitives";
import { SearchInput } from "@/components/admin/filter-bar";
import { FilterSelect } from "@/components/admin/filter-bar";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../ui/table";
import { Input } from "../ui/input";
import { Button, buttonVariants } from "../ui/button";
import { Badge } from "../ui/badge";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { EMBED_SNIPPET_VERSION, buildEmbedMarkup } from "../../lib/embed-markup";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

const EMBED_MODE_LABELS: Record<string, string> = {
  hybrid: "Hybrid · Otomatis menyesuaikan wilayah",
  full: "Full · Alamat & ongkir lengkap",
  middle: "Middle · Form singkat (Nama & HP)",
};

export type ProductVariant = {
  id: number | string;
  sku: string;
  title: string;
  price: number;
  stock: number;
  /** False: hidden from the storefront (migration 0080). */
  is_active?: boolean | number;
};

export type ProductCsOption = {
  id: number;
  label: string;
  phone: string;
  is_active: boolean;
  daily_lead_limit: number;
  is_backup: boolean;
  admin_username: string | null;
};

export type Product = {
  id: number | string;
  title: string;
  slug: string;
  category: string | null;
  image_url: string | null;
  is_active: number | boolean;
  cs_whatsapp_ids?: number[];
  variants: ProductVariant[];
};

type FormMode = "middle" | "full" | "hybrid";
type EmbedConfig = {
  variants: Array<{
    id: number | string;
    content_id: string;
    label: string;
  }>;
  selected_variant: {
    id: number | string;
    content_id: string;
  };
};

const FORM_PATHS: Record<FormMode, string> = {
  middle: "/middle-form",
  full: "/full-form",
  hybrid: "/hybrid-form",
};

function formatIDR(amount: number): string {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(amount);
}

const isShown = (variant: ProductVariant) =>
  variant.is_active !== false && variant.is_active !== 0;

/** What the storefront shows for the product: hidden variants are not priced. */
function getProductPriceRange(variants: ProductVariant[]): string | null {
  if (!variants || variants.length === 0) return null;
  const prices = variants.filter(isShown).map((v) => Number(v.price)).filter((p) => p > 0);
  if (prices.length === 0) return null;
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  if (min === max) {
    return formatIDR(min);
  }
  return `${formatIDR(min)} - ${formatIDR(max)}`;
}

function csOptionLabel(option: ProductCsOption): string {
  return option.label.trim() || formatWhatsappDisplay(option.phone);
}

function ProductActions({
  product,
  onDelete,
  onEmbed,
  onAssignCs,
  onCopyId,
  fullWidth = false,
}: {
  product: Product;
  onDelete: (product: Product) => void;
  onEmbed: (product: Product) => void;
  onAssignCs: (product: Product) => void;
  onCopyId: (id: string | number) => void;
  fullWidth?: boolean;
}) {
  const editUrl = `/admin/products/edit?id=${encodeURIComponent(String(product.id))}`;
  const storefrontUrl = `/produk/${product.slug}`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size={fullWidth ? "default" : "icon-lg"}
          className={fullWidth ? "w-full justify-between" : ""}
          aria-label={`Aksi produk ${product.title}`}
        >
          {fullWidth ? "Kelola produk" : null}
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem asChild>
          <a href={editUrl} className="flex items-center gap-2">
            <Pencil className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>Edit produk</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={storefrontUrl} target="_blank" rel="noreferrer" className="flex items-center gap-2">
            <Eye className="size-4 text-muted-foreground" aria-hidden="true" />
            <span>Lihat di storefront</span>
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAssignCs(product)} className="flex items-center gap-2">
          <Users className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>Atur delegasi CS</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onEmbed(product)} className="flex items-center gap-2">
          <Code2 className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span>Embed checkout form</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onCopyId(product.id)} className="flex items-center gap-2">
          <Copy className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>Salin Content ID</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => onDelete(product)}
          className="flex items-center gap-2"
        >
          <Trash2 className="size-4" aria-hidden="true" />
          <span>Hapus produk</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ProductCatalog({
  initialProducts,
  initialCsOptions,
}: {
  initialProducts?: Product[];
  initialCsOptions?: ProductCsOption[];
}) {
  const [products, setProducts] = useState<Product[]>(initialProducts || []);
  const [csOptions, setCsOptions] = useState<ProductCsOption[]>(initialCsOptions || []);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "draft">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [csFilter, setCsFilter] = useState<string>("all");
  const [loading, setLoading] = useState(initialProducts ? false : true);
  const [error, setError] = useState("");
  const [isDesktop, setIsDesktop] = useState(false);
  const [requestVersion, setRequestVersion] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [csTarget, setCsTarget] = useState<Product | null>(null);
  const [csDraftIds, setCsDraftIds] = useState<number[]>([]);
  const [savingCs, setSavingCs] = useState(false);
  const [togglingProductIds, setTogglingProductIds] = useState<Set<string>>(
    () => new Set()
  );
  const [embedTarget, setEmbedTarget] = useState<Product | null>(null);
  const [embedConfig, setEmbedConfig] = useState<EmbedConfig | null>(null);
  const [embedMode, setEmbedMode] = useState<FormMode>("hybrid");
  const [embedVariantId, setEmbedVariantId] = useState("");
  const [embedLoading, setEmbedLoading] = useState(false);
  const [embedError, setEmbedError] = useState("");

  useEffect(() => {
    setError("");
    const controller = new AbortController();
    const media = window.matchMedia("(min-width: 1024px)");
    const updateViewport = () => setIsDesktop(media.matches);
    updateViewport();
    media.addEventListener("change", updateViewport);

    const load = async () => {
      try {
        // lazy: the newest 200 (the API's ceiling) with no paging. The old
        // default of 50 silently hid every older product from the catalogue
        // and from the landing-page picker. Upgrade path: cursor paging with
        // server-side search, once a store actually nears 200.
        const response = await fetch("/api/admin/products?limit=200&cs_options=1", {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success)
          throw new Error(payload.error || "Daftar produk gagal dimuat.");
        setProducts(Array.isArray(payload.data) ? payload.data : []);
        if (Array.isArray(payload.cs_whatsapp_options)) {
          setCsOptions(payload.cs_whatsapp_options as ProductCsOption[]);
        }
      } catch (reason) {
        if (!(reason instanceof Error && reason.name === "AbortError")) {
          setError(
            reason instanceof Error
              ? reason.message
              : "Daftar produk gagal dimuat."
          );
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void load();

    return () => {
      media.removeEventListener("change", updateViewport);
      controller.abort();
    };
  }, [requestVersion]);

  useEffect(() => {
    if (!embedTarget) {
      setEmbedConfig(null);
      setEmbedError("");
      return;
    }

    const controller = new AbortController();
    setEmbedLoading(true);
    setEmbedError("");
    setEmbedConfig(null);
    setEmbedMode("hybrid");

    void fetch(
      `/api/form-config?product_id=${encodeURIComponent(String(embedTarget.id))}&form=hybrid`,
      {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      }
    )
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.success) {
          throw new Error(
            payload.error || "Konfigurasi form produk belum tersedia."
          );
        }
        const config = payload as EmbedConfig & { success: true };
        setEmbedConfig(config);
        setEmbedVariantId(String(config.selected_variant.id));
      })
      .catch((reason) => {
        if (!(reason instanceof Error && reason.name === "AbortError")) {
          setEmbedError(
            reason instanceof Error
              ? reason.message
              : "Konfigurasi form produk belum tersedia."
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setEmbedLoading(false);
      });

    return () => controller.abort();
  }, [embedTarget]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.category) set.add(p.category);
    });
    return Array.from(set).sort();
  }, [products]);

  const csById = useMemo(
    () => new Map(csOptions.map((option) => [option.id, option])),
    [csOptions],
  );

  const openCsDialog = (product: Product) => {
    setCsTarget(product);
    setCsDraftIds(Array.isArray(product.cs_whatsapp_ids) ? [...product.cs_whatsapp_ids] : []);
  };

  const toggleDraftCs = (waId: number, checked: boolean) => {
    setCsDraftIds((current) =>
      checked
        ? current.includes(waId)
          ? current
          : [...current, waId]
        : current.filter((id) => id !== waId),
    );
  };

  const saveCsDelegation = async () => {
    if (!csTarget || savingCs) return;
    setSavingCs(true);
    try {
      const response = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id: csTarget.id,
          cs_whatsapp_ids: csDraftIds,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: Product;
      };
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || "Delegasi CS produk gagal diperbarui.");
      }
      const updatedProduct = payload.data;
      setProducts((current) =>
        current.map((item) =>
          String(item.id) === String(csTarget.id) ? updatedProduct : item,
        ),
      );
      toast.success(payload.message || "Delegasi CS produk diperbarui.");
      setCsTarget(null);
    } catch (reason) {
      toast.error(
        reason instanceof Error
          ? reason.message
          : "Delegasi CS produk gagal diperbarui.",
      );
    } finally {
      setSavingCs(false);
    }
  };

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();

    return products.filter((product) => {
      const assignedIds = product.cs_whatsapp_ids ?? [];
      const assignedLabels = assignedIds
        .map((id) => csById.get(id))
        .filter((opt): opt is ProductCsOption => Boolean(opt))
        .map((opt) => `${opt.label} ${opt.phone} ${opt.admin_username ?? ""}`);

      const matchesQuery =
        !normalized ||
        [
          product.id,
          catalogProductIdOrNull(product.id) ?? "",
          product.title,
          product.slug,
          product.category,
          ...assignedLabels,
        ]
          .join(" ")
          .toLowerCase()
          .includes(normalized);

      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "active" && Boolean(product.is_active)) ||
        (statusFilter === "draft" && !Boolean(product.is_active));

      const matchesCategory =
        categoryFilter === "all" || product.category === categoryFilter;

      const matchesCs =
        csFilter === "all" ||
        (csFilter === "global" && assignedIds.length === 0) ||
        assignedIds.includes(Number(csFilter));

      return matchesQuery && matchesStatus && matchesCategory && matchesCs;
    });
  }, [products, query, statusFilter, categoryFilter, csFilter, csById]);

  const itemsPerPage = 20;
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [query, statusFilter, categoryFilter, csFilter]);

  const totalPages = Math.ceil(filtered.length / itemsPerPage);
  const paginated = useMemo(() => {
    const start = (page - 1) * itemsPerPage;
    return filtered.slice(start, start + itemsPerPage);
  }, [filtered, page]);
  const { activeCount, variantCount, categoryCount } = useMemo(
    () => ({
      activeCount: products.filter((product) => Boolean(product.is_active)).length,
      variantCount: products.reduce(
        (total, product) => total + (product.variants?.length || 0),
        0
      ),
      categoryCount: categories.length,
    }),
    [products, categories]
  );

  const deleteProduct = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const response = await fetch(
        `/api/admin/products?id=${encodeURIComponent(String(deleteTarget.id))}`,
        { method: "DELETE", headers: { Accept: "application/json" } }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) {
        throw new Error(payload.error || "Produk gagal dihapus.");
      }
      setProducts((current) =>
        current.filter((product) => product.id !== deleteTarget.id)
      );
      toast.success(payload.message || "Produk berhasil dihapus.");
      setDeleteTarget(null);
    } catch (reason) {
      toast.error(
        reason instanceof Error ? reason.message : "Produk gagal dihapus."
      );
    } finally {
      setDeleting(false);
    }
  };

  const toggleProductStatus = async (
    product: Product,
    nextActive: boolean
  ) => {
    const productKey = String(product.id);
    if (togglingProductIds.has(productKey)) return;

    const previousActive = Boolean(product.is_active);
    setTogglingProductIds((current) => new Set(current).add(productKey));
    setProducts((current) =>
      current.map((item) =>
        String(item.id) === productKey
          ? { ...item, is_active: nextActive }
          : item
      )
    );

    try {
      const response = await fetch("/api/admin/products", {
        method: "PATCH",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: product.id, is_active: nextActive }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        success?: boolean;
        error?: string;
        message?: string;
        data?: Product;
      };
      if (!response.ok || !payload.success || !payload.data) {
        throw new Error(payload.error || "Status produk gagal diperbarui.");
      }

      const updatedProduct = payload.data;
      setProducts((current) =>
        current.map((item) =>
          String(item.id) === productKey ? updatedProduct : item
        )
      );
      toast.success(
        payload.message ||
          (nextActive ? "Produk berhasil diaktifkan." : "Produk dijadikan draft.")
      );
    } catch (reason) {
      setProducts((current) =>
        current.map((item) =>
          String(item.id) === productKey
            ? { ...item, is_active: previousActive }
            : item
        )
      );
      toast.error(
        reason instanceof Error
          ? reason.message
          : "Status produk gagal diperbarui."
      );
    } finally {
      setTogglingProductIds((current) => {
        const next = new Set(current);
        next.delete(productKey);
        return next;
      });
    }
  };

  const embedOrigin =
    typeof window === "undefined" ? "" : window.location.origin;
  const selectedVariant = embedVariantId || undefined;
  const buildIntegrationUrl = (path: string, includeMode = false) => {
    if (!embedTarget || !embedOrigin) return "";
    const params = new URLSearchParams({
      ...(includeMode ? { mode: embedMode } : {}),
      product_id: String(embedTarget.id),
    });
    if (selectedVariant) params.set("variant_id", selectedVariant);
    return `${embedOrigin}${path}?${params.toString()}`;
  };
  const standaloneUrl = buildIntegrationUrl(FORM_PATHS[embedMode]);
  const embedUrl = buildIntegrationUrl("/embed/form", true);
  const embedId = `adsbook-order-form-${String(embedTarget?.id || "").replace(/[^a-z0-9_-]/gi, "-")}`;
  const embedMarkup = embedUrl
    ? buildEmbedMarkup({
        origin: embedOrigin,
        embedUrl,
        elementId: embedId,
        title: `Form pemesanan ${embedTarget?.title || "produk"}`,
        productId: String(embedTarget?.id || ""),
        variantId: selectedVariant,
        mode: embedMode,
      })
    : null;
  const iframeHtml = embedMarkup?.plainIframe || "";
  const widgetHtml = embedMarkup?.widget || "";

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} disalin.`);
    } catch {
      toast.error(`${label} gagal disalin. Izinkan akses clipboard browser.`);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-lg" />
          ))}
        </div>
        <Skeleton className="h-96 rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <DataState
        variant="error"
        title="Daftar produk gagal dimuat"
        description={error}
        actionLabel="Coba lagi"
        onAction={() => {
          setLoading(true);
          setRequestVersion((current) => current + 1);
        }}
      />
    );
  }

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Volum KPI Row */}
      <section
        className="grid grid-cols-2 gap-3 sm:grid-cols-4"
        aria-label="Ringkasan katalog produk"
      >
        <KpiCard
          label="Total Produk"
          value={products.length.toLocaleString("id-ID")}
          note="Produk terdaftar di katalog"
        />
        <KpiCard
          label="Produk Aktif"
          value={activeCount.toLocaleString("id-ID")}
          note={`${products.length ? Math.round((activeCount / products.length) * 100) : 0}% aktif di storefront`}
          valueClassName="text-emerald-700 dark:text-emerald-400"
        />
        <KpiCard
          label="Total Varian"
          value={variantCount.toLocaleString("id-ID")}
          note="Varian harga & opsi"
        />
        <KpiCard
          label="Kategori"
          value={categoryCount.toLocaleString("id-ID")}
          note="Kategori unik produk"
        />
      </section>

      {/* Main Catalog Container */}
      <section className="overflow-hidden rounded-lg border border-border bg-card">
        {/* Controls Header: Search, Filters, Stats */}
        <div className="flex flex-col gap-3 border-b border-border p-4 lg:flex-row lg:items-center lg:justify-between lg:p-5">
          <SearchInput className="flex-1" value={query} onValueChange={setQuery} placeholder="Cari nama produk, ID, slug, atau kategori..." aria-label="Cari produk" />

          <div className="flex flex-wrap items-center gap-2">
            {/* Filter Status Pills */}
            <div className="inline-flex rounded-lg border border-border bg-muted/60 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setStatusFilter("all")}
                aria-pressed={statusFilter === "all"}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1 transition-colors ${
                  statusFilter === "all"
                    ? "bg-card font-semibold text-foreground ring-1 ring-border"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Semua
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                  {products.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("active")}
                aria-pressed={statusFilter === "active"}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1 transition-colors ${
                  statusFilter === "active"
                    ? "bg-card font-semibold text-emerald-700 ring-1 ring-border dark:text-emerald-400"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Aktif
                <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-xs tabular-nums text-emerald-700 dark:text-emerald-400">
                  {activeCount}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter("draft")}
                aria-pressed={statusFilter === "draft"}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1 transition-colors ${
                  statusFilter === "draft"
                    ? "bg-card font-semibold text-foreground ring-1 ring-border"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Draft
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                  {products.length - activeCount}
                </span>
              </button>
            </div>

            {/* Filter Category Select */}
            {categories.length > 0 && (
              <div className="relative">
                <div className="w-full sm:w-48">
                  <FilterSelect
                    id="product-category-filter"
                    ariaLabel="Filter kategori produk"
                    icon={Tags}
                    value={categoryFilter}
                    onValueChange={setCategoryFilter}
                    options={[{ value: "all", label: "Semua kategori" }, ...categories.map((category) => ({ value: category, label: category }))]}
                  />
                </div>
              </div>
            )}

            {/* Filter CS Select */}
            {csOptions.length > 0 && (
              <div className="relative">
                <div className="w-full sm:w-48">
                  <FilterSelect
                    id="product-cs-filter"
                    ariaLabel="Filter delegasi CS produk"
                    icon={Users}
                    value={csFilter}
                    onValueChange={setCsFilter}
                    options={[
                      { value: "all", label: "Semua CS" },
                      { value: "global", label: "Rotasi global" },
                      ...csOptions.map((option) => ({
                        value: String(option.id),
                        label: csOptionLabel(option),
                      })),
                    ]}
                  />
                </div>
              </div>
            )}

            {/* The page header owns "Tambah produk"; a second one here was the same link twice. */}
          </div>
        </div>

        {/* Results Counter Bar */}
        <div className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2.5 text-xs font-medium text-muted-foreground lg:px-5">
          <span>
            Menampilkan <strong className="font-semibold text-foreground">{filtered.length}</strong> dari <strong className="font-semibold text-foreground">{products.length}</strong> produk
            {products.length >= 200 && " (200 terbaru — produk lebih lama tidak tampil di sini)"}
          </span>
          {(query || statusFilter !== "all" || categoryFilter !== "all" || csFilter !== "all") && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setStatusFilter("all");
                setCategoryFilter("all");
                setCsFilter("all");
              }}
              className="text-xs font-semibold text-foreground underline underline-offset-2"
            >
              Reset filter
            </button>
          )}
        </div>

        {/* Empty State / Content */}
        {products.length === 0 ? (
          <div className="p-10 text-center">
            <Package className="mx-auto size-6 text-muted-foreground" />
            <h3 className="mt-3 text-base font-semibold text-foreground">Belum ada produk</h3>
            <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
              Katalog produk Anda masih kosong. Tambahkan produk pertama untuk mulai berjualan.
            </p>
            <a
              href="/admin/products/new"
              className={buttonVariants({ variant: "default", className: "mt-4" })}
            >
              <Plus className="size-4" />
              Tambah produk pertama
            </a>
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <Filter className="mx-auto size-6 text-muted-foreground" />
            <h3 className="mt-3 text-base font-semibold text-foreground">Produk tidak ditemukan</h3>
            <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
              Tidak ada produk yang cocok dengan pencarian atau filter yang dipilih.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setQuery("");
                setStatusFilter("all");
                setCategoryFilter("all");
                setCsFilter("all");
              }}
              className="mt-4"
            >
              Reset filter pencarian
            </Button>
          </div>
        ) : !isDesktop ? (
          <div className="grid grid-cols-1 gap-3 p-4 lg:hidden" aria-label="Daftar produk mobile">
            {paginated.map((product) => {
              const priceRange = getProductPriceRange(product.variants);

              return (
                <article
                  key={product.id}
                  className="rounded-lg border border-border bg-card p-4"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
                      {product.image_url ? (
                        <img
                          src={product.image_url}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="size-full object-cover"
                        />
                      ) : (
                        <Package className="size-6 text-muted-foreground" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="line-clamp-2 break-words text-sm font-semibold text-foreground">
                            <a
                              href={`/admin/products/edit?id=${encodeURIComponent(String(product.id))}`}
                              className="hover:underline"
                            >
                              {product.title}
                            </a>
                          </h3>
                          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                            /{product.slug}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Badge
                            variant={product.is_active ? "default" : "secondary"}
                            className={
                              product.is_active
                                ? "bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400 font-semibold text-xs"
                                : "bg-muted text-muted-foreground hover:bg-muted font-semibold text-xs"
                            }
                          >
                            {product.is_active ? "Aktif" : "Draft"}
                          </Badge>
                          <Switch
                            size="sm"
                            checked={Boolean(product.is_active)}
                            disabled={togglingProductIds.has(String(product.id))}
                            onCheckedChange={(checked) =>
                              void toggleProductStatus(product, checked)
                            }
                            aria-label={`${Boolean(product.is_active) ? "Nonaktifkan" : "Aktifkan"} ${product.title}`}
                            title={
                              Boolean(product.is_active)
                                ? "Jadikan draft"
                                : "Aktifkan produk"
                            }
                          />
                        </div>
                      </div>

                      {product.category && (
                        <div className="mt-1.5">
                          <Badge variant="outline" className="px-2 py-0 text-xs font-normal text-muted-foreground">
                            {product.category}
                          </Badge>
                        </div>
                      )}
                    </div>
                  </div>

                  <dl className="mt-3.5 grid grid-cols-3 gap-2 rounded-md bg-muted/50 p-2.5 text-xs">
                    <div>
                      <dt className="text-xs font-medium uppercase text-muted-foreground">Content ID</dt>
                      <dd className="mt-0.5 truncate font-mono text-xs font-semibold text-foreground">
                        {catalogProductIdOrNull(product.id) ?? "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase text-muted-foreground">Harga</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {priceRange || "-"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase text-muted-foreground">Varian</dt>
                      <dd className="mt-0.5 text-xs font-semibold text-foreground">
                        {product.variants?.length || 0} opsi
                        {product.variants?.some((variant) => !isShown(variant)) && (
                          <span className="block font-normal text-slate-500">
                            {product.variants.filter((variant) => !isShown(variant)).length} disembunyikan
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>

                  {/* Mobile Delegasi CS row */}
                  {(() => {
                    const assigned = (product.cs_whatsapp_ids ?? [])
                      .map((id) => csById.get(id))
                      .filter((opt): opt is ProductCsOption => Boolean(opt));
                    return (
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium uppercase text-muted-foreground">Delegasi CS</p>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {assigned.length === 0 ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                                Rotasi global
                              </span>
                            ) : (
                              assigned.map((opt) => (
                                <span
                                  key={opt.id}
                                  className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                                >
                                  {csOptionLabel(opt)}
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openCsDialog(product)}
                          aria-label={`Ubah delegasi CS ${product.title}`}
                        >
                          Ubah CS
                        </Button>
                      </div>
                    );
                  })()}

                  <div className="mt-3 flex gap-2">
                    <ProductActions
                      product={product}
                      onDelete={setDeleteTarget}
                      onEmbed={setEmbedTarget}
                      onAssignCs={openCsDialog}
                      onCopyId={(id) => void copyText(String(id), "Content ID")}
                      fullWidth
                    />
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          /* Desktop Product Table */
          <div className="hidden overflow-x-auto lg:block" aria-label="Tabel produk desktop">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[320px] py-3 pl-5 pr-4">Produk</TableHead>
                  <TableHead className="w-[150px] px-4 py-3">Harga</TableHead>
                  <TableHead className="w-[130px] px-4 py-3">Content ID</TableHead>
                  <TableHead className="w-[210px] px-4 py-3">Delegasi CS</TableHead>
                  <TableHead className="w-[90px] px-4 py-3">Varian</TableHead>
                  <TableHead className="w-[110px] px-4 py-3">Status</TableHead>
                  <TableHead className="w-[80px] py-3 pl-4 pr-5 text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginated.map((product) => {
                  const priceRange = getProductPriceRange(product.variants);

                  return (
                    <TableRow key={product.id}>
                      {/* Product details cell with thumbnail */}
                      <TableCell className="py-3.5 pl-5 pr-4">
                        <div className="flex items-center gap-3">
                          <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
                            {product.image_url ? (
                              <img
                                src={product.image_url}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="size-full object-cover"
                              />
                            ) : (
                              <Package className="size-5 text-muted-foreground" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <a
                                href={`/admin/products/edit?id=${encodeURIComponent(String(product.id))}`}
                                className="text-sm font-semibold text-foreground hover:underline"
                              >
                                {product.title}
                              </a>
                            </div>
                            <div className="mt-0.5 flex items-center gap-2">
                              <span className="font-mono text-xs text-muted-foreground">
                                /{product.slug}
                              </span>
                              {product.category && (
                                <>
                                  <span className="text-muted-foreground/40">•</span>
                                  <span className="text-xs font-medium text-muted-foreground">
                                    {product.category}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </TableCell>

                      {/* Price range */}
                      <TableCell className="px-4 py-3.5">
                        <span className="text-sm font-semibold tabular-nums text-foreground">
                          {priceRange || <span className="text-xs font-normal text-muted-foreground">Belum set</span>}
                        </span>
                      </TableCell>

                      {/* Content ID */}
                      <TableCell className="px-4 py-3.5">
                        <button
                          type="button"
                          onClick={() =>
                            void copyText(
                              catalogProductIdOrNull(product.id) ?? String(product.id),
                              "Product / Content ID",
                            )
                          }
                          className="group inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-accent"
                          title="Klik untuk menyalin Content ID"
                        >
                          <span className="font-mono text-xs font-semibold text-foreground">
                            {catalogProductIdOrNull(product.id) ?? "—"}
                          </span>
                          <Copy className="size-3 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                        </button>
                      </TableCell>

                      {/* CS Delegation */}
                      <TableCell className="whitespace-normal px-4 py-3.5">
                        {(() => {
                          const assigned = (product.cs_whatsapp_ids ?? [])
                            .map((id) => csById.get(id))
                            .filter((opt): opt is ProductCsOption => Boolean(opt));
                          const visible = assigned.slice(0, 2);
                          const overflow = assigned.length - visible.length;
                          return (
                            <button
                              type="button"
                              onClick={() => openCsDialog(product)}
                              className="group flex w-full items-center justify-between gap-2 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors hover:border-border hover:bg-accent/60"
                              aria-label={`Ubah delegasi CS ${product.title}`}
                              title="Klik untuk mengubah delegasi CS produk ini"
                            >
                              <span className="flex min-w-0 flex-wrap items-center gap-1">
                                {assigned.length === 0 ? (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                                    Rotasi global
                                  </span>
                                ) : (
                                  <>
                                    {visible.map((opt) => (
                                      <span
                                        key={opt.id}
                                        className="inline-flex max-w-[140px] items-center truncate rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400"
                                      >
                                        {csOptionLabel(opt)}
                                      </span>
                                    ))}
                                    {overflow > 0 && (
                                      <span className="inline-flex items-center rounded-full border border-border bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                                        +{overflow}
                                      </span>
                                    )}
                                  </>
                                )}
                              </span>
                              <Pencil className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
                            </button>
                          );
                        })()}
                      </TableCell>

                      {/* Variant count */}
                      <TableCell className="px-4 py-3.5 text-xs font-semibold tabular-nums text-foreground">
                        {product.variants?.length || 0} varian
                        {product.variants?.some((variant) => !isShown(variant)) && (
                          <span className="block font-normal text-slate-500">
                            {product.variants.filter((variant) => !isShown(variant)).length} disembunyikan
                          </span>
                        )}
                      </TableCell>

                      {/* Status */}
                      <TableCell className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <Badge
                            variant={product.is_active ? "default" : "secondary"}
                            className={
                              product.is_active
                                ? "gap-1 bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400 font-semibold text-xs"
                                : "bg-muted text-muted-foreground hover:bg-muted font-semibold text-xs"
                            }
                          >
                            {product.is_active && (
                              <span className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                            )}
                            {product.is_active ? "Aktif" : "Draft"}
                          </Badge>
                          <Switch
                            size="sm"
                            checked={Boolean(product.is_active)}
                            disabled={togglingProductIds.has(String(product.id))}
                            onCheckedChange={(checked) =>
                              void toggleProductStatus(product, checked)
                            }
                            aria-label={`${Boolean(product.is_active) ? "Nonaktifkan" : "Aktifkan"} ${product.title}`}
                            title={
                              Boolean(product.is_active)
                                ? "Jadikan draft"
                                : "Aktifkan produk"
                            }
                          />
                        </div>
                      </TableCell>

                      {/* Actions */}
                      <TableCell className="py-3.5 pl-4 pr-5 text-right">
                        <ProductActions
                          product={product}
                          onDelete={setDeleteTarget}
                          onEmbed={setEmbedTarget}
                          onAssignCs={openCsDialog}
                          onCopyId={(id) => void copyText(String(id), "Content ID")}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
        {totalPages > 1 && (
          <div className="flex flex-col items-center justify-between gap-3 border-t border-border bg-muted/40 px-5 py-3.5 sm:flex-row">
            <p className="text-xs font-medium text-muted-foreground">
              Menampilkan <span className="font-semibold text-foreground">{(page - 1) * itemsPerPage + 1}</span>–
              <span className="font-semibold text-foreground">{Math.min(page * itemsPerPage, filtered.length)}</span> dari{" "}
              <span className="font-semibold text-foreground">{filtered.length}</span> produk
            </p>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Sebelumnya
              </Button>
              <div className="flex items-center gap-1 px-2 text-xs font-semibold text-foreground">
                Halaman {page} dari {totalPages}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Selanjutnya
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* Embed Dialog */}
      <Dialog
        open={Boolean(embedTarget)}
        onOpenChange={(open) => {
          if (!open) setEmbedTarget(null);
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Code2 className="size-5 text-emerald-600" />
              <span>Embed Checkout Form - {embedTarget?.title}</span>
            </DialogTitle>
            <DialogDescription>
              Pilih alur dan varian awal. Snippet embed selalu menggunakan ID produk dan varian canonical dari AdsBookCMS.
            </DialogDescription>
          </DialogHeader>

          {embedLoading ? (
            <Skeleton className="h-48 rounded-xl bg-slate-100" />
          ) : embedError ? (
            <section
              className="rounded-xl border border-amber-200 bg-amber-50 p-4"
              role="alert"
            >
              <p className="text-sm font-semibold text-slate-950">
                Form belum dapat di-embed
              </p>
              <p className="mt-1 text-xs leading-5 text-amber-900">
                {embedError}
              </p>
            </section>
          ) : embedConfig ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Mode Form Checkout
                  </span>
                  <Select
                    items={EMBED_MODE_LABELS}
                    value={embedMode}
                    onValueChange={(value) => value && setEmbedMode(value as FormMode)}
                  >
                    <SelectTrigger aria-label="Mode form" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(EMBED_MODE_LABELS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>{label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Varian Awal (Default)
                  </span>
                  <Select
                    items={Object.fromEntries(embedConfig.variants.map((variant) => [String(variant.id), variant.label]))}
                    value={embedVariantId}
                    onValueChange={(value) => value && setEmbedVariantId(String(value))}
                  >
                    <SelectTrigger aria-label="Varian awal" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {embedConfig.variants.map((variant) => (
                        <SelectItem key={String(variant.id)} value={String(variant.id)}>
                          {variant.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              </div>

              {/* Recommended Widget Code */}
              <section className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-emerald-950">
                      AdsBookCMS Widget Snippet
                    </h3>
                    <Badge variant="default" className="bg-emerald-700 text-white font-semibold text-xs uppercase">
                      Direkomendasikan
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="gap-1.5 bg-emerald-700 text-white hover:bg-emerald-800"
                    onClick={() => void copyText(widgetHtml, "AdsBookCMS Widget")}
                  >
                    <Copy className="size-3.5" />
                    Salin Snippet
                  </Button>
                </div>
                <p className="mt-1.5 text-xs leading-5 text-emerald-900">
                  Tempel snippet ini di website atau Landing Page Anda. Form akan tampil langsung, responsif, dan tinggi otomatis menyesuaikan isi.
                </p>
                <textarea
                  value={widgetHtml}
                  readOnly
                  rows={6}
                  aria-label="AdsBookCMS widget embed"
                  className="mt-3 w-full resize-y rounded-lg border border-emerald-300 bg-white p-3 font-mono text-xs leading-5 text-slate-800 outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600"
                />
              </section>

              {/* Advanced / Alternative Options */}
              <details className="group [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-none">
                  <span>Opsi Lanjutan (Link Form Direct & Plain Iframe)</span>
                  <ChevronDown className="size-4 text-slate-500 transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
                </summary>

                <div className="mt-3 space-y-4 rounded-xl border border-slate-200 p-4 bg-white">
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <h4 className="text-xs font-semibold text-slate-950">Direct Form URL</h4>
                        <p className="mt-0.5 text-xs text-slate-500">Untuk tombol redirect CTA di Landing Page eksternal.</p>
                      </div>
                      <a
                        href={standaloneUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <span>Preview</span>
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    </div>
                    <div className="mt-2 flex gap-2">
                      <Input
                        value={standaloneUrl}
                        readOnly
                        aria-label="Link form produk"
                        className="min-w-0 font-mono"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className="shrink-0 px-3 gap-1.5"
                        onClick={() => void copyText(standaloneUrl, "Link Form URL")}
                      >
                        <Copy className="size-3.5" />
                        Salin
                      </Button>
                    </div>
                  </div>

                  <div className="h-px bg-slate-100" />

                  <div>
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-slate-950">Plain Iframe (Tanpa Script JS)</h4>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => void copyText(iframeHtml, "Iframe HTML")}
                      >
                        <Copy className="size-3.5" />
                        Salin Iframe
                      </Button>
                    </div>
                    <textarea
                      value={iframeHtml}
                      readOnly
                      rows={3}
                      aria-label="Iframe embed tanpa JavaScript"
                      className="mt-2 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs leading-5 text-slate-800"
                    />
                  </div>
                </div>
              </details>

              <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-700">
                <strong>Versi snippet: v{EMBED_SNIPPET_VERSION}.</strong>{" "}
                Snippet yang sudah ditempel tidak ikut ter-update saat sistem
                di-deploy. Setiap kali halaman merchant memuat form dengan versi
                lama, sistem mencatat <code className="font-mono">embed-snippet-stale</code>{" "}
                beserta domain halaman tersebut di Workers Logs — minta merchant
                menyalin ulang snippet di atas bila itu muncul.
              </p>

              <p className="rounded-lg border border-blue-200 bg-blue-50/80 p-3 text-xs leading-5 text-blue-900">
                <strong>Keamanan Domain Embed:</strong> Pastikan domain website tempat embed ditambahkan ke daftar domain di <strong>Pengaturan → Store & CS → Domain untuk Embed</strong> agar form diizinkan memuat.
              </p>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* CS Delegation Dialog */}
      <Dialog
        open={Boolean(csTarget)}
        onOpenChange={(open) => {
          if (!open && !savingCs) setCsTarget(null);
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="size-5 text-emerald-600 dark:text-emerald-400" />
              <span>Delegasi CS WhatsApp</span>
            </DialogTitle>
            <DialogDescription>
              Atur CS yang menerima order untuk{" "}
              <strong className="font-semibold text-foreground">{csTarget?.title}</strong>. Kosongkan semua bila produk ikut rotasi global semua CS utama.
            </DialogDescription>
          </DialogHeader>

          {csOptions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border bg-muted/40 p-4 text-xs text-muted-foreground">
              Belum ada nomor WhatsApp CS terdaftar.{" "}
              <a
                href="/admin/settings/whatsapp"
                className="font-semibold text-foreground underline underline-offset-2"
              >
                Tambah nomor CS di Pengaturan → Nomor WhatsApp
              </a>
              .
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {csDraftIds.length === 0
                    ? "Mode saat ini: Rotasi global (semua CS utama aktif)"
                    : `${csDraftIds.length} CS dipilih untuk produk ini`}
                </span>
                {csDraftIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCsDraftIds([])}
                    disabled={savingCs}
                    className="font-semibold text-foreground underline underline-offset-2"
                  >
                    Ikut rotasi global
                  </button>
                )}
              </div>

              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {csOptions.map((option) => {
                  const checked = csDraftIds.includes(option.id);
                  return (
                    <label
                      key={option.id}
                      className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-xs transition-colors ${
                        checked
                          ? "border-emerald-500/40 bg-emerald-500/10"
                          : "border-border bg-card hover:bg-accent/50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 rounded border-input accent-emerald-600"
                        checked={checked}
                        disabled={savingCs}
                        onChange={(event) => toggleDraftCs(option.id, event.target.checked)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-foreground">
                            {csOptionLabel(option)}
                          </span>
                          {option.admin_username && (
                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                              @{option.admin_username}
                            </span>
                          )}
                          {option.is_backup && (
                            <span className="rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                              Backup
                            </span>
                          )}
                          {!option.is_active && (
                            <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              Nonaktif
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block font-mono text-xs text-muted-foreground">
                          {formatWhatsappDisplay(option.phone)} ·{" "}
                          {option.daily_lead_limit > 0
                            ? `Kuota ${option.daily_lead_limit}/hari WIB`
                            : "Kuota tak terbatas"}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>

              <div className="text-right">
                <a
                  href="/admin/settings/whatsapp"
                  className="text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  Kelola nomor &amp; kuota CS →
                </a>
              </div>
            </div>
          )}

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={savingCs}>
                Batal
              </Button>
            </DialogClose>
            <Button
              type="button"
              disabled={savingCs || csOptions.length === 0}
              onClick={() => void saveCsDelegation()}
            >
              {savingCs ? "Menyimpan..." : "Simpan Delegasi CS"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Hapus produk ini?</DialogTitle>
            <DialogDescription>
              <strong className="text-slate-900">{deleteTarget?.title}</strong>{" "}
              dan seluruh variannya akan dihapus secara permanen dari sistem.
            </DialogDescription>
          </DialogHeader>
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
            <strong>Catatan:</strong> Produk yang sudah dipakai order tidak bisa dihapus; sistem akan menolaknya. Ubah status ke <strong>Draft</strong> untuk menghentikan penjualan.
          </p>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={deleting}>
                Batal
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void deleteProduct()}
            >
              {deleting ? "Menghapus..." : "Ya, hapus produk"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
