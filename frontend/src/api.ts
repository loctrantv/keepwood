export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "http://localhost:8790";

export type Geometry = { type: "Polygon" | "MultiPolygon"; coordinates: unknown };

export interface Parcel {
  id: string;
  name: string;
  kind: "preset" | "user";
  area_ha: number;
  source: string;
  note: string;
  created_at: string;
  geometry: Geometry;
  analysis_count?: number;
  period_count?: number;
  last_result?: string;
  last_checked_at?: string;
  last_period_start?: string;
  last_period_end?: string;
}

export type Result = "verified_intact" | "verified_intact_radar" | "needs_review" | "cloud_gap" | "";

export interface Overlay {
  bounds: [number, number, number, number];
  ndvi_png: string | null;
  loss_png: string | null;
  prior_png?: string | null; // keepwood-v7: loss confirmed in earlier periods
}

export type LayerKey = "ndvi" | "loss" | "prior";
export type Layers = Record<LayerKey, boolean> & { set: (k: LayerKey, v: boolean) => void };

export interface S2Source {
  collection: string;
  period_items: { id: string; datetime: string; cloud_cover: number; clean_share: number }[];
  baseline_items: { id: string; datetime: string; cloud_cover: number; clean_share: number }[];
  clean_share: number;
  baseline_clean_share: number;
  compared_ha: number;
  baseline_forest_ha: number;
  current_forest_ha: number;
  loss_ha: number;
  loss_share: number;
  largest_patch_ha?: number;
  patch_count?: number;
  median_ndvi: number | null;
  baseline_median_ndvi: number | null;
}

export interface Bundle {
  schema: string;
  algo_version: string;
  parcel_id: string | null;
  aoi_sha256: string;
  aoi_area_ha: number;
  period: { start: string; end: string };
  baseline: { start: string; end: string; optical_windows?: [string, string][] };
  stac_api: string;
  thresholds: Record<string, number>;
  sources: {
    sentinel2: S2Source;
    sentinel1?: {
      collection: string;
      period_items: { id: string; datetime: string }[];
      baseline_items: { id: string; datetime: string }[];
      vh_db: number | null;
      baseline_vh_db: number | null;
      vh_change_db?: number;
      loss_ha?: number;
      loss_share?: number;
      largest_patch_ha?: number;
    };
    landsat_history?: { collection: string; year: number; items: { id: string }[]; clean_share: number; forest_ha: number };
  };
  carbon_estimate?: {
    method: string;
    agb_t_dm_per_ha: number;
    root_shoot_ratio: number;
    carbon_fraction: number;
    tco2e_per_ha: number;
    forest_ha: number | null;
    stock_tco2e: number | null;
    loss_ha: number | null;
    emitted_tco2e: number | null;
    note: string;
  };
  prior_loss?: { ha: number; confirmed_ha?: number; pending_ha?: number; reverted?: { period: string; ha: number }[]; periods: string[]; mask_sha256: string | null; rule: string };
  status: Result;
  reason: string;
}

export interface ProgressStep {
  ts: string;
  stage: string;
  pct: number;
  message: string;
}

export interface JobProgress {
  id: string;
  kind: "analysis" | "period";
  analysis_id?: string;
  period_id?: string;
  parcel_id: string;
  parcel_name: string;
  period_start: string;
  period_end: string;
  state: "queued" | "running" | "done" | "failed";
  stage: string;
  pct: number;
  message: string;
  started_at: string;
  updated_at: string;
  elapsed_s: number;
  steps: ProgressStep[];
}

export interface Analysis {
  id: string;
  parcel_id: string;
  period_start: string;
  period_end: string;
  job: "queued" | "running" | "done" | "failed";
  result: Result;
  reason: string;
  bundle_sha256: string;
  anchor_tx: string;
  explorer_tx?: string;
  error?: string;
  created_at: string;
  updated_at: string;
  overlay?: Overlay;
  bundle?: Bundle;
  progress?: JobProgress;
  summary?: { loss_ha: number | null; clean_share: number | null; baseline_forest_ha: number | null; vh_change_db?: number; stock_tco2e?: number; emitted_tco2e?: number; prior_loss_ha?: number };
}

