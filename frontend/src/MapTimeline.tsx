import { useEffect, useRef, useState } from "react";
import { Analysis, Layers, RESULT_LABEL, api, humanize } from "./api";
import { Icon, fmtDate, fmtDateTime } from "./ui";

const TONE: Record<string, string> = {
  verified_intact: "#34d399",
  verified_intact_radar: "#34d399",
  needs_review: "#f87171",
  cloud_gap: "#fbbf24",
};
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STEP_MS = 1800;

interface Props {
  parcelId: string;
  layers: Layers;
  opacity: number;
  onOpacityChange: (v: number) => void;
  onSelect: (a: Analysis | null) => void;
}

/** Two-tier EO timeline dock: transport + period readout + horizontal layer toggles & opacity on top, full-width scrubber below. */
export default function MapTimeline({ parcelId, layers, opacity, onOpacityChange, onSelect }: Props) {
  const [items, setItems] = useState<Analysis[] | null>(null);
  const [idx, setIdx] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState<Analysis | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const cache = useRef(new Map<string, Analysis>());
  const sel = useRef(onSelect);
  sel.current = onSelect;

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
  const anyLayer = layers.loss || layers.ndvi || layers.prior;

  if (!items) return null;
  if (!items.length) {
    return (
      <div className="mt mt--empty">
        <Icon name="satellite" size={14} />
        <span>No checks yet — run a payout period or “Check forest only” to build the timeline.</span>
      </div>
    );
  }
  const go = (i: number) => { setPlaying(false); setIdx(Math.max(0, Math.min(items.length - 1, i))); };

  const o = shown && shown.id === cur?.id ? shown.overlay : undefined;
  const note = !o ? "" : layers.ndvi && !o.ndvi_png ? "No NDVI layer (radar or cloudy period)"
    : layers.loss && !o.loss_png && !(layers.prior && cur?.summary?.prior_loss_ha) ? "No new forest loss detected"
    : cur?.summary?.prior_loss_ha ? `${cur.summary.prior_loss_ha} ha prior loss excluded` : "";

  const monthTitle = cur ? `${MON[+cur.period_start.slice(5, 7) - 1]} ${cur.period_start.slice(0, 4)}` : "–";

  return (
    <div className="mt" role="group" aria-label="Satellite verification timeline"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") { e.preventDefault(); go(idx + 1); }
        if (e.key === "ArrowLeft") { e.preventDefault(); go(idx - 1); }
        if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") { e.preventDefault(); setPlaying((p) => !p); }
      }}>

      {/* Row 1: playback + active period status + horizontal layers & opacity */}
      <div className="mt__top">
        <div className="mt__left">
          <div className="mt__transport">
            <button type="button" className="mt__step" aria-label="Previous period" title="Previous (←)" disabled={idx <= 0} onClick={() => go(idx - 1)}>
              <Icon name="chevronLeft" size={14} />
            </button>
            <button type="button" className={`mt__play ${playing ? "is-on" : ""}`} aria-label={playing ? "Pause" : "Play timeline"}
              title={playing ? "Pause" : "Play timeline"}
              onClick={() => { if (!playing && idx === items.length - 1) setIdx(0); setPlaying(!playing); }}>
              {playing ? <span className="mt__pause" /> : <span className="mt__tri" />}
            </button>
            <button type="button" className="mt__step" aria-label="Next period" title="Next (→)" disabled={idx >= items.length - 1} onClick={() => go(idx + 1)}>
              <Icon name="chevronRight" size={14} />
            </button>
          </div>

          <div className="mt__info" aria-live="polite">
            <div className="mt__headrow">
              <span className="mt__date" title={cur ? `Monitored: ${fmtDate(cur.period_start)} → ${fmtDate(cur.period_end)} · Checked ${fmtDateTime(cur.updated_at, { tz: true })}` : undefined}>
                {monthTitle}
              </span>
              <span className="mt__idx">{String(idx + 1).padStart(2, "0")}/{String(items.length).padStart(2, "0")}</span>
              {cur && <span className="mt__range">{fmtDate(cur.period_start)} → {fmtDate(cur.period_end)}</span>}
            </div>
            <div className="mt__subrow">
              {cur && (
                <span className="mt__pill" style={{ ["--c" as string]: TONE[cur.result] ?? "#94a3b8" }}
                  title={`${RESULT_LABEL[cur.result] ?? humanize(cur.result)}${lossHa != null && lossHa > 0 ? ` · ${lossHa} ha` : ""}`}>
                  <i />
                  <span className="mt__pill-txt">
                    {RESULT_LABEL[cur.result] ?? humanize(cur.result)}
                    {lossHa != null && lossHa > 0 && <em> · {lossHa} ha</em>}
                  </span>
                </span>
              )}
              {note && <span className="mt__note" title={note}>· {note}</span>}
            </div>
          </div>
        </div>

        <div className="mt__right">
          <div className="mt__layers-wrap">
            <button type="button" className={`mt__layers-btn ${layersOpen ? "is-on" : ""}`} aria-expanded={layersOpen}
              onClick={() => setLayersOpen((o) => !o)}>
              <Icon name="layers" size={14} />
              <span>Layers</span>
            </button>
            <div className={`mt__layers-box ${layersOpen ? "is-open" : ""}`}>
              <div className="mt__layers" role="group" aria-label="Map overlay layers">
                <button type="button" className={layers.loss ? "is-on" : ""} aria-pressed={layers.loss}
                  onClick={() => layers.set("loss", !layers.loss)} title="New forest loss detected during this period">
                  <i className="sw sw--loss" />New loss
                </button>
                <button type="button" className={layers.ndvi ? "is-on" : ""} aria-pressed={layers.ndvi}
                  onClick={() => layers.set("ndvi", !layers.ndvi)} title="Vegetation greenness index (NDVI)">
                  <i className="sw sw--ndvi" />NDVI
                </button>
                <button type="button" className={layers.prior ? "is-on" : ""} aria-pressed={layers.prior}
                  onClick={() => layers.set("prior", !layers.prior)} title="Prior forest loss excluded from standing forest">
                  <i className="sw sw--prior" />Prior loss
                </button>
              </div>
              {anyLayer && (
                <label className="mt__opacity" title={`Overlay opacity: ${Math.round(opacity * 100)}%`}>
                  <input type="range" min={20} max={100} step={5} value={Math.round(opacity * 100)}
                    aria-label="Overlay opacity" onChange={(e) => onOpacityChange(Number(e.target.value) / 100)} />
                  <span>{Math.round(opacity * 100)}%</span>
                </label>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: full-width timeline scrubber */}
      <div className="mt__track">
        <div className="mt__rail" />
        <div className="mt__fill" style={{ width: `${progress * 100}%` }} />
        {items.map((a, i) => {
          const m = +a.period_start.slice(5, 7) - 1;
          const left = items.length > 1 ? (i / (items.length - 1)) * 100 : 50;
          const color = TONE[a.result] ?? "#94a3b8";
          return (
            <button key={a.id} type="button" className={`mt__node ${i === idx ? "is-active" : ""} ${i < idx ? "is-past" : ""}`}
              style={{ left: `${left}%`, ["--c" as string]: color }}
              title={`${fmtDate(a.period_start)} → ${fmtDate(a.period_end)} · ${RESULT_LABEL[a.result] ?? humanize(a.result)}${a.summary?.loss_ha ? ` (${a.summary.loss_ha} ha)` : ""}`}
              aria-label={`${MON[m]} ${a.period_start.slice(0, 4)}: ${RESULT_LABEL[a.result] ?? humanize(a.result)}`}
              aria-current={i === idx || undefined} onClick={() => go(i)}>
              <i />
              <span className="mt__lbl">{MON[m]}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
