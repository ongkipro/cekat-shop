/**
 * SSRF-hardened endpoint validation and HMAC-SHA256 webhook signing for the
 * first-party `csai-webhooks` plugin (PRD A50, REQ-295).
 */

const ALLOWED_PORTS = new Set(["", "443", "8443"]);
const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
  ".localdomain",
  ".corp",
  ".metadata.goog",
];
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isBlockedIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // RFC1918 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale 100.64.0.0/10
  if (a === 127) return true; // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast (RFC 7526)
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved/broadcast
  return false;
}

/**
 * Validates and normalizes an outbound webhook URL.
 * Requires public HTTPS without embedded credentials, refusing loopback,
 * RFC1918, CGNAT, link-local/metadata, 6to4 anycast, IPv6 literals, malformed
 * host labels, and internal hostnames.
 */
export function validateWebhookEndpointUrl(
  raw: unknown,
): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "URL webhook wajib berupa teks HTTPS." };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, error: "URL webhook tidak boleh kosong dan maksimal 2048 karakter." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Format URL webhook tidak valid." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "URL webhook wajib menggunakan protokol https://." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL webhook tidak boleh memuat username atau password." };
  }
  if (!ALLOWED_PORTS.has(parsed.port)) {
    return { ok: false, error: "Port URL webhook tidak diizinkan (gunakan HTTPS 443 atau 8443)." };
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host || !host.includes(".")) {
    return { ok: false, error: "Host URL webhook harus berupa domain publik yang valid." };
  }
  if (host.startsWith("[") || host.includes(":")) {
    return { ok: false, error: "Alamat IPv6 literal tidak diizinkan untuk webhook." };
  }
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((label) => !DNS_LABEL_PATTERN.test(label))) {
    return { ok: false, error: "Format hostname URL webhook tidak valid." };
  }
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return { ok: false, error: "Host lokal atau internal tidak diizinkan untuk webhook." };
  }
  if (isBlockedIpv4(host)) {
    return { ok: false, error: "Alamat IP privat, loopback, atau metadata tidak diizinkan untuk webhook." };
  }
  return { ok: true, url: parsed.toString() };
}

export function maskCsaiWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return `${parsed.origin}/`;
    const last = segments[segments.length - 1];
    const maskedLast =
      last.length > 10 ? `${last.slice(0, 4)}…${last.slice(-4)}` : last;
    const prefix = segments.slice(0, -1).join("/");
    return `${parsed.origin}/${prefix ? `${prefix}/` : ""}${maskedLast}`;
  } catch {
    return "";
  }
}

export async function signCsaiWebhookBody(
  secret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  const hex = [...new Uint8Array(mac)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

export async function verifyCsaiWebhookSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
  signatureHeader: string,
): Promise<boolean> {
  const expected = await signCsaiWebhookBody(secret, timestamp, rawBody);
  const left = new TextEncoder().encode(expected);
  const right = new TextEncoder().encode(signatureHeader.trim());
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left[i] ^ right[i];
  }
  return diff === 0;
}