export type PeriodState =
  | "created" | "awaiting_invoice" | "invoice_created" | "funds_held" | "analyzing" | "analyzed" | "anchored"
  | "released" | "withheld" | "settled" | "refunded" | "failed";

export interface PeriodEvent { id: number; ts: string; kind: string; detail: string }

export interface Period {
  id: string;
  parcel_id: string;
  period_start: string;
  period_end: string;
  asset: string;        // "CKB", "SUSD" or "RUSD"
  amount_base: number;  // base units (8 decimals for both)
  amount: number;       // display units of asset
  steward_mode?: "keepwood" | "own_node";
  steward_pubkey?: string;
  state: PeriodState;
  payment_hash: string;
  invoice: string;
  analysis_id: string;
  preimage?: string;
  error?: string;
  created_at: string;
  updated_at: string;
  events?: PeriodEvent[];
  analysis?: Analysis;
  progress?: JobProgress;
}

export interface Channel { channel_id: string; peer: string; state: string; asset: string; local: number; remote: number }
export interface AssetInfo { symbol: string; decimals: number; max_per_period: number; route_ready: boolean }
export interface NodeStatus { name: string; pubkey?: string; online: boolean; channels: Channel[]; error?: string }
export interface Status {
  network: string;
  fiber: NodeStatus[];
  assets?: AssetInfo[];
  anchor?: { address: string; balance_ckb?: number };
  escrow?: { multisig: string; funder: string; payout: string; keepwood_pubkey: string; script: string };
  worker_ok: boolean;
  explorer_tx: string;
}

export interface Escrow {
  id: string;
  parcel_id: string;
  months: number;
  released: number;
  remaining: number;
  tranche_ckb: number;
  total_ckb: number;
  balance_ckb: number;
  deadline: string;
  deadline_block: number;
  multisig_address: string;
  funder_address: string;
  payout_to: string;
  fund_tx: string;
  cell_tx: string;
  state: "funding" | "active" | "empty" | "refunded" | "failed";
  has_refund_tx: boolean;
  error?: string;
  events?: PeriodEvent[];
}

/** One page of a list, newest first. */
export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

/** An API without paging returns the whole list, oldest first: page it here, newest first. */
function asPage<T extends { period_start: string; created_at: string }>(r: Page<T> | T[], limit: number, offset: number): Page<T> {
  if (!Array.isArray(r)) return r;
  const all = [...r].sort((a, b) => b.period_start.localeCompare(a.period_start) || b.created_at.localeCompare(a.created_at));
  return { items: all.slice(offset, offset + limit), total: all.length, limit, offset };
}

const ADMIN_KEY = "keepwood.admin_token";

export function getAdminToken(): string {
  try { return sessionStorage.getItem(ADMIN_KEY) ?? ""; } catch { return ""; }
}

export function setAdminToken(token: string) {
  try {
    const t = token.trim();
    if (t) sessionStorage.setItem(ADMIN_KEY, t);
    else sessionStorage.removeItem(ADMIN_KEY);
  } catch { /* private mode */ }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) headers["Content-Type"] = "application/json";
  const token = getAdminToken();
  if (token) headers["X-Admin-Token"] = token;
  const r = await fetch(API_URL + path, {
    ...init,
    headers: Object.keys(headers).length ? headers : undefined,
  });
  const text = await r.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!r.ok) {
    const msg = (body && typeof body === "object" && "error" in body ? (body as { error: string }).error : null) || `HTTP ${r.status}`;
    throw new Error(msg);
  }
  return body as T;
}

