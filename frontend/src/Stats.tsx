import { ReactNode, useEffect, useRef, useState } from "react";
import { MatrixCell, MatrixRow, RESULT_LABEL, Stats, api, humanize, parcelLabel, stateLabel } from "./api";
import { Alert, Badge, Card, Empty, Hash, Icon, IconButton, IconName, LoadingBlock, Segmented, Timestamp, Tone, fmtDate } from "./ui";

// ---------------------------------------------------------------- tokens (validated: see docs/STATS.md)

/** Categorical slots in fixed order (dark steps). Assigned to parcels by their order in the list, never by rank. */
const SERIES = ["#338ced", "#e76624", "#00a888", "#d28e05"];
/** Evidence source: identity, three slots, validated all-pairs. */
const SOURCE = { optical: SERIES[0], radar: SERIES[1], none: SERIES[2] };
/** Outcome = status: always shipped with a glyph and a label. */
const STATUS = { paid: "#0aac23", loss: "#dc3c3d", cloud: "#fbb315", progress: "#3a4556", failed: "#59647a" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (m: string) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const monthShort = (m: string) => MONTHS[+m.slice(5, 7) - 1];

const nf = new Intl.NumberFormat("en-US");
const compact = (v: number) => (Math.abs(v) >= 10000 ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v) : nf.format(Math.round(v * 100) / 100));
const fmtHa = (v: number) => `${nf.format(Math.round(v))} ha`;
function fmtDur(s: number) {
  if (s < 10) return `${(Math.round(s * 10) / 10).toString()} s`;
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}
const amounts = (xs: { asset: string; amount: number }[]) => (xs.length ? xs.map((x) => `${compact(x.amount)} ${x.asset}`).join(" + ") : "0");

/** Clean axis maximum and ticks: 1/2/2.5/5 × 10^n. */
function niceScale(max: number, count = 4) {
  if (max <= 0) return { max: 1, ticks: [0, 1] };
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return { max: top, ticks };
}

function cellOutcome(c: MatrixCell): { key: keyof typeof STATUS; glyph: string; label: string } {
  if (c.state === "settled") return { key: "paid", glyph: "✓", label: "Paid to steward" };
  if (c.state === "refunded") return c.result === "cloud_gap" ? { key: "cloud", glyph: "☁", label: "Refunded · no clear imagery" } : { key: "loss", glyph: "!", label: "Refunded · forest loss flagged" };
  if (c.state === "failed") return { key: "failed", glyph: "×", label: "Failed" };
  return { key: "progress", glyph: "…", label: stateLabel(c.state) };
}

// ---------------------------------------------------------------- small building blocks

function Tip({ x, y, children, align = "center" }: { x: number; y: number; children: ReactNode; align?: "center" | "left" | "right" }) {
  return <div className={`st-tip st-tip--${align}`} style={{ left: x, top: y }} role="tooltip">{children}</div>;
}

function Legend({ items }: { items: { color: string; label: ReactNode; glyph?: string }[] }) {
  return (
    <div className="st-legend">
      {items.map((it, i) => (
        <span key={i}><i style={{ background: it.color }}>{it.glyph}</i>{it.label}</span>
      ))}
    </div>
  );
}

