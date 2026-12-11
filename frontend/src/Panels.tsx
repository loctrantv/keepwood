import { useEffect, useState } from "react";
import {
  API_URL, Analysis, AssetInfo, Parcel, Period, PeriodState, RESULT_LABEL, STATE_LABEL, Status, api, isBusyAnalysis, isBusyPeriod,
  short, stacItemUrl,
} from "./api";
import { VerifyResult, verifyAnchor } from "./verify";

const EXPLORER = "https://testnet.explorer.nervos.org/transaction/";
const fmtHa = (n?: number | null) => (n == null ? "–" : n.toLocaleString("en-US", { maximumFractionDigits: 1 }) + " ha");
const fmtT = (n?: number | null) => (n == null ? "–" : n >= 10000 ? `${(n / 1000).toLocaleString("en-US", { maximumFractionDigits: 0 })}k` : n.toLocaleString("en-US"));
const pct = (n?: number | null) => (n == null ? "–" : Math.round(n * 100) + "%");

export function ResultBadge({ result, job }: { result?: string; job?: string }) {
  if (job === "queued" || job === "running") return <span className="badge busy">{job === "queued" ? "Queued" : "Analyzing…"}</span>;
  if (job === "failed") return <span className="badge bad">Failed</span>;
  if (!result) return null;
  const cls = result.startsWith("verified") ? "ok" : result === "needs_review" ? "bad" : "muted";
  return <span className={`badge ${cls}`}>{RESULT_LABEL[result] ?? result}</span>;
}

export function StateBadge({ state }: { state: PeriodState }) {
  const cls = state === "settled" ? "ok" : state === "refunded" ? "warn" : state === "failed" ? "bad" : "busy";
  return <span className={`badge ${cls}`}>{STATE_LABEL[state]}</span>;
}

function Tx({ hash }: { hash: string }) {
  return <a href={EXPLORER + hash} target="_blank" rel="noreferrer" className="mono">{short(hash)}</a>;
}

// ---------------------------------------------------------------- amounts

const assetLabel = (sym: string) => (sym === "CKB" ? "CKB" : `${sym} (stablecoin)`);
const fmtAmt = (p: Period) => `${+p.amount.toFixed(4)} ${p.asset}`;
function sumByAsset(ps: Period[]): string {
  const t: Record<string, number> = {};
  for (const p of ps) t[p.asset] = (t[p.asset] ?? 0) + p.amount;
  return Object.entries(t).map(([a, v]) => `${+v.toFixed(2)} ${a}`).join(" + ");
}

// ---------------------------------------------------------------- parcel panel

