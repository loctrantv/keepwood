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
}

export type Result = "verified_intact" | "verified_intact_radar" | "needs_review" | "cloud_gap" | "";

export interface Overlay {
  bounds: [number, number, number, number];
  ndvi_png: string | null;
  loss_png: string | null;
}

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
  baseline: { start: string; end: string };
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
  status: Result;
  reason: string;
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
  summary?: { loss_ha: number | null; clean_share: number | null; baseline_forest_ha: number | null; vh_change_db?: number; stock_tco2e?: number; emitted_tco2e?: number };
}

export type PeriodState =
  | "created" | "invoice_created" | "funds_held" | "analyzing" | "analyzed" | "anchored" | "settled" | "refunded" | "failed";

export interface PeriodEvent { id: number; ts: string; kind: string; detail: string }

export interface Period {
  id: string;
  parcel_id: string;
  period_start: string;
  period_end: string;
  asset: string;        // "CKB", "SUSD" or "RUSD"
  amount_base: number;  // base units (8 decimals for both)
  amount: number;       // display units of asset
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
}

export interface Channel { channel_id: string; peer: string; state: string; asset: string; local: number; remote: number }
export interface AssetInfo { symbol: string; decimals: number; max_per_period: number; route_ready: boolean }
export interface NodeStatus { name: string; pubkey?: string; online: boolean; channels: Channel[]; error?: string }
export interface Status {
  network: string;
  fiber: NodeStatus[];
  assets?: AssetInfo[];
  anchor?: { address: string; balance_ckb?: number };
  worker_ok: boolean;
  explorer_tx: string;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(API_URL + path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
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
  parcels: () => req<Parcel[]>("/api/parcels"),
  createParcel: (name: string, geometry: Geometry) =>
    req<Parcel>("/api/parcels", { method: "POST", body: JSON.stringify({ name, geometry }) }),
  analyses: (parcelId: string) => req<Analysis[]>(`/api/parcels/${parcelId}/analyses`),
  analysis: (id: string) => req<Analysis>(`/api/analyses/${id}`),
  runAnalysis: (parcelId: string, start: string, end: string, anchor: boolean) =>
    req<Analysis>(`/api/parcels/${parcelId}/analyses`, { method: "POST", body: JSON.stringify({ start, end, anchor }) }),
  anchor: (id: string) => req<Analysis>(`/api/analyses/${id}/anchor`, { method: "POST" }),
  periods: (parcelId: string) => req<Period[]>(`/api/parcels/${parcelId}/periods`),
  period: (id: string) => req<Period>(`/api/periods/${id}`),
  runPeriod: (parcelId: string, start: string, end: string, asset: string, amount: number) =>
    req<Period>(`/api/parcels/${parcelId}/periods`, { method: "POST", body: JSON.stringify({ start, end, asset, amount }) }),
  bundleBytes: async (id: string) => {
    const r = await fetch(`${API_URL}/api/analyses/${id}/bundle`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  },
};

export const RESULT_LABEL: Record<string, string> = {
  verified_intact: "Verified Intact",
  verified_intact_radar: "Verified Intact (radar)",
  needs_review: "Needs Review",
  cloud_gap: "Cloud Gap",
};

export const STATE_LABEL: Record<PeriodState, string> = {
  created: "Created",
  invoice_created: "Invoice issued",
  funds_held: "Funds held",
  analyzing: "Analyzing",
  analyzed: "Analyzed",
  anchored: "Anchored",
  settled: "Paid to steward",
  refunded: "Refunded to funder",
  failed: "Failed",
};

export const isBusyPeriod = (s: PeriodState) => !["settled", "refunded", "failed"].includes(s);
export const isBusyAnalysis = (a: Analysis) => a.job === "queued" || a.job === "running";

export function stacItemUrl(collection: string, id: string) {
  return `https://planetarycomputer.microsoft.com/api/stac/v1/collections/${collection}/items/${id}`;
}

export const short = (h: string, n = 8) => (h && h.length > 2 * n + 2 ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : h);
