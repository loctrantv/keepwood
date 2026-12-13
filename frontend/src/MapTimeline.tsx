import { useEffect, useRef, useState } from "react";
import { Analysis, Layers, RESULT_LABEL, api, humanize } from "./api";
import { Icon, fmtDate, fmtDateTime } from "./ui";

/** Status colors (same as the payout strip); shipped with a label in the readout, never color alone. */
const TONE: Record<string, string> = {
  verified_intact: "#0aac23",
  verified_intact_radar: "#0aac23",
  needs_review: "#dc3c3d",
  cloud_gap: "#fbb315",
};
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const STEP_MS = 1800;

interface Props {
  parcelId: string;
  layers: Layers;
  /** The analysis whose overlay is drawn on the map (null clears it). */
  onSelect: (a: Analysis | null) => void;
}

/** Mission-style timeline over the map: one node per analyzed month, scrub or play to replay the parcel's evidence layers. */
export default function MapTimeline({ parcelId, layers, onSelect }: Props) {
  const [items, setItems] = useState<Analysis[] | null>(null);
  const [idx, setIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState<Analysis | null>(null); // the full analysis currently drawn
  const cache = useRef(new Map<string, Analysis>());
  const sel = useRef(onSelect);
  sel.current = onSelect;

  // one finished analysis per month (the latest), oldest first
  useEffect(() => {
    let alive = true;
    setItems(null); setIdx(-1); setPlaying(false);
    api.analysesPage(parcelId, 36, 0).then((pg) => {
      if (!alive) return;
      const byMonth = new Map<string, Analysis>();
      for (const a of [...pg.items].reverse()) if (a.job === "done") byMonth.set(a.period_start.slice(0, 7), a);
      const list = [...byMonth.values()].sort((a, b) => a.period_start.localeCompare(b.period_start)).slice(-13);
      setItems(list);
      setIdx(list.length - 1);
    }).catch(() => alive && setItems([]));
    return () => { alive = false; sel.current(null); };
  }, [parcelId]);

  // load the selected analysis with its overlay, preload the next one's images
  useEffect(() => {
    if (!items || idx < 0 || !items[idx]) return;
    let alive = true;
    const get = (a: Analysis) => cache.current.get(a.id) ? Promise.resolve(cache.current.get(a.id)!)
      : api.analysis(a.id).then((full) => { cache.current.set(a.id, full); return full; });
    get(items[idx]).then((full) => { if (alive) { sel.current(full); setShown(full); } }).catch(() => undefined);
    const next = items[(idx + 1) % items.length];
    if (next) get(next).then((full) => {
      for (const src of [full.overlay?.loss_png, full.overlay?.ndvi_png, full.overlay?.prior_png]) if (src) { const im = new Image(); im.src = src; }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [items, idx]);

  useEffect(() => {
    if (!playing || !items?.length) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % items.length), STEP_MS);
    return () => clearInterval(t);
  }, [playing, items]);

  const cur = items?.[idx];
  const progress = items && items.length > 1 ? idx / (items.length - 1) : 0;
  const lossHa = cur?.summary?.loss_ha ?? null;

  if (!items) return null;
  if (!items.length) {
    return <div className="mt mt--empty"><Icon name="satellite" size={14} /> No checks yet: run a payout period or “Check forest only” to build the timeline.</div>;
  }
  const go = (i: number) => { setPlaying(false); setIdx(Math.max(0, Math.min(items.length - 1, i))); };

  return (
    <div className="mt" role="group" aria-label="Evidence timeline"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") { e.preventDefault(); go(idx + 1); }
        if (e.key === "ArrowLeft") { e.preventDefault(); go(idx - 1); }
        if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); setPlaying((p) => !p); }
      }}>
      <button type="button" className={`mt__play ${playing ? "is-on" : ""}`} aria-label={playing ? "Pause" : "Play timeline"} onClick={() => {
        if (!playing && idx === items.length - 1) setIdx(0);
        setPlaying(!playing);
      }}>
        {playing ? <span className="mt__pause" /> : <span className="mt__tri" />}
      </button>

      <div className="mt__track">
        <div className="mt__rail" />
        <div className="mt__fill" style={{ width: `${progress * 100}%` }} />
        {items.map((a, i) => {
          const m = +a.period_start.slice(5, 7) - 1;
          const left = items.length > 1 ? (i / (items.length - 1)) * 100 : 50;
          const color = TONE[a.result] ?? "#6c7789";
          return (
            <button key={a.id} type="button" className={`mt__node ${i === idx ? "is-active" : ""} ${i < idx ? "is-past" : ""}`}
              style={{ left: `${left}%`, ["--c" as string]: color }}
              aria-label={`${MON[m]} ${a.period_start.slice(0, 4)}: ${RESULT_LABEL[a.result] ?? humanize(a.result)}`}
              aria-current={i === idx || undefined} onClick={() => go(i)}>
              <i />
              <span className="mt__lbl">{MON[m]}</span>
            </button>
          );
        })}
      </div>

      <div className="mt__readout" aria-live="polite">
        <div className="mt__count">PERIOD <b>{String(idx + 1).padStart(2, "0")}</b> / {String(items.length).padStart(2, "0")}</div>
        <div className="mt__date" title={cur ? `Monitored: ${fmtDate(cur.period_start)} → ${fmtDate(cur.period_end)} · Checked ${fmtDateTime(cur.updated_at, { tz: true })}` : undefined}>
          {cur ? `${fmtDate(cur.period_start).slice(0, -5)} → ${fmtDate(cur.period_end)}` : "–"}
        </div>
        {cur && (
          <div className="mt__res">
            <i style={{ background: TONE[cur.result] ?? "#6c7789" }} />
            {RESULT_LABEL[cur.result] ?? humanize(cur.result)}
            {lossHa != null && <span>· {lossHa} ha</span>}
          </div>
        )}
        {(() => {
          const o = shown && shown.id === cur?.id ? shown.overlay : undefined;
          const note = !o ? "" : layers.ndvi && !o.ndvi_png ? "No NDVI layer: radar or cloudy period"
            : layers.loss && !o.loss_png && !(layers.prior && cur?.summary?.prior_loss_ha) ? "No new forest loss this period"
            : cur?.summary?.prior_loss_ha ? `${cur.summary.prior_loss_ha} ha of prior loss excluded` : "";
          return <div className="mt__note" title={note || undefined}>{note || "\u00a0"}</div>;
        })()}
      </div>

      <div className="mt__layers" role="group" aria-label="Map layers">
        <button type="button" className={layers.loss ? "is-on" : ""} aria-pressed={layers.loss} onClick={() => layers.set("loss", !layers.loss)}
          title="New forest loss detected during this period">
          <i className="sw sw--loss" />New loss
        </button>
        <button type="button" className={layers.ndvi ? "is-on" : ""} aria-pressed={layers.ndvi} onClick={() => layers.set("ndvi", !layers.ndvi)}
          title="Vegetation greenness index (Normalized Difference Vegetation Index)">
          <i className="sw sw--ndvi" />NDVI
        </button>
        <button type="button" className={layers.prior ? "is-on" : ""} aria-pressed={layers.prior} onClick={() => layers.set("prior", !layers.prior)}
          title="Forest loss recorded in earlier periods; excluded from future checks">
          <i className="sw sw--prior" />Prior loss
        </button>
      </div>
    </div>
  );
}