export function ParcelPanel(props: {
  parcel: Parcel;
  assets?: AssetInfo[];
  onOpenAnalysis: (id: string) => void;
  onOpenPeriod: (id: string) => void;
  onResult: (parcelId: string, result: string) => void;
}) {
  const { parcel } = props;
  const [tab, setTab] = useState<"payouts" | "analyses">("payouts");
  const [periods, setPeriods] = useState<Period[]>([]);
  const [analyses, setAnalyses] = useState<Analysis[]>([]);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);

  const isPreset = parcel.kind === "preset";
  const [start, setStart] = useState("2026-08-15");
  const [end, setEnd] = useState("2026-09-30");
  const [amount, setAmount] = useState(2);
  const payable = (props.assets ?? []).filter((a) => a.route_ready);
  const [asset, setAsset] = useState("");
  const cur = payable.find((a) => a.symbol === asset) ?? payable.find((a) => a.symbol !== "CKB") ?? payable[0];
  const maxAmt = cur?.max_per_period ?? 50;
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([api.periods(parcel.id), api.analyses(parcel.id)])
      .then(([p, a]) => {
        if (!alive) return;
        setPeriods(p);
        setAnalyses(a);
        const last = [...a].reverse().find((x) => x.job === "done");
        if (last) props.onResult(parcel.id, last.result);
      })
      .catch((e) => alive && setErr(String(e.message ?? e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parcel.id, tick]);

  const working = periods.some((p) => isBusyPeriod(p.state)) || analyses.some(isBusyAnalysis);
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setTick((x) => x + 1), 3000);
    return () => clearInterval(t);
  }, [working]);

  async function run(kind: "period" | "analysis") {
    setBusy(true);
    setErr("");
    try {
      if (kind === "period") {
        const p = await api.runPeriod(parcel.id, start, end, cur?.symbol ?? "CKB", amount);
        props.onOpenPeriod(p.id);
      } else {
        await api.runAnalysis(parcel.id, start, end, false);
        setTab("analyses");
      }
      setTick((x) => x + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel-body">
      <div className="parcel-head">
        <div className="eyebrow">{isPreset ? "Control parcel" : "Your parcel"} · {fmtHa(parcel.area_ha)}</div>
        <h2>{parcel.name}</h2>
        {parcel.note && <p className="muted small">{parcel.note}</p>}
      </div>

      <div className="card">
        <div className="row gap">
          <label>From<input type="date" value={start} min="2018-01-01" onChange={(e) => setStart(e.target.value)} /></label>
          <label>To<input type="date" value={end} min="2018-01-01" onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <div className="row gap end">
          <label className="grow">Payout
            <input type="number" min={0.01} max={maxAmt} step={0.01} value={amount} onChange={(e) => setAmount(+e.target.value)} />
          </label>
          <label>Asset
            <select value={cur?.symbol ?? "CKB"} onChange={(e) => setAsset(e.target.value)}>
              {(payable.length ? payable : [{ symbol: "CKB" }]).map((a) => <option key={a.symbol} value={a.symbol}>{assetLabel(a.symbol)}</option>)}
            </select>
          </label>
          <button className="primary" disabled={busy} onClick={() => run("period")}>Run payout period</button>
        </div>
        <button className="ghost full" disabled={busy} onClick={() => run("analysis")}>Analyze only (no payment)</button>
        <p className="hint">
          A payout period locks the funder's {cur && cur.symbol !== "CKB" ? `${cur.symbol} stablecoin` : "CKB"} in a Fiber hold invoice, analyzes the satellite data, anchors the evidence hash
          on CKB, then pays the steward or refunds the funder.
        </p>
        {err && <div className="error">{err}</div>}
      </div>

      <Timeline periods={periods} onOpen={props.onOpenPeriod} />

      <div className="tabs">
        <button className={tab === "payouts" ? "on" : ""} onClick={() => setTab("payouts")}>Payouts ({periods.length})</button>
        <button className={tab === "analyses" ? "on" : ""} onClick={() => setTab("analyses")}>Analyses ({analyses.length})</button>
      </div>

      {tab === "payouts" && (
        <ul className="list">
          {periods.length === 0 && <li className="empty">No payout periods yet.</li>}
          {[...periods].reverse().map((p) => (
            <li key={p.id} onClick={() => props.onOpenPeriod(p.id)}>
              <div>
                <div className="strong">{p.period_start} → {p.period_end}</div>
                <div className="muted small">{fmtAmt(p)} · {p.analysis?.result ? RESULT_LABEL[p.analysis.result] : "…"}</div>
              </div>
              <StateBadge state={p.state} />
            </li>
          ))}
        </ul>
      )}
      {tab === "analyses" && (
        <ul className="list">
          {analyses.length === 0 && <li className="empty">No analyses yet.</li>}
          {[...analyses].reverse().map((a) => (
            <li key={a.id} onClick={() => props.onOpenAnalysis(a.id)}>
              <div>
                <div className="strong">{a.period_start} → {a.period_end}</div>
                <div className="muted small">{a.anchor_tx ? "Anchored on CKB" : "Not anchored"} · {a.id}</div>
              </div>
              <ResultBadge result={a.result} job={a.job} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- timeline (status strip + loss bars)

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function cellStatus(p: Period): { cls: string; glyph: string; label: string } {
  const r = p.analysis?.result;
  if (p.state === "settled") return { cls: "good", glyph: "✓", label: r === "verified_intact_radar" ? "Paid · verified by radar" : "Paid · forest intact" };
  if (p.state === "refunded") return r === "cloud_gap"
    ? { cls: "warning", glyph: "☁", label: "Refunded · cloud gap" }
    : { cls: "critical", glyph: "!", label: "Refunded · forest loss" };
  if (p.state === "failed") return { cls: "none", glyph: "×", label: "Failed" };
  return { cls: "none", glyph: "…", label: STATE_LABEL[p.state] };
}

export function Timeline({ periods, onOpen }: { periods: Period[]; onOpen: (id: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const rows = [...periods].sort((a, b) => a.period_start.localeCompare(b.period_start) || a.created_at.localeCompare(b.created_at));
  if (rows.length < 2) return null;
  const loss = (p: Period) => p.analysis?.summary?.loss_ha ?? null;
  const max = Math.max(1, ...rows.map((p) => loss(p) ?? 0));
  const h = rows.find((p) => p.id === hover);
  const totals = (state: string) => sumByAsset(rows.filter((p) => p.state === state));
  return (
    <div className="card timeline">
      <div className="row between">
        <span className="strong">Payout history</span>
        <span className="muted small">{totals("settled") || "0"} paid · {totals("refunded") || "0"} refunded</span>
      </div>
      <div className="tl-grid" style={{ gridTemplateColumns: `repeat(${rows.length}, 1fr)` }} onMouseLeave={() => setHover(null)}>
        {rows.map((p) => {
          const st = cellStatus(p);
          const l = loss(p);
          const m = +p.period_start.slice(5, 7) - 1;
          const label = p.period_start.slice(8) === "01" ? MONTHS[m] : `${MONTHS[m]} ${+p.period_start.slice(8)}`;
          return (
            <button key={p.id} className={`tl-col ${hover === p.id ? "hov" : ""}`} onMouseEnter={() => setHover(p.id)} onFocus={() => setHover(p.id)}
              onClick={() => onOpen(p.id)} aria-label={`${p.period_start} to ${p.period_end}: ${st.label}, loss ${l ?? "n/a"} ha`}>
              <span className="tl-bar-area">
                {l != null && l > 0 && <span className="tl-bar" style={{ height: `${Math.max(2, (l / max) * 100)}%` }} />}
              </span>
              <span className={`tl-cell ${st.cls}`}>{st.glyph}</span>
              <span className="tl-lbl">{label}</span>
            </button>
          );
        })}
      </div>
      <div className="tl-foot small muted">
        {h ? (
          <span><b className="txt">{h.period_start} → {h.period_end}</b> · {cellStatus(h).label} · loss {loss(h) ?? "–"} ha
            {h.analysis?.summary?.clean_share != null && ` · ${Math.round(h.analysis.summary.clean_share * 100)}% clean pixels`}
            {h.analysis?.summary?.vh_change_db != null && ` · VH ${h.analysis.summary.vh_change_db} dB`}
            {h.analysis?.summary?.emitted_tco2e ? ` · ≈${fmtT(h.analysis.summary.emitted_tco2e)} tCO2e emitted (est.)` : ""}</span>
        ) : (
          <span>Bars: forest loss vs same month last year (ha, max {max.toFixed(0)}). Hover or tap a month for details.</span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- period detail

const STEPS: { state: PeriodState; label: string; sub: string }[] = [
  { state: "invoice_created", label: "Hold invoice", sub: "Steward node issues an invoice locked to Keepwood's hash" },
  { state: "funds_held", label: "Funds held", sub: "Funder pays via hub; money is locked in the route" },
  { state: "analyzed", label: "Satellite check", sub: "Sentinel-2 / Sentinel-1 / Landsat → Evidence Bundle" },
  { state: "anchored", label: "Anchored on CKB", sub: "Bundle hash written to CKB testnet" },
];
const ORDER: PeriodState[] = ["created", "invoice_created", "funds_held", "analyzing", "analyzed", "anchored", "settled", "refunded"];

export function PeriodDetail({ id, onOpenAnalysis, onAnalysis }: { id: string; onOpenAnalysis: (id: string) => void; onAnalysis: (a: Analysis | null) => void }) {
  const [p, setP] = useState<Period | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    api.period(id).then((x) => { if (alive) { setP(x); onAnalysis(x.analysis?.job === "done" ? x.analysis : null); } })
      .catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick]);
  useEffect(() => {
    if (!p || !isBusyPeriod(p.state)) return;
    const t = setTimeout(() => setTick((x) => x + 1), 2500);
    return () => clearTimeout(t);
  }, [p]);

  if (err) return <div className="panel-body"><div className="error">{err}</div></div>;
  if (!p) return <div className="panel-body muted">Loading…</div>;
  const idx = ORDER.indexOf(p.state);
  const a = p.analysis;
  const final = p.state === "settled" || p.state === "refunded";

  return (
    <div className="panel-body">
      <div className="parcel-head">
        <div className="eyebrow">Payout period · {fmtAmt(p)}</div>
        <h2>{p.period_start} → {p.period_end}</h2>
        <StateBadge state={p.state} />
      </div>

      <ol className="steps">
        {STEPS.map((s, i) => {
          const done = idx >= ORDER.indexOf(s.state);
          const active = !done && isBusyPeriod(p.state) && i === STEPS.findIndex((x) => idx < ORDER.indexOf(x.state));
          return (
            <li key={s.state} className={done ? "done" : active ? "active" : ""}>
              <div className="dot" />
              <div><div className="strong">{s.label}</div><div className="muted small">{s.sub}</div></div>
            </li>
          );
        })}
        <li className={final ? (p.state === "settled" ? "done ok" : "done warn") : p.state === "failed" ? "fail" : ""}>
          <div className="dot" />
          <div>
            <div className="strong">{p.state === "settled" ? "Paid to steward" : p.state === "refunded" ? "Refunded to funder" : p.state === "failed" ? "Failed" : "Release or refund"}</div>
            <div className="muted small">
              {p.state === "settled" ? "Keepwood revealed the preimage; the steward claimed the payment."
                : p.state === "refunded" ? "Invoice cancelled; the held payment returned to the funder at once."
                : "Verified → settle with the preimage · otherwise → cancel"}
            </div>
          </div>
        </li>
      </ol>

      {a && a.job === "done" && (
        <div className="card clickable" onClick={() => onOpenAnalysis(a.id)}>
          <div className="row between"><span className="strong">Evidence</span><ResultBadge result={a.result} job={a.job} /></div>
          <div className="muted small">{a.reason}</div>
          <div className="small">Bundle <span className="mono">{short(a.bundle_sha256, 10)}</span></div>
          {a.anchor_tx && <div className="small">Anchor tx <Tx hash={a.anchor_tx} /></div>}
          <div className="link small">Open evidence &amp; verify →</div>
        </div>
      )}

      <div className="card">
        <div className="strong">Payment</div>
        <dl className="kv small">
          <dt>Route</dt><dd>funder → hub → steward (Fiber, CKB testnet, {p.asset === "CKB" ? "CKB channels" : `${p.asset} stablecoin channels`})</dd>
          <dt>Payment hash</dt><dd className="mono">{short(p.payment_hash, 10)}</dd>
          <dt>Preimage</dt><dd className="mono">{p.preimage ? short(p.preimage, 10) : "kept secret by Keepwood until release"}</dd>
          {p.preimage && <><dt>Check</dt><dd className="small">sha256(preimage) = payment hash</dd></>}
        </dl>
      </div>

      <div className="card">
        <div className="strong">Event log</div>
        <ul className="events">
          {(p.events ?? []).map((e) => (
            <li key={e.id}><span className="mono muted">{e.ts.slice(11, 19)}</span> <b>{e.kind}</b> {e.detail}</li>
          ))}
        </ul>
        {p.error && <div className="error">{p.error}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- analysis detail + verify

export function AnalysisDetail({ id, onAnalysis, layers }: {
  id: string;
  onAnalysis: (a: Analysis | null) => void;
  layers: { ndvi: boolean; loss: boolean; set: (k: "ndvi" | "loss", v: boolean) => void };
}) {
  const [a, setA] = useState<Analysis | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [anchoring, setAnchoring] = useState(false);

  useEffect(() => {
    let alive = true;
    api.analysis(id).then((x) => { if (alive) { setA(x); onAnalysis(x.job === "done" ? x : null); } }).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick]);
  useEffect(() => {
    if (!a || !(isBusyAnalysis(a) || anchoring)) return;
    const t = setTimeout(() => setTick((x) => x + 1), 3000);
    return () => clearTimeout(t);
  }, [a, anchoring]);
  useEffect(() => { if (a?.anchor_tx) setAnchoring(false); }, [a?.anchor_tx]);

  if (err) return <div className="panel-body"><div className="error">{err}</div></div>;
  if (!a) return <div className="panel-body muted">Loading…</div>;
  const b = a.bundle;
  const s2 = b?.sources.sentinel2;
  const s1 = b?.sources.sentinel1;
  const ls = b?.sources.landsat_history;

  return (
    <div className="panel-body">
      <div className="parcel-head">
        <div className="eyebrow">Evidence Bundle · {b?.algo_version ?? "…"}</div>
        <h2>{a.period_start} → {a.period_end}</h2>
        <ResultBadge result={a.result} job={a.job} />
        {a.reason && <p className="muted small">{a.reason}</p>}
        {a.error && <div className="error">{a.error}</div>}
      </div>

      {s2 && (
        <>
          <div className="stats">
            <div><span>Clean pixels</span><b>{pct(s2.clean_share)}</b></div>
            <div><span>Forest (baseline)</span><b>{fmtHa(s2.baseline_forest_ha)}</b></div>
            {s1?.loss_ha != null ? (
              <div className={a.result === "needs_review" ? "bad" : "ok"}><span>Forest loss (radar)</span><b>{fmtHa(s1.loss_ha)}</b></div>
            ) : (
              <div className={a.result === "needs_review" ? "bad" : "ok"}>
                <span>Forest loss · largest patch</span>
                <b>{fmtHa(s2.loss_ha)} <small>· {fmtHa(s2.largest_patch_ha ?? 0)}</small></b>
              </div>
            )}
            <div><span>Median NDVI</span><b>{s2.median_ndvi?.toFixed(2)} <small>vs {s2.baseline_median_ndvi?.toFixed(2)}</small></b></div>
          </div>
          <div className="row gap small layers">
            <label className="check"><input type="checkbox" checked={layers.ndvi} onChange={(e) => layers.set("ndvi", e.target.checked)} /> NDVI layer</label>
            <label className="check"><input type="checkbox" checked={layers.loss} onChange={(e) => layers.set("loss", e.target.checked)} /> <span className="swatch red" /> Loss pixels</label>
          </div>
        </>
      )}

      {b?.carbon_estimate && (
        <div className="card carbon">
          <div className="row between"><span className="strong">Climate value (estimate)</span><span className="badge muted">Not a carbon credit</span></div>
          <div className="stats">
            <div><span>Carbon kept in forest</span><b>{fmtT(b.carbon_estimate.stock_tco2e)} <small>tCO2e</small></b></div>
            <div className={(b.carbon_estimate.emitted_tco2e ?? 0) > 0 ? "bad" : ""}>
              <span>Emitted by forest loss</span>
              <b>{b.carbon_estimate.emitted_tco2e == null ? "unknown" : fmtT(b.carbon_estimate.emitted_tco2e)} {b.carbon_estimate.emitted_tco2e != null && <small>tCO2e</small>}</b>
            </div>
          </div>
          <p className="muted small">
            {fmtHa(b.carbon_estimate.forest_ha)} × {b.carbon_estimate.tco2e_per_ha} tCO2e/ha ({b.carbon_estimate.method}: {b.carbon_estimate.agb_t_dm_per_ha} t biomass/ha,
            root ratio {b.carbon_estimate.root_shoot_ratio}, carbon fraction {b.carbon_estimate.carbon_fraction}). Default factors, not measured on site;
            other forest types differ. For companies with net-zero targets this is a contribution to forest protection, not an offset against their own emissions.
          </p>
        </div>
      )}

      {b && (
        <div className="card">
          <div className="strong">Satellite sources</div>
          <p className="muted small">Baseline {b.baseline.start} → {b.baseline.end} (same season, previous year). Every scene can be opened on Planetary Computer.</p>
          <SceneList title={`Sentinel-2 L2A · period (${s2?.period_items.length ?? 0})`} coll="sentinel-2-l2a" items={s2?.period_items ?? []} />
          <SceneList title={`Sentinel-2 L2A · baseline (${s2?.baseline_items.length ?? 0})`} coll="sentinel-2-l2a" items={s2?.baseline_items ?? []} />
          {s1 && <>
            <div className="small">
              Sentinel-1 radar (optical too cloudy): median VH {s1.vh_db ?? "–"} dB vs {s1.baseline_vh_db ?? "–"} dB.
              {s1.loss_ha != null && <> Pixels dropping ≥ {b.thresholds.vh_drop_db} dB: {fmtHa(s1.loss_ha)}, largest patch {fmtHa(s1.largest_patch_ha ?? 0)}.</>}
            </div>
            <SceneList title={`Sentinel-1 RTC · period (${s1.period_items.length})`} coll="sentinel-1-rtc" items={s1.period_items} />
          </>}
          {ls && <div className="small">Landsat {ls.year} history: {fmtHa(ls.forest_ha)} forest ({ls.items.length} scenes)</div>}
          <details className="small"><summary>Thresholds</summary>
            <pre>{JSON.stringify(b.thresholds, null, 1)}</pre>
          </details>
        </div>
      )}

      {a.job === "done" && (
        <div className="card">
          <div className="strong">Anchor on CKB</div>
          <div className="small">Bundle sha256 <span className="mono">{short(a.bundle_sha256, 12)}</span></div>
          {a.anchor_tx ? (
            <div className="small">Tx <Tx hash={a.anchor_tx} /> · output data = "KWD1" + bundle hash</div>
          ) : (
            <button className="ghost full" disabled={anchoring} onClick={async () => {
              setAnchoring(true);
              try { await api.anchor(a.id); setTick((x) => x + 1); } catch (e) { setErr((e as Error).message); setAnchoring(false); }
            }}>{anchoring ? "Anchoring… (~30 s)" : "Anchor this bundle on CKB testnet"}</button>
          )}
          <a className="small link" href={`${API_URL}/api/analyses/${a.id}/bundle`} download>Download bundle JSON</a>
        </div>
      )}

      {a.anchor_tx && <VerifyBox analysis={a} />}
    </div>
  );
}

function SceneList({ title, coll, items }: { title: string; coll: string; items: { id: string; datetime: string; cloud_cover?: number }[] }) {
  if (!items.length) return null;
  return (
    <details className="small scenes">
      <summary>{title}</summary>
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={stacItemUrl(coll, it.id)} target="_blank" rel="noreferrer" className="mono">{it.id}</a>
            <span className="muted"> {it.datetime.slice(0, 10)}{it.cloud_cover != null ? ` · ${Math.round(it.cloud_cover)}% cloud` : ""}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function VerifyBox({ analysis }: { analysis: Analysis }) {
  const [res, setRes] = useState<VerifyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [source, setSource] = useState<"api" | "file">("api");

  async function run(bytes: Uint8Array) {
    setBusy(true); setErr(""); setRes(null);
    try { setRes(await verifyAnchor(bytes, analysis.anchor_tx, analysis.bundle_sha256)); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="card verify">
      <div className="strong">Verify independently</div>
      <p className="muted small">
        Your browser hashes the bundle itself and reads the anchor transaction directly from a public CKB testnet node (CCC). Keepwood's
        server is not trusted for either step.
      </p>
      <div className="row gap">
        <button className="primary" disabled={busy} onClick={async () => { setSource("api"); try { await run(await api.bundleBytes(analysis.id)); } catch (e) { setErr((e as Error).message); } }}>
          {busy && source === "api" ? "Checking…" : "Verify downloaded bundle"}
        </button>
        <label className="ghost filebtn">
          Verify a local file
          <input type="file" accept="application/json,.json" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) { setSource("file"); await run(new Uint8Array(await f.arrayBuffer())); }
          }} />
        </label>
      </div>
      {err && <div className="error">{err}</div>}
      {res && (
        <ul className="checks small">
          <li className="ok">sha256 computed in your browser: <span className="mono">{short(res.localHash, 10)}</span></li>
          <li className={res.txFound ? "ok" : "bad"}>{res.txFound ? `Transaction found on CKB testnet (${res.txStatus}${res.blockNumber ? `, block ${res.blockNumber}` : ""})` : "Transaction not found"}</li>
          <li className={res.outputIndex >= 0 ? "ok" : "bad"}>
            {res.outputIndex >= 0 ? `Output #${res.outputIndex} data = "KWD1" + this exact hash` : "No output carries this hash: the file differs from what was anchored"}
          </li>
          <li className={res.match ? "ok strong" : "bad strong"}>{res.match ? "Verified: this evidence was committed on chain before the payout decision." : "Not verified."}</li>
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- network

export function NetworkPanel({ status }: { status: Status | null }) {
  if (!status) return <div className="panel-body muted">Loading network…</div>;
  const byName = Object.fromEntries(status.fiber.map((n) => [n.name, n]));
  const symbols = (status.assets ?? [{ symbol: "CKB" }]).map((a) => a.symbol);
  const chs = (a: string, b: string) => byName[a]?.channels.filter((c) => c.peer === byName[b]?.pubkey) ?? [];
  const legs: [string, string][] = [["funder", "hub"], ["hub", "steward"]];
  return (
    <div className="panel-body">
      <div className="parcel-head">
        <div className="eyebrow">Fiber Network · CKB testnet</div>
        <h2>Payment route</h2>
        <p className="muted small">Three real fnn v0.10.1 nodes. Keepwood runs all three for the demo (custodial demo setup); in production the funder and steward run their own.</p>
      </div>
      <div className="route">
        {["funder", "hub", "steward"].map((n, i) => (
          <div key={n} className="route-node-wrap">
            <div className={`route-node ${byName[n]?.online ? "on" : "off"}`}>
              <b>{n}</b>
              <span className="mono small">{short(byName[n]?.pubkey ?? "", 4)}</span>
            </div>
            {i < 2 && (() => {
              const cs = chs(legs[i][0], legs[i][1]);
              return (
                <div className="route-leg small">
                  {cs.length ? symbols.map((sym) => cs.filter((c) => c.asset === sym).map((c) => (
                    <span key={c.channel_id}>{c.local.toFixed(2)} ⇄ {c.remote.toFixed(2)} {c.asset}{c.state !== "ChannelReady" && <span className="muted"> · {c.state}</span>}</span>
                  ))) : <span className="muted">no channel</span>}
                </div>
              );
            })()}
          </div>
        ))}
      </div>
      <div className="card small">
        <div className="strong">Anchor wallet</div>
        {status.anchor ? <>
          <div className="mono wrap">{status.anchor.address}</div>
          <div>{status.anchor.balance_ckb?.toLocaleString()} CKB (capacity is reused; each anchor only pays the tx fee)</div>
        </> : <div className="muted">disabled</div>}
      </div>
      <div className="card small">
        <div className="strong">Satellite worker</div>
        <div>{status.worker_ok ? "online" : "offline"} · Microsoft Planetary Computer STAC (Sentinel-2 L2A, Sentinel-1 RTC, Landsat C2 L2)</div>
      </div>
    </div>
  );
}
