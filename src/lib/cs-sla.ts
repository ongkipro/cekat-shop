/**
 * Configurable CS SLA target settings and deterministic WIB elapsed-time math.
 *
 * Supports both 24/7 elapsed duration and WIB (UTC+7, no DST) operating hours
 * so overnight orders begin accruing SLA minutes when the morning CS shift opens.
 */

export type CsSlaConfig = {
  response_target_minutes: number;
  closing_target_minutes: number;
  work_hours_enabled: boolean;
  work_start: string;
  work_end: string;
};

export const DEFAULT_CS_SLA_CONFIG: CsSlaConfig = {
  response_target_minutes: 5,
  closing_target_minutes: 120,
  work_hours_enabled: false,
  work_start: "08:00",
  work_end: "21:00",
};

export const CS_SLA_RESPONSE_MIN = 1;
export const CS_SLA_RESPONSE_MAX = 1440; // 24 hours
export const CS_SLA_CLOSING_MIN = 1;
export const CS_SLA_CLOSING_MAX = 10080; // 7 days

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const CLOCK_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseClockMinutes(value: string): number | null {
  const match = CLOCK_RE.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function normalizeCsSlaConfig(row?: {
  cs_sla_response_minutes?: unknown;
  cs_sla_closing_minutes?: unknown;
  cs_sla_work_hours_enabled?: unknown;
  cs_sla_work_start?: unknown;
  cs_sla_work_end?: unknown;
} | null): CsSlaConfig {
  if (!row) return { ...DEFAULT_CS_SLA_CONFIG };
  const rawResponse = Number(row.cs_sla_response_minutes);
  const rawClosing = Number(row.cs_sla_closing_minutes);
  const response_target_minutes =
    Number.isFinite(rawResponse) && rawResponse >= CS_SLA_RESPONSE_MIN && rawResponse <= CS_SLA_RESPONSE_MAX
      ? Math.round(rawResponse)
      : DEFAULT_CS_SLA_CONFIG.response_target_minutes;
  const closing_target_minutes =
    Number.isFinite(rawClosing) && rawClosing >= CS_SLA_CLOSING_MIN && rawClosing <= CS_SLA_CLOSING_MAX
      ? Math.round(rawClosing)
      : DEFAULT_CS_SLA_CONFIG.closing_target_minutes;
  const work_start =
    typeof row.cs_sla_work_start === "string" && parseClockMinutes(row.cs_sla_work_start) !== null
      ? row.cs_sla_work_start.trim()
      : DEFAULT_CS_SLA_CONFIG.work_start;
  const work_end =
    typeof row.cs_sla_work_end === "string" && parseClockMinutes(row.cs_sla_work_end) !== null
      ? row.cs_sla_work_end.trim()
      : DEFAULT_CS_SLA_CONFIG.work_end;
  const startMin = parseClockMinutes(work_start) ?? 8 * 60;
  const endMin = parseClockMinutes(work_end) ?? 21 * 60;
  const work_hours_enabled = Number(row.cs_sla_work_hours_enabled) === 1 && endMin > startMin;
  return {
    response_target_minutes,
    closing_target_minutes,
    work_hours_enabled,
    work_start: endMin > startMin ? work_start : DEFAULT_CS_SLA_CONFIG.work_start,
    work_end: endMin > startMin ? work_end : DEFAULT_CS_SLA_CONFIG.work_end,
  };
}

export function parseCsSlaConfigPatch(
  body: unknown,
): { ok: true; config: CsSlaConfig } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Payload pengaturan SLA tidak valid." };
  }
  const payload = body as Record<string, unknown>;
  const responseRaw = Number(payload.response_target_minutes);
  if (
    !Number.isInteger(responseRaw) ||
    responseRaw < CS_SLA_RESPONSE_MIN ||
    responseRaw > CS_SLA_RESPONSE_MAX
  ) {
    return {
      ok: false,
      error: `Target SLA respon harus bilangan bulat antara ${CS_SLA_RESPONSE_MIN} sampai ${CS_SLA_RESPONSE_MAX} menit.`,
    };
  }
  const closingRaw =
    payload.closing_target_minutes === undefined
      ? DEFAULT_CS_SLA_CONFIG.closing_target_minutes
      : Number(payload.closing_target_minutes);
  if (
    !Number.isInteger(closingRaw) ||
    closingRaw < CS_SLA_CLOSING_MIN ||
    closingRaw > CS_SLA_CLOSING_MAX
  ) {
    return {
      ok: false,
      error: `Target SLA closing harus bilangan bulat antara ${CS_SLA_CLOSING_MIN} sampai ${CS_SLA_CLOSING_MAX} menit.`,
    };
  }
  const workHoursEnabled = Boolean(payload.work_hours_enabled);
  const workStart =
    typeof payload.work_start === "string" && payload.work_start.trim()
      ? payload.work_start.trim()
      : DEFAULT_CS_SLA_CONFIG.work_start;
  const workEnd =
    typeof payload.work_end === "string" && payload.work_end.trim()
      ? payload.work_end.trim()
      : DEFAULT_CS_SLA_CONFIG.work_end;

  const startMin = parseClockMinutes(workStart);
  const endMin = parseClockMinutes(workEnd);
  if (startMin === null || endMin === null) {
    return { ok: false, error: "Format jam kerja WIB harus HH:MM (contoh 08:00 dan 21:00)." };
  }
  if (endMin <= startMin) {
    return { ok: false, error: "Jam selesai kerja WIB harus lebih besar dari jam mulai." };
  }

  return {
    ok: true,
    config: {
      response_target_minutes: responseRaw,
      closing_target_minutes: closingRaw,
      work_hours_enabled: workHoursEnabled,
      work_start: workStart,
      work_end: workEnd,
    },
  };
}