function ViewToggle({ value, onChange }: { value: "chart" | "table"; onChange: (v: "chart" | "table") => void }) {
  return <Segmented value={value} onChange={onChange} items={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />;
}

function Kpi({ icon, label, value, unit, sub, tone }: { icon: IconName; label: string; value: string; unit?: string; sub: ReactNode; tone?: Tone }) {
  return (
    <div className={`st-kpi ${tone ? `st-kpi--${tone}` : ""}`}>
      <div className="st-kpi__label"><Icon name={icon} size={14} />{label}</div>
      <div className="st-kpi__value">{value}{unit && <span>{unit}</span>}</div>
      <div className="st-kpi__sub">{sub}</div>
    </div>
  );
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(320);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.clientWidth > 0) setW(Math.max(240, Math.floor(el.clientWidth)));
    const ro = new ResizeObserver(([e]) => {
      if (e.contentRect.width > 0) setW(Math.max(240, Math.floor(e.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

// ---------------------------------------------------------------- outcomes by month (stacked columns)

const STACK: { key: "paid" | "refunded_loss" | "refunded_cloud" | "failed" | "in_progress"; color: string; label: string; glyph: string }[] = [
  { key: "paid", color: STATUS.paid, label: "Paid", glyph: "✓" },
  { key: "refunded_loss", color: STATUS.loss, label: "Refunded · forest loss", glyph: "!" },
  { key: "refunded_cloud", color: STATUS.cloud, label: "Refunded · no clear imagery", glyph: "☁" },
  { key: "failed", color: STATUS.failed, label: "Failed", glyph: "×" },
  { key: "in_progress", color: STATUS.progress, label: "In progress", glyph: "…" },
];

function MonthlyChart({ s }: { s: Stats }) {
  const rows = s.monthly ?? [];
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hov, setHov] = useState<number | null>(null);
  const H = 220, pad = { l: 32, r: 8, t: 22, b: 26 };
  const total = (r: (typeof rows)[number]) => STACK.reduce((a, k) => a + r[k.key], 0);
  const { max, ticks } = niceScale(Math.max(1, ...rows.map(total)));
  const iw = w - pad.l - pad.r, ih = H - pad.t - pad.b;
  const band = iw / Math.max(1, rows.length);
  const bw = Math.min(24, band * 0.56);
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  const used = STACK.filter((k) => rows.some((r) => r[k.key] > 0));
  return (
    <div ref={ref} className="st-chart" onMouseLeave={() => setHov(null)}>
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label="Payout periods per month by outcome">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} className={t === 0 ? "st-axis" : "st-grid"} />
            <text x={pad.l - 8} y={y(t) + 4} className="st-tick" textAnchor="end">{t}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cx = pad.l + band * i + band / 2;
          let acc = 0;
          const segs = STACK.filter((k) => r[k.key] > 0);
          const tot = total(r);
          return (
            <g key={r.month}>
              {hov === i && <rect x={cx - band / 2 + 2} y={pad.t} width={band - 4} height={ih} className="st-hoverband" />}
              {segs.map((k, j) => {
                const v = r[k.key];
                const y0 = y(acc), y1 = y(acc + v);
                acc += v;
                const top = j === segs.length - 1;
                const hgt = Math.max(0, y0 - y1 - (j > 0 ? 2 : 0)); // 2px surface gap between segments
                const yy = y1;
                const rr = Math.min(4, hgt / 2);
                return top
                  ? <path key={k.key} fill={k.color} d={`M${cx - bw / 2},${yy + hgt} V${yy + rr} Q${cx - bw / 2},${yy} ${cx - bw / 2 + rr},${yy} H${cx + bw / 2 - rr} Q${cx + bw / 2},${yy} ${cx + bw / 2},${yy + rr} V${yy + hgt} Z`} />
                  : <rect key={k.key} x={cx - bw / 2} y={yy} width={bw} height={hgt} fill={k.color} />;
              })}
              {tot > 0 && <text x={cx} y={y(tot) - 6} className="st-cap" textAnchor="middle">{tot}</text>}
              {(w >= 400 || i % 2 === 0 || i === rows.length - 1) && (
                <text x={cx} y={H - 8} className="st-tick" textAnchor="middle">{monthShort(r.month)}</text>
              )}
              <rect x={cx - band / 2} y={pad.t} width={band} height={ih + pad.b} fill="transparent"
                onMouseEnter={() => setHov(i)} onClick={() => setHov((cur) => (cur === i ? null : i))} />
            </g>
          );
        })}
      </svg>
      {hov !== null && rows[hov] && (
        <Tip x={Math.min(Math.max(pad.l + band * hov + band / 2, 90), w - 90)} y={pad.t}>
          <b>{monthName(rows[hov].month)}</b>
          {STACK.filter((k) => rows[hov][k.key] > 0).map((k) => (
            <span key={k.key} className="st-tip__row"><i style={{ background: k.color }}>{k.glyph}</i>{k.label}<em>{rows[hov][k.key]}</em></span>
          ))}
        </Tip>
      )}
      <Legend items={used.map((k) => ({ color: k.color, label: k.label, glyph: k.glyph }))} />
    </div>
  );
}

function MonthlyTable({ s }: { s: Stats }) {
  return (
    <div className="st-tablewrap">
      <table className="st-table">
        <thead><tr><th>Month</th>{STACK.map((k) => <th key={k.key} className="num">{k.label}</th>)}</tr></thead>
        <tbody>
          {(s.monthly ?? []).map((r) => (
            <tr key={r.month}><td>{monthName(r.month)}</td>{STACK.map((k) => <td key={k.key} className="num">{r[k.key]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- evidence source (tall segmented bar)

function SourceBar({ s }: { s: Stats }) {
  const parts = [
    { key: "optical", label: "Sentinel-2 optical", color: SOURCE.optical, v: s.sources.optical },
    { key: "radar", label: "Sentinel-1 radar fallback", color: SOURCE.radar, v: s.sources.radar },
    { key: "none", label: "No usable data", color: SOURCE.none, v: s.sources.none },
  ];
  const tot = parts.reduce((a, p) => a + p.v, 0);
  const [hov, setHov] = useState<string | null>(null);
  if (!tot) return <Empty icon="satellite" title="No decisions yet">Sources appear once periods are checked.</Empty>;
  const h = parts.find((p) => p.key === hov);
  return (
    <div className="st-seg" onMouseLeave={() => setHov(null)}>
      <div className="st-seg__bar" role="img" aria-label={parts.map((p) => `${p.label} ${p.v} (${Math.round((p.v / tot) * 100)}%)`).join(", ")}>
        {parts.filter((p) => p.v > 0).map((p) => {
          const share = p.v / tot;
          return (
            <div key={p.key} className="st-seg__part" style={{ flexGrow: p.v, background: p.color }} tabIndex={0}
              onMouseEnter={() => setHov(p.key)} onFocus={() => setHov(p.key)} onBlur={() => setHov(null)}
              onClick={() => setHov((cur) => (cur === p.key ? null : p.key))}>
              {share >= 0.16 && <span>{Math.round(share * 100)}%</span>}
            </div>
          );
        })}
      </div>
      <div className="st-seg__foot">
        {h ? <span><b>{h.label}</b> · {h.v} of {tot} decisions · {Math.round((h.v / tot) * 100)}%</span>
          : <span>{tot} decisions · Sentinel-1 radar takes over when under 60% of Sentinel-2 pixels are clear</span>}
      </div>
      <Legend items={parts.map((p) => ({ color: p.color, label: <>{p.label} <em className="st-dim">{p.v}</em></> }))} />
    </div>
  );
}

// ---------------------------------------------------------------- lock duration (dot strip)

function LatencyCard({ s }: { s: Stats }) {
  const { release, lock } = s.latency;
  return (
    <div className="st-lat">
      <div className="st-lat__row">
        <div>
          <div className="st-lat__label">Proof on CKB → paid</div>
          <div className="st-lat__value">{release.n ? fmtDur(release.median_s) : "–"}</div>
          <div className="st-lat__sub">median · p90 {release.n ? fmtDur(release.p90_s) : "–"} · {release.n} payouts{s.latency.refund?.n ? ` · refunds ${fmtDur(s.latency.refund.median_s)}` : ""}</div>
        </div>
        <div>
          <div className="st-lat__label">Funds locked → closed</div>
          <div className="st-lat__value">{lock.n ? fmtDur(lock.median_s) : "–"}</div>
          <div className="st-lat__sub">median · p90 {lock.n ? fmtDur(lock.p90_s) : "–"} · includes satellite check</div>
        </div>
      </div>
      {lock.n > 0 && lock.max_s > 0 && (
        <div className="st-range" aria-label={`Lock duration from ${fmtDur(lock.min_s)} to ${fmtDur(lock.max_s)}`}>
          <div className="st-range__track">
            <span className="st-range__iqr" style={{ left: `${(lock.median_s / lock.max_s) * 100}%`, width: `${((lock.p90_s - lock.median_s) / lock.max_s) * 100}%` }} />
            <span className="st-range__med" style={{ left: `${(lock.median_s / lock.max_s) * 100}%` }} />
          </div>
          <div className="st-range__ticks"><span>min {fmtDur(lock.min_s)}</span><span>median → p90</span><span>max {fmtDur(lock.max_s)}</span></div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- parcel × month matrix

function Matrix({ s, onOpen }: { s: Stats; onOpen: (parcelId: string, periodId: string) => void }) {
  const months = s.months ?? [];
  const rows = s.matrix ?? [];
  const [hov, setHov] = useState<{ r: MatrixRow; c: MatrixCell; x: number; y: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  if (!rows.length) return <Empty icon="layers" title="No periods yet">Run a payout period on a parcel to fill the matrix.</Empty>;
  return (
    <div className="st-matrix" ref={wrap} onMouseLeave={() => setHov(null)}>
      <div className="st-matrix__grid" style={{ gridTemplateColumns: `minmax(210px, 1.6fr) repeat(${months.length}, minmax(30px, 1fr))` }}>
        <span />
        {months.map((m) => <span key={m} className="st-matrix__mh">{monthShort(m)}</span>)}
        {rows.map((r) => {
          const l = parcelLabel(r.name);
          return [
            <span key={r.parcel_id} className="st-matrix__rh">
              <b>{l.title}</b>
              <em>{[l.country, r.forest_ha ? `${fmtHa(r.forest_ha)} forest` : fmtHa(r.area_ha)].filter(Boolean).join(" · ")}</em>
            </span>,
            ...r.cells.map((c, i) => {
              if (!c) return <span key={r.parcel_id + i} className="st-matrix__empty" aria-hidden="true" />;
              const o = cellOutcome(c);
              return (
                <button key={c.period_id} type="button" className={`st-matrix__cell is-${o.key}`} style={{ background: STATUS[o.key] }}
                  aria-label={`${l.title}, ${monthName(c.month)}: ${o.label}`}
                  onClick={() => onOpen(r.parcel_id, c.period_id)}
                  onMouseEnter={(e) => {
                    const b = (e.currentTarget as HTMLElement).getBoundingClientRect(), p = wrap.current!.getBoundingClientRect();
                    setHov({ r, c, x: b.left - p.left + b.width / 2, y: b.top - p.top });
                  }}
                  onFocus={(e) => {
                    const b = (e.currentTarget as HTMLElement).getBoundingClientRect(), p = wrap.current!.getBoundingClientRect();
                    setHov({ r, c, x: b.left - p.left + b.width / 2, y: b.top - p.top });
                  }}>
                  {o.glyph}
                </button>
              );
            }),
          ];
        })}
      </div>
      {hov && (() => {
        const o = cellOutcome(hov.c);
        const w = wrap.current?.clientWidth ?? 600;
        return (
          <Tip x={Math.min(Math.max(hov.x, 110), w - 110)} y={hov.y - 8} align="center">
            <b>{parcelLabel(hov.r.name).title} · {monthName(hov.c.month)}</b>
            <span className="st-tip__row"><i style={{ background: STATUS[o.key] }}>{o.glyph}</i>{o.label}</span>
            {hov.c.result && <span className="st-tip__row">Result: {RESULT_LABEL[hov.c.result] ?? humanize(hov.c.result)}</span>}
            {hov.c.loss_ha != null && <span className="st-tip__row">Forest loss <em>{hov.c.loss_ha} ha</em></span>}
            <span className="st-tip__row">Payment <em>{hov.c.amount} {hov.c.asset}</em></span>
            <span className="st-tip__hint">Click to open this period</span>
          </Tip>
        );
      })()}
      <Legend items={[
        { color: STATUS.paid, glyph: "✓", label: "Paid to steward" },
        { color: STATUS.loss, glyph: "!", label: "Refunded · forest loss" },
        { color: STATUS.cloud, glyph: "☁", label: "Refunded · no clear imagery" },
        { color: STATUS.progress, glyph: "…", label: "In progress" },
      ]} />
    </div>
  );
}

// ---------------------------------------------------------------- forest loss (lines)

function LossChart({ s }: { s: Stats }) {
  const months = s.months ?? [];
  const all = s.matrix ?? [];
  const series = all.map((r, i) => ({ r, color: SERIES[i % SERIES.length], vals: r.cells.map((c) => (c?.loss_ha ?? null)) }))
    .filter((x) => x.vals.some((v) => v != null)).slice(0, SERIES.length);
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hov, setHov] = useState<number | null>(null);
  const H = 220, pad = { l: 40, r: 16, t: 14, b: 26 };
  const { max, ticks } = niceScale(Math.max(1, ...series.flatMap((x) => x.vals.map((v) => v ?? 0))));
  const iw = w - pad.l - pad.r, ih = H - pad.t - pad.b;
  const x = (i: number) => pad.l + (months.length <= 1 ? iw / 2 : (iw * i) / (months.length - 1));
  const y = (v: number) => pad.t + ih - (v / max) * ih;
  if (!series.length) return <Empty icon="activity" title="No loss measurements yet" />;
  const path = (vals: (number | null)[]) => {
    let d = "", pen = false;
    vals.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d;
  };
  const pickAtClientX = (clientX: number, el: SVGRectElement) => {
    const bx = el.getBoundingClientRect();
    const rel = ((clientX - bx.left) / bx.width) * (months.length - 1);
    setHov(Math.max(0, Math.min(months.length - 1, Math.round(rel))));
  };
  const onMove = (e: React.MouseEvent<SVGRectElement>) => pickAtClientX(e.clientX, e.currentTarget);
  const onTouch = (e: React.TouchEvent<SVGRectElement>) => {
    if (e.touches[0]) pickAtClientX(e.touches[0].clientX, e.currentTarget);
  };
  // direct label only on the series the story is about: the one with the largest loss
  const top = series.reduce((a, b) => (Math.max(...b.vals.map((v) => v ?? 0)) > Math.max(...a.vals.map((v) => v ?? 0)) ? b : a));
  const topLast = top.vals.reduce<number>((acc, v, i) => (v != null ? i : acc), -1);
  return (
    <div ref={ref} className="st-chart" onMouseLeave={() => setHov(null)}>
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label="Forest loss detected per month, hectares">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} className={t === 0 ? "st-axis" : "st-grid"} />
            <text x={pad.l - 8} y={y(t) + 4} className="st-tick" textAnchor="end">{compact(t)}</text>
          </g>
        ))}
        {months.map((m, i) => (w >= 400 || i % 2 === 0 || i === months.length - 1) ? (
          <text key={m} x={x(i)} y={H - 8} className="st-tick" textAnchor="middle">{monthShort(m)}</text>
        ) : null)}
        {hov !== null && <line x1={x(hov)} x2={x(hov)} y1={pad.t} y2={pad.t + ih} className="st-cross" />}
        {series.map((sr) => <path key={sr.r.parcel_id} d={path(sr.vals)} fill="none" stroke={sr.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
        {series.map((sr) => {
          const i = hov ?? sr.vals.reduce<number>((acc, v, k) => (v != null ? k : acc), -1);
          const v = sr.vals[i];
          return v == null ? null : <circle key={sr.r.parcel_id} cx={x(i)} cy={y(v)} r={4} fill={sr.color} stroke="var(--surface)" strokeWidth={2} />;
        })}
        {hov === null && topLast >= 0 && (top.vals[topLast] ?? 0) > 0 && (
          <text x={Math.min(x(topLast), w - pad.r) - 8} y={y(top.vals[topLast]!) - 10} className="st-endlabel" textAnchor="end">
            {nf.format(top.vals[topLast]!)} ha
          </text>
        )}
        <rect x={pad.l} y={pad.t} width={iw} height={ih} fill="transparent"
          onMouseMove={onMove} onTouchStart={onTouch} onTouchMove={onTouch} onClick={onMove} />
      </svg>
      {hov !== null && (
        <Tip x={Math.min(Math.max(x(hov), 100), w - 100)} y={pad.t}>
          <b>{monthName(months[hov])}</b>
          {series.map((sr) => (
            <span key={sr.r.parcel_id} className="st-tip__row"><i style={{ background: sr.color }} />{parcelLabel(sr.r.name).title}<em>{sr.vals[hov] == null ? "–" : `${sr.vals[hov]} ha`}</em></span>
          ))}
        </Tip>
      )}
      <Legend items={series.map((sr) => ({ color: sr.color, label: parcelLabel(sr.r.name).title }))} />
    </div>
  );
}

function LossTable({ s }: { s: Stats }) {
  const months = s.months ?? [];
  return (
    <div className="st-tablewrap">
      <table className="st-table">
        <thead><tr><th>Parcel</th>{months.map((m) => <th key={m} className="num">{monthShort(m)}</th>)}</tr></thead>
        <tbody>
          {(s.matrix ?? []).map((r) => (
            <tr key={r.parcel_id}><td>{parcelLabel(r.name).title}</td>{r.cells.map((c, i) => <td key={i} className="num">{c?.loss_ha ?? "–"}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- escrow meter

function EscrowMeter({ s }: { s: Stats }) {
  const e = s.escrow;
  if (!e.count) return <Empty icon="lock" title="No escrow yet">Multi-month budgets lock CKB in a 2-of-2 multisig on CKB.</Empty>;
  return (
    <div className="st-escrow">
      <div className="st-escrow__nums">
        <div><span>Released to funder node</span><b>{compact(e.released_ckb)} <em>CKB</em></b></div>
        <div><span>Still locked on CKB</span><b>{compact(e.locked_ckb)} <em>CKB</em></b></div>
      </div>
      <div className="st-meter" role="img" aria-label={`${e.tranches} of ${e.months} monthly releases sent`}>
        {Array.from({ length: e.months }, (_, i) => <span key={i} className={i < e.tranches ? "on" : ""} />)}
      </div>
      <div className="st-escrow__foot">{e.tranches} of {e.months} monthly releases sent · {e.active} active escrow{e.active === 1 ? "" : "s"} · funder holds a pre-signed refund</div>
    </div>
  );
}

// ---------------------------------------------------------------- page

export default function StatsPage({ onOpenPeriod, onOpenParcel }: { onOpenPeriod: (parcelId: string, periodId: string) => void; onOpenParcel: (id: string) => void }) {
  const [s, setS] = useState<Stats | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [mView, setMView] = useState<"chart" | "table">("chart");
  const [lView, setLView] = useState<"chart" | "table">("chart");
  const load = () => {
    setLoading(true);
    api.stats().then((x) => { setS(x); setErr(""); }).catch((e) => setErr(String(e.message ?? e))).finally(() => setLoading(false));
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);

  const closed = s ? s.periods.paid + s.periods.refunded_loss + s.periods.refunded_cloud : 0;
  const rate = s && closed ? Math.round((s.periods.paid / closed) * 100) : null;

  return (
    <div className="st-page">
      <div className="st-wrap">
        <header className="st-head">
          <div>
            <div className="eyebrow">Impact report · CKB testnet</div>
            <h1>Forest payouts, verified from space</h1>
            <p>Every number below is read live from Keepwood's ledger: payout periods locked in Fiber hold invoices, satellite evidence anchored on CKB, and what was paid or refunded.</p>
          </div>
          <div className="st-head__meta">
            {s && <span className="st-dim">Updated <Timestamp value={s.generated_at} year={false} tz /></span>}
            <IconButton icon="refresh" label="Refresh" size="sm" variant="outline" onClick={load} disabled={loading} />
          </div>
        </header>

        {err && !s && <Alert tone="danger" title="Could not load stats">{err === "HTTP 404" || err.includes("404") ? "Statistics are temporarily unavailable. Please try again later." : err}</Alert>}
        {!s && !err && <LoadingBlock lines={6} />}

        {s && (
          <div className={loading ? "st-body is-loading" : "st-body"}>
            <section className="st-hero">
              <div className="st-hero__main">
                <div className="st-hero__label"><Icon name="zap" size={15} /> Fiber release time</div>
                <div className="st-hero__value">{s.latency.release.n ? fmtDur(s.latency.release.median_s) : "–"}</div>
                <div className="st-hero__sub">Median time from proof anchored on CKB to the steward being paid, across {s.latency.release.n} payouts.{s.latency.lock.n ? ` The full cycle, from funds locked through the satellite check to payout or refund, takes ${fmtDur(s.latency.lock.median_s)}.` : ""} Funds stay in a hold invoice until then; no custodian, no batch run.</div>
              </div>
              <div className="st-hero__flow" aria-label="How a payout closes">
                {[
                  { icon: "lock" as IconName, t: "Locked", d: "hold invoice" },
                  { icon: "satellite" as IconName, t: "Checked", d: "Sentinel-2 / -1" },
                  { icon: "hash" as IconName, t: "Anchored", d: "report hash on CKB" },
                  { icon: "zap" as IconName, t: "Paid", d: s.latency.release.n ? `in ${fmtDur(s.latency.release.median_s)}` : "or refunded" },
                ].map((f, i) => (
                  <div key={f.t} className="st-hero__step"><span><Icon name={f.icon} size={14} /></span><b>{f.t}</b><em>{f.d}</em>{i < 3 && <i aria-hidden="true" />}</div>
                ))}
              </div>
            </section>

            <section className="st-kpis">
              <Kpi icon="layers" label="Monitored area" value={compact(s.parcels.area_ha)} unit="ha" sub={<>{s.parcels.total} parcels · {fmtHa(s.parcels.forest_ha)} baseline forest</>} />
              <Kpi icon="calendar" label="Payout periods" value={nf.format(s.periods.total)} sub={<>{s.periods.paid} paid · {s.periods.refunded_loss + s.periods.refunded_cloud} refunded · {s.periods.in_progress} in progress</>} />
              <Kpi icon="coins" label="Paid to stewards" value={amounts(s.paid_out)} sub={<>Refunded to funders: {amounts(s.refunded)}</>} tone="success" />
              <Kpi icon="checkCircle" label="Verified and paid" value={rate == null ? "–" : `${rate}`} unit={rate == null ? undefined : "%"} sub={<>of {closed} closed periods; the rest refunded automatically</>} />
              <Kpi icon="hash" label="Proofs on CKB" value={`${s.analyses.anchored}`} unit={`/ ${s.analyses.done}`} sub="report hashes anchored before any funds moved" />
              <Kpi icon="tree" label="Carbon stock (estimate)" value={compact(s.carbon.stock_tco2e)} unit="tCO2e" sub={<>IPCC Tier 1 defaults · not a carbon credit{s.carbon.emitted_tco2e ? ` · ≈${compact(s.carbon.emitted_tco2e)} emitted in flagged periods` : ""}</>} />
              <Kpi icon="network" label="Steward-run nodes" value={nf.format(s.periods.own_node)} unit="periods" sub="paid to a steward-run Fiber node that issued its own hold invoice" />
              <Kpi icon="wallet" label="CKB escrow budget" value={`${s.escrow.tranches}`} unit={`/ ${s.escrow.months || 0} releases`} sub={<>{compact(s.escrow.released_ckb)} CKB released · {compact(s.escrow.locked_ckb)} CKB locked</>} />
            </section>

            <section className="st-row st-row--2-1">
              <Card title="Outcomes by month" icon="activity" subtitle="Payout periods by start month; each one is either paid or refunded"
                actions={<ViewToggle value={mView} onChange={setMView} />}>
                {mView === "chart" ? <MonthlyChart s={s} /> : <MonthlyTable s={s} />}
              </Card>
              <div className="st-stack">
                <Card title="Satellite data source" icon="satellite" subtitle="Which sensor decided each check">
                  <SourceBar s={s} />
                </Card>
                <Card title="Time to settle" icon="zap" subtitle="From the ledger's event log">
                  <LatencyCard s={s} />
                </Card>
              </div>
            </section>

            <Card title="Parcel × month" icon="layers" subtitle="One cell per payout period. Tap or hover for details, select to open.">
              <Matrix s={s} onOpen={onOpenPeriod} />
            </Card>

            <section className="st-row st-row--2-1">
              <Card title="Forest loss detected" icon="alertCircle" subtitle="Hectares of new forest loss vs the 3-year seasonal baseline"
                actions={<ViewToggle value={lView} onChange={setLView} />}>
                {lView === "chart" ? <LossChart s={s} /> : <LossTable s={s} />}
              </Card>
              <Card title="Multi-month escrow" icon="lock" subtitle="2-of-2 multisig on CKB with a pre-signed refund">
                <EscrowMeter s={s} />
              </Card>
            </section>

            <Card title="Latest on-chain proofs (CKB)" icon="hash" subtitle="Each verification report is hashed (SHA-256) and anchored on CKB testnet; anyone can re-hash and verify it independently">
              {(s.anchors ?? []).length === 0 ? <Empty icon="hash" title="Nothing anchored yet" /> : (
                <div className="st-tablewrap">
                  <table className="st-table st-table--rows">
                    <thead><tr><th>Parcel</th><th>Monitored period</th><th>Anchored at</th><th>Result</th><th>Report hash (SHA-256)</th><th>CKB tx</th></tr></thead>
                    <tbody>
                      {(s.anchors ?? []).map((a) => (
                        <tr key={a.analysis_id}>
                          <td><button type="button" className="st-link" onClick={() => onOpenParcel(a.parcel_id)}>{parcelLabel(a.parcel_name).title}</button></td>
                          <td className="num">{fmtDate(a.period_start)} → {fmtDate(a.period_end)}</td>
                          <td className="num"><Timestamp value={a.at} year={false} /></td>
                          <td><ResultPill result={a.result} /></td>
                          <td><Hash value={a.bundle_sha256} n={6} /></td>
                          <td><Hash value={a.anchor_tx} n={6} href={a.explorer_tx} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <p className="st-note">
              <Icon name="info" size={13} /> Demo on CKB testnet with SUSD, a test stablecoin with no value. Results come from public satellite data with demo thresholds and are not validated in the field.
              Carbon figures are IPCC default estimates for context, not credits. Every CKB transaction above opens in the public explorer.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function ResultPill({ result }: { result: string }) {
  const tone: Tone = result === "needs_review" ? "danger" : result === "cloud_gap" ? "warning" : "success";
  return <Badge tone={tone} icon={tone === "success" ? "check" : tone === "danger" ? "alert" : "cloud"}>{RESULT_LABEL[result] ?? humanize(result)}</Badge>;
}