export const api = {
  status: () => req<Status>("/api/status"),
  jobs: () => req<JobProgress[]>("/api/jobs"),
  verifyAdmin: () => req<{ ok: boolean }>("/api/admin/verify"),
  parcels: () => req<Parcel[]>("/api/parcels"),
  createParcel: (name: string, geometry: Geometry, note?: string, source?: string) =>
    req<Parcel>("/api/parcels", { method: "POST", body: JSON.stringify({ name, geometry, note, source }) }),
  updateParcel: (id: string, patch: { name?: string; note?: string; geometry?: Geometry }) =>
    req<Parcel>(`/api/parcels/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteParcel: (id: string) =>
    req<{ deleted: string }>(`/api/parcels/${id}`, { method: "DELETE" }),
  resetParcel: (id: string) =>
    req<{ parcel_id: string; analyses_deleted: number; periods_deleted: number }>(`/api/parcels/${id}/reset`, { method: "POST" }),
  analyses: (parcelId: string) => req<Analysis[]>(`/api/parcels/${parcelId}/analyses`),
  analysis: (id: string) => req<Analysis>(`/api/analyses/${id}`),
  runAnalysis: (parcelId: string, start: string, end: string, anchor: boolean) =>
    req<Analysis>(`/api/parcels/${parcelId}/analyses`, { method: "POST", body: JSON.stringify({ start, end, anchor }) }),
  anchor: (id: string) => req<Analysis>(`/api/analyses/${id}/anchor`, { method: "POST" }),
  periods: (parcelId: string) => req<Period[]>(`/api/parcels/${parcelId}/periods`),
  periodsPage: (parcelId: string, limit: number, offset = 0) =>
    req<Page<Period> | Period[]>(`/api/parcels/${parcelId}/periods?limit=${limit}&offset=${offset}`).then((r) => asPage(r, limit, offset)),
  analysesPage: (parcelId: string, limit: number, offset = 0) =>
    req<Page<Analysis> | Analysis[]>(`/api/parcels/${parcelId}/analyses?limit=${limit}&offset=${offset}`).then((r) => asPage(r, limit, offset)),
  period: (id: string) => req<Period>(`/api/periods/${id}`),
  stats: () => req<Stats>("/api/stats"),
  runPeriod: (parcelId: string, start: string, end: string, asset: string, amount: number) =>
    req<Period>(`/api/parcels/${parcelId}/periods`, { method: "POST", body: JSON.stringify({ start, end, asset, amount }) }),
  escrows: (parcelId: string) => req<Escrow[]>(`/api/parcels/${parcelId}/escrows`),
  escrow: (id: string) => req<Escrow>(`/api/escrows/${id}`),
  refundEscrow: (id: string) => req<{ tx: string }>(`/api/escrows/${id}/refund`, { method: "POST" }),
  refundTxUrl: (id: string) => `${API_URL}/api/escrows/${id}/refund-tx`,
  bundleBytes: async (id: string) => {
    const r = await fetch(`${API_URL}/api/analyses/${id}/bundle`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  },
};

export const RESULT_LABEL: Record<string, string> = {
  verified_intact: "Forest intact",
  verified_intact_radar: "Forest intact (radar)",
  needs_review: "Forest loss flagged",
  cloud_gap: "No clear imagery",
};

export const STATE_LABEL: Record<PeriodState, string> = {
  created: "Created",
  awaiting_invoice: "Waiting for steward invoice",
  invoice_created: "Hold invoice issued",
  funds_held: "Funds locked",
  analyzing: "Checking satellite imagery",
  analyzed: "Check complete",
  anchored: "Proof anchored on CKB",
  released: "Release secret published",
  withheld: "Release secret withheld",
  settled: "Paid to steward",
  refunded: "Refunded to funder",
  failed: "Failed",
};

/** Readable text for an unknown key: "awaiting_invoice" → "Awaiting invoice", "ChannelReady" → "Channel ready". */
export function humanize(key: string) {
  const t = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return t ? t[0].toUpperCase() + t.slice(1) : key;
}

/** Labels for event kinds in period and escrow logs. */
export const EVENT_LABEL: Record<string, string> = {
  ...STATE_LABEL,
  created: "Period created",
  awaiting_invoice: "Waiting for steward invoice",
  hold_invoice: "Hold invoice issued",
  invoice_created: "Hold invoice issued",
  analysis_started: "Satellite check started",
  analysis_done: "Satellite check complete",
  preimage_released: "Release secret published",
  preimage_withheld: "Release secret withheld",
  release_failed: "Escrow release failed",
  escrow_created: "Budget escrow created",
  escrow_funded: "Budget escrow funded",
  escrow_failed: "Budget escrow failed",
  escrow_tranche: "Monthly release sent",
  tranche_released: "Monthly release sent",
  refund_presigned: "Refund tx pre-signed",
};
export const eventLabel = (kind: string) => EVENT_LABEL[kind] ?? humanize(kind);
export const stateLabel = (s: string) => (STATE_LABEL as Record<string, string>)[s] ?? humanize(s);

export const isBusyPeriod = (s: PeriodState) => !["settled", "refunded", "failed"].includes(s);
export const isBusyAnalysis = (a: Analysis) => a.job === "queued" || a.job === "running";

export function stacItemUrl(collection: string, id: string) {
  return `https://planetarycomputer.microsoft.com/api/stac/v1/collections/${collection}/items/${id}`;
}

const ROLE_MAP: Record<string, string> = {
  "intact control": "Intact site",
  "loss control": "Clearing site",
  "intact site": "Intact site",
  "clearing site": "Clearing site",
};

/** "Can Gio mangroves, Vietnam (intact site)" -> { title, country, role } */
export function parcelLabel(name: string) {
  const [head, rawRole = ""] = name.split(" (");
  const i = head.lastIndexOf(", ");
  const cleanRole = rawRole.replace(")", "");
  return {
    title: i > 0 ? head.slice(0, i) : head,
    country: i > 0 ? head.slice(i + 2) : "",
    role: ROLE_MAP[cleanRole.toLowerCase()] ?? cleanRole,
  };
}

export const short = (h: string, n = 8) => (h && h.length > 2 * n + 2 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h);

// ---------------------------------------------------------------- impact stats (GET /api/stats)

export interface Latency { n: number; median_s: number; p90_s: number; min_s: number; max_s: number }
export interface MonthRow { month: string; paid: number; refunded_loss: number; refunded_cloud: number; failed: number; in_progress: number }
export interface MatrixCell {
  month: string; period_id: string; state: PeriodState; result?: string; source?: "optical" | "radar" | "none";
  loss_ha?: number; amount: number; asset: string;
}
export interface MatrixRow { parcel_id: string; name: string; kind: string; area_ha: number; forest_ha?: number; stock_tco2e?: number; cells: (MatrixCell | null)[] }
export interface AnchorRow {
  analysis_id: string; parcel_id: string; parcel_name: string; period_start: string; period_end: string;
  result: string; bundle_sha256: string; anchor_tx: string; explorer_tx: string; at: string;
}
export interface Stats {
  generated_at: string;
  parcels: { total: number; preset: number; user: number; area_ha: number; forest_ha: number };
  periods: { total: number; paid: number; refunded_loss: number; refunded_cloud: number; failed: number; in_progress: number; own_node: number };
  paid_out: { asset: string; amount: number }[];
  refunded: { asset: string; amount: number }[];
  sources: { optical: number; radar: number; none: number };
  analyses: { done: number; anchored: number };
  carbon: { stock_tco2e: number; emitted_tco2e: number };
  latency: { release: Latency; refund?: Latency; lock: Latency };
  escrow: { count: number; active: number; locked_ckb: number; released_ckb: number; tranches: number; months: number };
  months: string[] | null;
  monthly: MonthRow[] | null;
  matrix: MatrixRow[] | null;
  anchors: AnchorRow[] | null;
}