/**
 * Computes elapsed SLA minutes between two ISO timestamps.
 *
 * When `work_hours_enabled` is false, returns raw non-negative elapsed minutes.
 * When true, returns exact O(1) overlap minutes inside the daily WIB
 * `[work_start, work_end]` window (Asia/Jakarta, fixed UTC+7).
 */
export function elapsedSlaMinutes(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
  config: CsSlaConfig,
): number | null {
  if (!startIso || !endIso) return null;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  if (endMs <= startMs) return 0;

  if (!config.work_hours_enabled) {
    return Number(((endMs - startMs) / MINUTE_MS).toFixed(2));
  }

  const ws = parseClockMinutes(config.work_start);
  const we = parseClockMinutes(config.work_end);
  if (ws === null || we === null || we <= ws) {
    return Number(((endMs - startMs) / MINUTE_MS).toFixed(2));
  }

  const sWib = startMs + WIB_OFFSET_MS;
  const eWib = endMs + WIB_OFFSET_MS;
  const d0 = Math.floor(sWib / DAY_MS);
  const d1 = Math.floor(eWib / DAY_MS);
  const m0 = (sWib - d0 * DAY_MS) / MINUTE_MS;
  const m1 = (eWib - d1 * DAY_MS) / MINUTE_MS;

  let overlap = 0;
  if (d0 === d1) {
    overlap = Math.max(0, Math.min(m1, we) - Math.max(m0, ws));
  } else {
    const firstDay = Math.max(0, we - Math.max(m0, ws));
    const middleDays = Math.max(0, d1 - d0 - 1) * (we - ws);
    const lastDay = Math.max(0, Math.min(m1, we) - ws);
    overlap = firstDay + middleDays + lastDay;
  }
  return Number(overlap.toFixed(2));
}

export function averageMinutes(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return Number((sum / values.length).toFixed(1));
}

export function percentileMinutes(values: readonly number[], percentile: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return Number(sorted[0].toFixed(1));
  const clamped = Math.max(0, Math.min(1, percentile));
  const pos = (sorted.length - 1) * clamped;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  const value =
    lower === upper
      ? sorted[lower]
      : sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
  return Number(value.toFixed(1));
}

export function formatSlaDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "—";
  if (minutes < 0) return "0 mnt";
  if (minutes < 1) {
    const seconds = Math.max(1, Math.round(minutes * 60));
    return `${seconds} dtk`;
  }
  if (minutes < 60) {
    const rounded = minutes < 10 ? Number(minutes.toFixed(1)) : Math.round(minutes);
    return `${String(rounded).replace(".", ",")} mnt`;
  }
  const totalMinutes = Math.round(minutes);
  if (totalMinutes < 24 * 60) {
    const hours = Math.floor(totalMinutes / 60);
    const rem = totalMinutes % 60;
    return rem > 0 ? `${hours}j ${rem}m` : `${hours} jam`;
  }
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  return hours > 0 ? `${days}h ${hours}j` : `${days} hari`;
}

export async function readStoreCsSlaConfig(database: D1Database): Promise<CsSlaConfig> {
  try {
    const row = await database
      .prepare(
        `SELECT cs_sla_response_minutes, cs_sla_closing_minutes,
                cs_sla_work_hours_enabled, cs_sla_work_start, cs_sla_work_end
           FROM stores
          ORDER BY id ASC
          LIMIT 1`,
      )
      .first<Record<string, unknown>>();
    return normalizeCsSlaConfig(row);
  } catch {
    // Isolated pre-0084 unit tests fall back cleanly to defaults.
    return { ...DEFAULT_CS_SLA_CONFIG };
  }
}

export async function updateStoreCsSlaConfig(
  database: D1Database,
  config: CsSlaConfig,
): Promise<CsSlaConfig> {
  const result = await database
    .prepare(
      `UPDATE stores
          SET cs_sla_response_minutes = ?,
              cs_sla_closing_minutes = ?,
              cs_sla_work_hours_enabled = ?,
              cs_sla_work_start = ?,
              cs_sla_work_end = ?
        WHERE id = (SELECT id FROM stores ORDER BY id ASC LIMIT 1)`,
    )
    .bind(
      config.response_target_minutes,
      config.closing_target_minutes,
      config.work_hours_enabled ? 1 : 0,
      config.work_start,
      config.work_end,
    )
    .run();
  if (!result.success) {
    throw new Error("Gagal menyimpan target SLA CS ke database.");
  }
  return config;
}
