import { useCallback, useEffect, useMemo, useState } from "react";
import MapView from "./MapView";
import Notice, { NOTICE_KEY } from "./Notice";
import { Analysis, Parcel, Status, api } from "./api";
import { AnalysisDetail, NetworkPanel, ParcelPanel, PeriodDetail } from "./Panels";

type View =
  | { kind: "intro" }
  | { kind: "network" }
  | { kind: "parcel"; id: string }
  | { kind: "analysis"; id: string; parcelId: string }
  | { kind: "period"; id: string; parcelId: string };

export default function App() {
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [apiErr, setApiErr] = useState("");
  const [view, setView] = useState<View>({ kind: "intro" });
  const [history, setHistory] = useState<View[]>([]);
  const [overlayAnalysis, setOverlayAnalysis] = useState<Analysis | null>(null);
  const [layers, setLayers] = useState({ ndvi: false, loss: true });
  const [results, setResults] = useState<Record<string, string>>({});
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<[number, number][]>([]);
  const [draftName, setDraftName] = useState("");
  const [drawErr, setDrawErr] = useState("");
  const [showNotice, setShowNotice] = useState(() => {
    try { return localStorage.getItem(NOTICE_KEY) !== "1"; } catch { return true; }
  });
  const closeNotice = useCallback(() => {
    try { localStorage.setItem(NOTICE_KEY, "1"); } catch { /* private mode */ }
    setShowNotice(false);
  }, []);

  const loadParcels = useCallback(() => api.parcels().then(setParcels).catch((e) => setApiErr(e.message)), []);
  useEffect(() => { loadParcels(); }, [loadParcels]);
  useEffect(() => {
    const load = () => api.status().then((s) => { setStatus(s); setApiErr(""); }).catch((e) => setApiErr(e.message));
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, []);

  const go = (v: View) => { setHistory((h) => [...h, view]); setView(v); };
  const back = () => {
    const n = [...history];
    const prev = n.pop();
    setHistory(n);
    setView(prev ?? { kind: "intro" });
  };
  const selectedId = view.kind === "parcel" ? view.id : view.kind === "analysis" || view.kind === "period" ? view.parcelId : null;
  const selected = parcels.find((p) => p.id === selectedId) ?? null;

  useEffect(() => { if (view.kind !== "analysis" && view.kind !== "period") setOverlayAnalysis(null); }, [view]);
  const onResult = useCallback((id: string, r: string) => setResults((x) => (x[id] === r ? x : { ...x, [id]: r })), []);

  const presets = useMemo(() => parcels.filter((p) => p.kind === "preset"), [parcels]);
  const mine = useMemo(() => parcels.filter((p) => p.kind === "user"), [parcels]);
  const nodesOnline = status?.fiber.filter((n) => n.online).length ?? 0;

  async function saveDraft() {
    setDrawErr("");
    if (draft.length < 3) return setDrawErr("Click at least 3 points on the map.");
    if (!draftName.trim()) return setDrawErr("Give the parcel a name.");
    try {
      const p = await api.createParcel(draftName.trim(), { type: "Polygon", coordinates: [[...draft, draft[0]]] });
      setDrawing(false); setDraft([]); setDraftName("");
      await loadParcels();
      go({ kind: "parcel", id: p.id });
    } catch (e) { setDrawErr((e as Error).message); }
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand" onClick={() => { setHistory([]); setView({ kind: "intro" }); }}>
          <img src="/favicon.svg" alt="" /> <b>Keepwood</b>
          <span className="tag">Satellite-verified forest payouts on Fiber</span>
        </div>
        <div className="row gap">
        <button className="about" onClick={() => setShowNotice(true)}>About</button>
        <button className="net" onClick={() => go({ kind: "network" })} title="Fiber nodes and anchor wallet">
          <span className={`led ${nodesOnline === 3 ? "on" : nodesOnline ? "warn" : "off"}`} />
          CKB testnet · Fiber {nodesOnline}/3 · worker {status?.worker_ok ? "ok" : "–"}
        </button>
        </div>
      </header>

      <aside className="side">
        <section>
          <h3>Control parcels</h3>
          <ul className="plist">
            {presets.map((p) => (
              <li key={p.id} className={p.id === selectedId ? "on" : ""} onClick={() => go({ kind: "parcel", id: p.id })}>
                <span className={`pdot ${results[p.id] ?? ""}`} />
                <div><div>{p.name}</div><div className="muted small">{Math.round(p.area_ha).toLocaleString()} ha</div></div>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h3>Your parcels</h3>
          {!drawing ? (
            <button className="ghost full" onClick={() => { setDrawing(true); setDraft([]); setDrawErr(""); }}>+ Draw a parcel</button>
          ) : (
            <div className="card draw">
              <p className="small">Click on the map to add corners ({draft.length} so far). Max 12,000 ha.</p>
              <input placeholder="Parcel name" value={draftName} maxLength={80} onChange={(e) => setDraftName(e.target.value)} />
              <div className="row gap">
                <button className="primary" onClick={saveDraft}>Save</button>
                <button className="ghost" disabled={!draft.length} onClick={() => setDraft((d) => d.slice(0, -1))}>Undo</button>
                <button className="ghost" onClick={() => { setDrawing(false); setDraft([]); }}>Cancel</button>
              </div>
              {drawErr && <div className="error">{drawErr}</div>}
            </div>
          )}
          <ul className="plist">
            {mine.length === 0 && !drawing && <li className="empty muted small">Draw any forest area and analyze any period since 2018.</li>}
            {mine.map((p) => (
              <li key={p.id} className={p.id === selectedId ? "on" : ""} onClick={() => go({ kind: "parcel", id: p.id })}>
                <span className={`pdot ${results[p.id] ?? ""}`} />
                <div><div>{p.name}</div><div className="muted small">{Math.round(p.area_ha).toLocaleString()} ha</div></div>
              </li>
            ))}
          </ul>
        </section>
        <section className="legend small">
          <div><span className="pdot verified_intact" /> Verified Intact → steward paid</div>
          <div><span className="pdot needs_review" /> Needs Review → funder refunded</div>
          <div><span className="pdot cloud_gap" /> Cloud Gap → funder refunded</div>
        </section>
      </aside>

      <main className="mapwrap">
        <MapView
          parcels={parcels}
          selectedId={selectedId}
          resultByParcel={results}
          overlay={overlayAnalysis?.overlay ?? null}
          showNdvi={layers.ndvi}
          showLoss={layers.loss}
          drawing={drawing}
          draftPoints={draft}
          onSelect={(id) => go({ kind: "parcel", id })}
          onDraftPoint={(pt) => setDraft((d) => [...d, pt])}
        />
        {apiErr && <div className="toast">API unreachable: {apiErr}</div>}
      </main>

      <section className="panel">
        {history.length > 0 && view.kind !== "intro" && <button className="back" onClick={back}>← Back</button>}
        {view.kind === "intro" && <Intro onPick={(id) => go({ kind: "parcel", id })} presets={presets} />}
        {view.kind === "network" && <NetworkPanel status={status} />}
        {view.kind === "parcel" && selected && (
          <ParcelPanel
            key={selected.id}
            parcel={selected}
            onResult={onResult}
            assets={status?.assets}
            onOpenAnalysis={(id) => go({ kind: "analysis", id, parcelId: selected.id })}
            onOpenPeriod={(id) => go({ kind: "period", id, parcelId: selected.id })}
          />
        )}
        {view.kind === "analysis" && (
          <AnalysisDetail key={view.id} id={view.id} onAnalysis={setOverlayAnalysis}
            layers={{ ...layers, set: (k, v) => setLayers((l) => ({ ...l, [k]: v })) }} />
        )}
        {view.kind === "period" && (
          <PeriodDetail key={view.id} id={view.id} onAnalysis={setOverlayAnalysis}
            onOpenAnalysis={(id) => go({ kind: "analysis", id, parcelId: view.parcelId })} />
        )}
      </section>
      {showNotice && <Notice onClose={closeNotice} />}
    </div>
  );
}

function Intro({ presets, onPick }: { presets: Parcel[]; onPick: (id: string) => void }) {
  return (
    <div className="panel-body intro">
      <div className="eyebrow">Live demo · CKB testnet</div>
      <h2>Pay for forests that are still standing.</h2>
      <p>
        A funder commits a payout for a forest parcel. Keepwood checks the parcel with free satellite data and pays the steward only
        if the forest is still there. Otherwise the money goes back to the funder.
      </p>
      <ol className="how small">
        <li><b>Lock</b> The funder's payment is held in a Fiber hold invoice. Keepwood never holds the money, only the key (preimage).</li>
        <li><b>Check</b> Sentinel-2 NDVI vs the same season last year. Sentinel-1 radar when it is cloudy. Landsat history.</li>
        <li><b>Prove</b> The Evidence Bundle hash is written to CKB before any money moves.</li>
        <li><b>Pay or refund</b> Verified: release the key, steward is paid in seconds. Otherwise: cancel, funder refunded instantly.</li>
      </ol>
      <div className="card small netzero">
        <div className="strong">For net-zero programs</div>
        <p className="muted">
          Companies with net-zero targets can use Keepwood to fund forest protection beyond their value chain and see each payout
          tied to verified results, with an estimated carbon figure. It is a <b>contribution</b>, not an offset: Keepwood issues no
          carbon credits and makes no carbon-neutral claims.
        </p>
      </div>
      <div className="row gap wrap">
        {presets.map((p) => <button key={p.id} className="primary" onClick={() => onPick(p.id)}>{p.name.split(" (")[0]} →</button>)}
      </div>
      <p className="muted small">
        Testnet only, no real money. All three Fiber nodes are run by Keepwood for this demo. Results are for reference only and
        have not yet been validated against field data at the surveyed sites.
      </p>
    </div>
  );
}
