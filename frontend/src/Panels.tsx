import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  API_URL, Analysis, AssetInfo, JobProgress, Layers, Escrow, Page, Parcel, Period, PeriodState, RESULT_LABEL, Status, api, eventLabel, humanize, stateLabel, isBusyAnalysis, isBusyPeriod,
  parcelLabel, stacItemUrl,
} from "./api";
import {
  Alert, Badge, Button, Card, DatePicker, Empty, Field, FileButton, Hash, Icon, IconButton, IconName, KV, LinkButton, LoadingBlock, NumberInput,
  Pagination, Segments, Select, Stat, Switch, Tabs, Timestamp, Tone, fmtDate, localTzLabel, monthRange, periodDays, rollingRange, useToast,
} from "./ui";
import { VerifyResult, verifyAnchor } from "./verify";

const EXPLORER = "https://testnet.explorer.nervos.org/transaction/";
const fmtHa = (n?: number | null) => (n == null ? "–" : n.toLocaleString("en-US", { maximumFractionDigits: 1 }) + " ha");
const fmtT = (n?: number | null) => (n == null ? "–" : n >= 10000 ? `${(n / 1000).toLocaleString("en-US", { maximumFractionDigits: 0 })}k` : n.toLocaleString("en-US"));
const pct = (n?: number | null) => (n == null ? "–" : Math.round(n * 100) + "%");
const range = (a: string, b: string) => `${fmtDate(a)} → ${fmtDate(b)}`;

export function resultTone(result?: string): Tone {
  if (!result) return "neutral";
  if (result.startsWith("verified")) return "success";
  if (result === "needs_review") return "danger";
  return "neutral";
}

export function ResultBadge({ result, job }: { result?: string; job?: string }) {
  if (job === "queued" || job === "running") return <Badge tone="info" dot pulse>{job === "queued" ? "Queued" : "Analyzing"}</Badge>;
  if (job === "failed") return <Badge tone="danger" icon="x">Failed</Badge>;
  if (!result) return null;
  const tone = resultTone(result);
  return <Badge tone={tone} icon={tone === "success" ? "check" : tone === "danger" ? "alert" : "cloud"}>{RESULT_LABEL[result] ?? humanize(result)}</Badge>;
}

function stateTone(s: PeriodState): Tone {
  if (s === "settled") return "success";
  if (s === "refunded" || s === "withheld") return "warning";
  if (s === "failed") return "danger";
  return "info";
}

export function StateBadge({ state }: { state: PeriodState }) {
  const tone = stateTone(state);
  return <Badge tone={tone} dot pulse={tone === "info"}>{stateLabel(state)}</Badge>;
}

const Tx = ({ hash }: { hash: string }) => <Hash value={hash} href={EXPLORER + hash} />;

// ---------------------------------------------------------------- amounts

const fmtAmt = (p: Period) => `${+p.amount.toFixed(4)} ${p.asset}`;
function sumByAsset(ps: Period[]): string {
  const t: Record<string, number> = {};
  for (const p of ps) t[p.asset] = (t[p.asset] ?? 0) + p.amount;
  return Object.entries(t).map(([a, v]) => `${+v.toFixed(2)} ${a}`).join(" + ");
}

function Head({ eyebrow, title, badge, children }: { eyebrow: ReactNode; title: ReactNode; badge?: ReactNode; children?: ReactNode }) {
  return (
    <div className="head">
      <div className="kw-eyebrow">{eyebrow}</div>
      <h2>{title}</h2>
      {badge && <div className="head__row">{badge}</div>}
      {children}
    </div>
  );
}

/** Long text clamped to two lines with a More / Less toggle (only when it actually overflows). */
function ClampText({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setOver(el.scrollHeight > el.clientHeight + 1);
  }, [children, open]);
  return (
    <div className="clamp">
      <p ref={ref} className={open ? "" : "clamp-2"}>{children}</p>
      {(over || open) && <button type="button" className="clamp__btn" onClick={() => setOpen(!open)}>{open ? "Less" : "More"}</button>}
    </div>
  );
}

function ErrorState({ msg }: { msg: string }) {
  return <div className="panel-body"><Alert tone="danger" title="Could not load">{msg}</Alert></div>;
}

export function analysisToJob(a: Analysis, parcelName = ""): JobProgress {
  if (a.progress) return a.progress;
  const startedMs = Date.parse(a.created_at);
  const elapsed = Number.isFinite(startedMs) ? Math.max(0, (Date.now() - startedMs) / 1000) : 0;
  const queued = a.job === "queued";
  const done = a.job === "done";
  const failed = a.job === "failed";
  return {
    id: a.id,
    kind: "analysis",
    analysis_id: a.id,
    parcel_id: a.parcel_id,
    parcel_name: parcelName,
    period_start: a.period_start,
    period_end: a.period_end,
    state: a.job,
    stage: done ? "done" : failed ? "failed" : queued ? "queued" : "s2_period",
    pct: done ? 100 : queued ? 5 : 35,
    message: done
      ? `${RESULT_LABEL[a.result] ?? humanize(a.result)}${a.reason ? `: ${a.reason}` : ""}`
      : failed
        ? a.error || "Satellite check failed"
        : queued
          ? "Queued — starting Sentinel-2 / Sentinel-1 / Landsat query..."
          : "Fetching & processing Sentinel-2 optical, Sentinel-1 radar, and Landsat imagery...",
    started_at: a.created_at,
    updated_at: a.updated_at,
    elapsed_s: elapsed,
    steps: [
      {
        ts: a.updated_at || a.created_at,
        stage: queued ? "queued" : "s2_period",
        pct: queued ? 5 : 35,
        message: queued
          ? "Analysis queued on server; waiting for satellite worker..."
          : "Satellite worker is fetching scenes from Microsoft Planetary Computer...",
      },
    ],
  };
}

export function periodToJob(p: Period, parcelName = ""): JobProgress {
  if (p.progress) return p.progress;
  if (p.analysis?.progress) return p.analysis.progress;
  const startedMs = Date.parse(p.created_at);
  const elapsed = Number.isFinite(startedMs) ? Math.max(0, (Date.now() - startedMs) / 1000) : 0;
  const stageMap: Record<string, { stage: string; pct: number; msg: string }> = {
    created: { stage: "queued", pct: 4, msg: "Opening payout period..." },
    awaiting_invoice: { stage: "hold_invoice", pct: 6, msg: "Waiting for steward hold invoice..." },
    invoice_created: { stage: "hold_invoice", pct: 10, msg: "Hold invoice issued; locking funds on Fiber..." },
    funds_held: { stage: "funds_held", pct: 16, msg: "Funds locked in channel; starting satellite check..." },
    analyzing: { stage: "s2_period", pct: 48, msg: "Fetching Sentinel-2 optical, Sentinel-1 radar & Landsat imagery..." },
    analyzed: { stage: "anchor", pct: 84, msg: "Satellite check done; anchoring SHA-256 hash on CKB..." },
    anchored: { stage: "settle", pct: 94, msg: "Anchored on CKB; settling or refunding Fiber hold invoice..." },
  };
  const busy = isBusyPeriod(p.state);
  const cur = stageMap[p.state] ?? {
    stage: p.state === "failed" ? "failed" : "done",
    pct: p.state === "failed" ? 0 : 100,
    msg: p.error || stateLabel(p.state),
  };
  const steps = (p.events ?? []).slice(-12).map((ev) => ({
    ts: ev.ts,
    stage: ev.kind,
    pct: cur.pct,
    message: `${eventLabel(ev.kind)}: ${ev.detail}`,
  }));
  return {
    id: p.id,
    kind: "period",
    period_id: p.id,
    analysis_id: p.analysis_id || undefined,
    parcel_id: p.parcel_id,
    parcel_name: parcelName,
    period_start: p.period_start,
    period_end: p.period_end,
    state: p.state === "failed" ? "failed" : busy ? "running" : "done",
    stage: cur.stage,
    pct: cur.pct,
    message: cur.msg,
    started_at: p.created_at,
    updated_at: p.updated_at,
    elapsed_s: elapsed,
    steps,
  };
}

// ---------------------------------------------------------------- parcel panel

export function ParcelPanel(props: {
  parcel: Parcel;
  assets?: AssetInfo[];
  activeJobs?: JobProgress[];
  onOpenAnalysis: (id: string, initial?: Analysis) => void;
  onOpenPeriod: (id: string, initial?: Period) => void;
  onJobStarted?: (job: JobProgress) => void;
  onResult: (parcelId: string, result: string) => void;
}) {
  const { parcel } = props;
  const toast = useToast();
  const [tab, setTab] = useState<"overview" | "payouts" | "analyses" | "escrow">("overview");
  const [editing, setEditing] = useState(false);
  const [escrows, setEscrows] = useState<Escrow[]>([]);
  const [recent, setRecent] = useState<Period[] | null>(null); // timeline: latest periods, oldest first
  const [pPage, setPPage] = useState(0);
  const [aPage, setAPage] = useState(0);
  const [periods, setPeriods] = useState<Page<Period> | null>(null);
  const [analyses, setAnalyses] = useState<Page<Analysis> | null>(null);
  const [paging, setPaging] = useState(false);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);

  const isPreset = parcel.kind === "preset";
  const label = parcelLabel(parcel.name);
  const initRange = monthRange(1);
  const [start, setStart] = useState(initRange.start);
  const [end, setEnd] = useState(initRange.end);
  const [anchorCheck, setAnchorCheck] = useState(false);
  const [amount, setAmount] = useState(0.5);
  const payable = (props.assets ?? []).filter((a) => a.route_ready);
  const [asset, setAsset] = useState("");
  const cur = payable.find((a) => a.symbol === asset) ?? payable.find((a) => a.symbol !== "CKB") ?? payable[0];
  const maxAmt = cur?.max_per_period ?? 50;
  const [busy, setBusy] = useState<"" | "period" | "analysis">("");
  const [recheckId, setRecheckId] = useState("");
  useEffect(() => { if (amount > maxAmt) setAmount(maxAmt); }, [maxAmt, amount]);

  useEffect(() => { setPPage(0); setAPage(0); setRecent(null); setPeriods(null); setAnalyses(null); setTab("overview"); setEditing(false); }, [parcel.id]);
  useEffect(() => {
    let alive = true;
    api.escrows(parcel.id).then((l) => alive && setEscrows(l)).catch(() => alive && setEscrows([]));
    return () => { alive = false; };
  }, [parcel.id, tick]);
  const escrow = escrows.find((x) => x.state === "active" || x.state === "funding") ?? escrows.find((x) => x.state !== "failed");
  useEffect(() => {
    let alive = true;
    Promise.all([
      api.periodsPage(parcel.id, TIMELINE_N, 0),
      api.periodsPage(parcel.id, PAGE_SIZE, pPage * PAGE_SIZE),
      api.analysesPage(parcel.id, PAGE_SIZE, aPage * PAGE_SIZE),
    ])
      .then(([r, p, a]) => {
        if (!alive) return;
        setRecent([...r.items].reverse());
        setPeriods(p);
        setAnalyses(a);
        // a page past the end (items deleted meanwhile): step back to the last page
        if (!p.items.length && p.total && pPage) setPPage(Math.ceil(p.total / PAGE_SIZE) - 1);
        if (!a.items.length && a.total && aPage) setAPage(Math.ceil(a.total / PAGE_SIZE) - 1);
        const last = aPage === 0 ? a.items.find((x) => x.job === "done") : undefined;
        if (last) props.onResult(parcel.id, last.result);
      })
      .catch((e) => alive && setErr(String(e.message ?? e)))
      .finally(() => alive && setPaging(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parcel.id, tick, pPage, aPage]);

  const list = periods?.items ?? [];
  const aList = analyses?.items ?? [];
  const working = [...(recent ?? []), ...list].some((p) => isBusyPeriod(p.state)) || aList.some(isBusyAnalysis);
  const goPage = (set: (n: number) => void) => (n: number) => { setPaging(true); set(n); };
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => setTick((x) => x + 1), 3000);
    return () => clearInterval(t);
  }, [working]);

  const days = periodDays(start, end);
  const rangeErr = end <= start ? "End date must be after start date." : days > 120 ? "Period is limited to 120 days." : "";
  async function run(kind: "period" | "analysis") {
    if (rangeErr) return;
    setBusy(kind);
    setErr("");
    try {
      if (kind === "period") {
        const p = await api.runPeriod(parcel.id, start, end, cur?.symbol ?? "CKB", amount);
        toast({ tone: "success", title: "Payout period started", text: `${amount} ${cur?.symbol ?? "CKB"} locked in a Fiber hold invoice.` });
        props.onJobStarted?.(periodToJob(p, parcel.name));
        props.onOpenPeriod(p.id, p);
      } else {
        const an = await api.runAnalysis(parcel.id, start, end, anchorCheck);
        toast({ tone: "info", title: "Satellite check started", text: "Streaming satellite processing progress live." });
        props.onJobStarted?.(analysisToJob(an, parcel.name));
        props.onOpenAnalysis(an.id, an);
      }
      setTick((x) => x + 1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function rerunCheck(a: Analysis) {
    setRecheckId(a.id);
    try {
      const fresh = await api.runAnalysis(parcel.id, a.period_start, a.period_end, false);
      toast({ tone: "info", title: "Re-analysis started", text: `${range(a.period_start, a.period_end)}` });
      props.onJobStarted?.(analysisToJob(fresh, parcel.name));
      props.onOpenAnalysis(fresh.id, fresh);
    } catch (e) {
      toast({ tone: "danger", title: "Re-analysis failed", text: (e as Error).message });
    } finally {
      setRecheckId("");
    }
  }

  const options = (payable.length ? payable : [{ symbol: "CKB", max_per_period: 50 } as AssetInfo]).map((a) => ({
    value: a.symbol,
    label: <span className="row gap"><Icon name={a.symbol === "CKB" ? "hash" : "coins"} size={14} />{a.symbol}</span>,
    description: a.symbol === "CKB" ? `Native CKB · max ${a.max_per_period} per period` : `Stablecoin (xUDT) · max ${a.max_per_period} per period`,
  }));

  return (
    <div className="panel-body">
      <Head eyebrow={`${isPreset ? "Reference site" : "Your parcel"} · ${fmtHa(parcel.area_ha)}`} title={label.title}
        badge={<>
          {label.country && <Badge tone="neutral">{label.country}</Badge>}
          {label.role && <Badge tone={label.role.toLowerCase().includes("loss") || label.role.toLowerCase().includes("clearing") ? "danger" : "success"}>{label.role}</Badge>}
          {!isPreset && <Badge tone="neutral" icon="pen">Drawn on map</Badge>}
        </>}>
        {parcel.note && <ClampText>{parcel.note}</ClampText>}
      </Head>

      <Tabs value={tab} onChange={setTab} items={[
        { value: "overview", label: "Overview" },
        { value: "payouts", label: "Payouts", count: periods?.total ?? 0 },
        { value: "analyses", label: "Checks", count: analyses?.total ?? 0 },
        ...(escrow ? [{ value: "escrow" as const, label: "Escrow" }] : []),
      ]} />

      {tab === "overview" && (
        <>
          {(() => {
            const liveForParcel: { job: JobProgress; onOpen: () => void }[] = [];
            const seen = new Set<string>();
            for (const j of props.activeJobs ?? []) {
              if (j.parcel_id !== parcel.id || (j.state !== "running" && j.state !== "queued")) continue;
              seen.add(j.id);
              if (j.analysis_id) seen.add(j.analysis_id);
              if (j.period_id) seen.add(j.period_id);
              liveForParcel.push({
                job: j,
                onOpen: () => (j.kind === "period" && j.period_id ? props.onOpenPeriod(j.period_id) : props.onOpenAnalysis(j.analysis_id || j.id)),
              });
            }
            for (const p of list) {
              if (!isBusyPeriod(p.state) || seen.has(p.id)) continue;
              seen.add(p.id);
              liveForParcel.push({ job: periodToJob(p, parcel.name), onOpen: () => props.onOpenPeriod(p.id, p) });
            }
            for (const a of aList) {
              if (!isBusyAnalysis(a) || seen.has(a.id)) continue;
              seen.add(a.id);
              liveForParcel.push({ job: analysisToJob(a, parcel.name), onOpen: () => props.onOpenAnalysis(a.id, a) });
            }
            if (!liveForParcel.length) return null;
            return (
              <div className="stack-sm">
                {liveForParcel.map(({ job, onOpen }) => (
                  <button key={job.id} type="button" className="live-banner" onClick={onOpen}>
                    <div className="live-banner__top">
                      <span className="row gap">
                        <span className="live-spin" />
                        <b>{job.kind === "period" ? "Payout running" : "Satellite check running"}</b>
                      </span>
                      <Badge tone="info" dot pulse>{job.pct}%</Badge>
                    </div>
                    <div className="live-banner__meta">{range(job.period_start, job.period_end)} · click to watch live →</div>
                    <div className="live-bar live-bar--sm">
                      <span style={{ width: `${Math.max(4, Math.min(100, job.pct))}%` }} />
                    </div>
                    <div className="live-banner__msg">{job.message}</div>
                  </button>
                ))}
              </div>
            );
          })()}

          <Timeline periods={recent ?? []} onOpen={props.onOpenPeriod} />

          <Card title="Run payout or forest check" icon="zap"
            subtitle={days > 0 ? `Monitored window · ${days} days` : "Pick a monitored window"}
            actions={<Button variant="ghost" size="sm" icon={editing ? "check" : "pen"} onClick={() => setEditing(!editing)}>{editing ? "Done" : "Edit"}</Button>}>
            {editing ? (
              <div className="stack-sm">
                <div className="preset-chips">
                  {[
                    { label: "Last month", r: monthRange(1) },
                    { label: "2 months ago", r: monthRange(2) },
                    { label: "Last 30 days", r: rollingRange(30) },
                  ].map((q) => (
                    <button key={q.label} type="button" className={`kw-chip ${start === q.r.start && end === q.r.end ? "is-on" : ""}`}
                      onClick={() => { setStart(q.r.start); setEnd(q.r.end); }}>{q.label}</button>
                  ))}
                </div>
                <div className="grid-form">
                  <Field label="Period start"><DatePicker value={start} onChange={setStart} /></Field>
                  <Field label="Period end" error={rangeErr || undefined}><DatePicker value={end} onChange={setEnd} min={start} /></Field>
                  <Field label="Amount" hint={`Max ${maxAmt} ${cur?.symbol ?? "CKB"} on testnet`}>
                    <NumberInput value={amount} onChange={setAmount} min={0.01} max={maxAmt} step={0.1} suffix={cur?.symbol ?? "CKB"} />
                  </Field>
                  <Field label="Asset">
                    <Select value={cur?.symbol ?? "CKB"} options={options} onChange={setAsset} />
                  </Field>
                </div>
                <Switch checked={anchorCheck} onChange={setAnchorCheck} label="Anchor proof on CKB automatically"
                  description="Applies to “Check forest only” (payout periods always anchor on CKB)" />
              </div>
            ) : (
              <button type="button" className="summary" onClick={() => setEditing(true)} title="Change monitored dates, amount or asset">
                <span><Icon name="calendar" size={14} />{range(start, end)}</span>
                <span className="mono">{amount} {cur?.symbol ?? "CKB"}</span>
              </button>
            )}
            {rangeErr && !editing && <Alert tone="danger">{rangeErr}</Alert>}
            <div className="grid-2">
              <Button variant="primary" icon="zap" loading={busy === "period"} disabled={!!busy || !!rangeErr} onClick={() => run("period")}
                title="Lock the payout in a Fiber hold invoice, check the forest, then pay the steward or refund the funder">Run payout</Button>
              <Button variant="outline" icon="satellite" loading={busy === "analysis"} disabled={!!busy || !!rangeErr} onClick={() => run("analysis")}
                title="Check the forest for this period without locking funds">Check forest only</Button>
            </div>
            {err && <Alert tone="danger" title="Request failed" onClose={() => setErr("")}>{err}</Alert>}
          </Card>

          {escrow && (
            <button type="button" className="mini" onClick={() => setTab("escrow")}>
              <span className="mini__icon"><Icon name="lock" size={14} /></span>
              <span className="mini__main">
                <b>Budget escrow · {escrow.released}/{escrow.months} monthly releases sent</b>
                <em>{escrow.balance_ckb.toFixed(2)} CKB locked on CKB</em>
              </span>
              <Icon name="chevronRight" size={15} />
            </button>
          )}
        </>
      )}

      {tab === "escrow" && escrow && <EscrowCard e={escrow} />}

      {tab === "overview" || tab === "escrow" ? null : periods === null && !err ? <LoadingBlock lines={3} /> : tab === "payouts" ? (
        list.length === 0 && !periods?.total ? <Empty icon="coins" title="No payout periods yet">Run a payout period above to lock a payment and check this parcel.</Empty> : (
          <>
          <ul className={`rows ${paging ? "is-paging" : ""}`}>
            {list.map((p) => (
              <li key={p.id}>
                <button className="rowitem" onClick={() => props.onOpenPeriod(p.id)}>
                  <span className="rowitem__main">
                    <span className="rowitem__title">{range(p.period_start, p.period_end)}</span>
                    <span className="rowitem__meta">
                      {fmtAmt(p)} · {p.analysis?.result ? RESULT_LABEL[p.analysis.result] ?? humanize(p.analysis.result) : "awaiting result"}
                      {p.steward_mode === "own_node" ? " · steward node" : ""} · <Timestamp value={p.created_at} year={false} />
                    </span>
                  </span>
                  <StateBadge state={p.state} />
                </button>
              </li>
            ))}
          </ul>
          <Pagination page={pPage} pageSize={PAGE_SIZE} total={periods?.total ?? 0} onChange={goPage(setPPage)} busy={paging} />
          </>
        )
      ) : aList.length === 0 && !analyses?.total ? <Empty icon="satellite" title="No checks yet">Use "Check forest only" to inspect any period since 2018 without locking funds.</Empty> : (
        <>
        <ul className={`rows ${paging ? "is-paging" : ""}`}>
          {aList.map((a) => (
            <li key={a.id} className="rowwrap">
              <button className="rowitem" onClick={() => props.onOpenAnalysis(a.id)}>
                <span className="rowitem__main">
                  <span className="rowitem__title">{range(a.period_start, a.period_end)}</span>
                  <span className="rowitem__meta">
                    {isBusyAnalysis(a) && a.progress
                      ? `${a.progress.pct}% · ${a.progress.message}`
                      : <>Checked <Timestamp value={a.updated_at} year={false} /> · {a.anchor_tx ? "Anchored on CKB" : "Not anchored"}</>}
                  </span>
                </span>
                <ResultBadge result={a.result} job={a.job} />
              </button>
              <IconButton icon="refresh" size="sm" variant="ghost" label={`Re-analyze ${range(a.period_start, a.period_end)}`}
                disabled={recheckId === a.id} onClick={() => rerunCheck(a)} />
            </li>
          ))}
        </ul>
        <Pagination page={aPage} pageSize={PAGE_SIZE} total={analyses?.total ?? 0} onChange={goPage(setAPage)} busy={paging} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- escrow (multi-month budget on CKB L1)

const ESCROW_STATE: Record<Escrow["state"], { label: string; tone: Tone }> = {
  funding: { label: "Funding", tone: "info" },
  active: { label: "Active", tone: "success" },
  empty: { label: "Fully released", tone: "neutral" },
  refunded: { label: "Refunded", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
};

function EscrowCard({ e }: { e: Escrow }) {
  const toast = useToast();
  const [open, setOpen] = useState<Escrow | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setOpen(null);
    api.escrow(e.id).then(setOpen).catch(() => undefined);
  }, [e.id, e.released, e.state]);
  const due = new Date(e.deadline);
  const past = Date.now() > due.getTime();
  const st = ESCROW_STATE[e.state] ?? { label: humanize(e.state), tone: "neutral" as Tone };
  async function refund() {
    setBusy(true);
    try { const r = await api.refundEscrow(e.id); toast({ tone: "success", title: "Refund broadcast", text: r.tx }); }
    catch (x) { toast({ tone: "danger", title: "Refund rejected", text: (x as Error).message }); }
    finally { setBusy(false); }
  }
  return (
    <Card title="Budget escrow" subtitle="2-of-2 multisig on CKB" icon="lock" tone="accent"
      actions={<Badge tone={st.tone} dot pulse={e.state === "funding"}>{st.label}</Badge>}>
      <div className="stack-sm">
        <div className="row between small"><span className="dim">Monthly releases</span><span className="mono">{e.released}/{e.months}</span></div>
        <Segments total={e.months} done={e.released} label={`${e.released} of ${e.months} monthly releases sent`} />
      </div>
      <div className="grid-2">
        <Stat label="Locked now" value={e.balance_ckb.toFixed(2)} unit="CKB" sub={`of ${e.total_ckb.toFixed(2)} CKB`} />
        <Stat label="Per verified month" value={e.tranche_ckb} unit="CKB" sub={<>refund after {fmtDate(e.deadline.slice(0, 10))}</>} />
      </div>
      <div className="row gap wrap">
        {e.has_refund_tx && <LinkButton variant="outline" size="sm" icon="download" href={api.refundTxUrl(e.id)} download>Download refund tx (JSON)</LinkButton>}
        {e.state === "active" && past && <Button variant="secondary" size="sm" icon="refresh" loading={busy} onClick={refund}>Broadcast refund</Button>}
      </div>
      <Disclosure title="On-chain details">
        <div className="disclosure-body">
          <KV items={[
            ["Multisig address", <Hash value={e.multisig_address} n={8} />],
            e.cell_tx ? ["On-chain escrow", <Tx hash={e.cell_tx} />] : null,
            ["Refund unlocks at", <>Block <span className="mono">{e.deadline_block.toLocaleString("en-US")}</span> <span className="muted">≈ <Timestamp value={e.deadline} tz /></span></>],
            ["Rule", "Pre-signed refund to the funder, valid on chain after the unlock block. Flagged or cloudy months release nothing."],
          ]} />
        </div>
      </Disclosure>
      {open?.events && open.events.length > 0 && (
        <Disclosure title="Activity" count={open.events.length}>
          <div className="disclosure-body"><EventLog events={open.events.slice(-6).reverse()} dateOnly /></div>
        </Disclosure>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- timeline (status strip + loss bars)

const PAGE_SIZE = 10; // rows per page in the Payouts and Analyses tabs
const TIMELINE_N = 13; // latest periods shown in the status strip (a year plus the current partial month)

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function cellStatus(p: Period): { cls: string; glyph: string; label: string } {
  const r = p.analysis?.result;
  if (p.state === "settled") return { cls: "good", glyph: "✓", label: r === "verified_intact_radar" ? "Paid · verified by radar" : "Paid · forest intact" };
  if (p.state === "refunded") return r === "cloud_gap"
    ? { cls: "warning", glyph: "☁", label: "Refunded · no clear imagery" }
    : { cls: "critical", glyph: "!", label: "Refunded · forest loss flagged" };
  if (p.state === "failed") return { cls: "none", glyph: "×", label: "Failed" };
  return { cls: "none", glyph: "…", label: stateLabel(p.state) };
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
    <Card title="Payout history" icon="activity" subtitle={`${totals("settled") || "0"} paid · ${totals("refunded") || "0"} refunded`}>
      <div className="tl-wrap">
      <div className="tl-grid" style={{ gridTemplateColumns: `repeat(${rows.length}, 1fr)` }} onMouseLeave={() => setHover(null)}>
        {rows.map((p) => {
          const st = cellStatus(p);
          const l = loss(p);
          const m = +p.period_start.slice(5, 7) - 1;
          const label = p.period_start.slice(8) === "01" ? MONTHS[m] : `${MONTHS[m]} ${+p.period_start.slice(8)}`;
          return (
            <button key={p.id} className={`tl-col ${hover === p.id ? "hov" : ""}`} onMouseEnter={() => setHover(p.id)} onFocus={() => setHover(p.id)}
              onBlur={() => setHover(null)} onClick={() => onOpen(p.id)} aria-label={`${p.period_start} to ${p.period_end}: ${st.label}, loss ${l ?? "n/a"} ha`}>
              <span className="tl-bar-area">
                {l != null && l > 0 && <span className="tl-bar" style={{ height: `${Math.max(2, (l / max) * 100)}%` }} />}
              </span>
              <span className={`tl-cell ${st.cls}`}>{st.glyph}</span>
              <span className="tl-lbl">{label}</span>
            </button>
          );
        })}
      </div>
      {h && (() => {
        const i = rows.findIndex((p) => p.id === h.id);
        const sm = h.analysis?.summary;
        const facts = [`loss ${loss(h) ?? "–"} ha`,
          sm?.clean_share != null && `${Math.round(sm.clean_share * 100)}% clear sky`,
          sm?.vh_change_db != null && `radar ${sm.vh_change_db} dB`].filter(Boolean).join(" · ");
        const pos = (i + 0.5) / rows.length;
        return (
          <div className={`tl-tip ${pos < 0.25 ? "is-left" : pos > 0.75 ? "is-right" : ""}`} style={{ left: `${pos * 100}%` }} role="tooltip">
            <b>{range(h.period_start, h.period_end)}</b>
            <span>{cellStatus(h).label}</span>
            <span className="dim">{facts}</span>
          </div>
        );
      })()}
      </div>
      <div className="tl-legend">
        <span><i style={{ background: "#0aac23" }} />✓ Paid</span>
        <span><i style={{ background: "#dc3c3d" }} />! Forest loss</span>
        <span><i style={{ background: "#fbb315" }} />☁ No clear imagery</span>
        <span><i style={{ background: "#7cc4ff" }} />Loss (ha)</span>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- event log

function EventLog({ events, dateOnly }: { events: { id: number; ts: string; kind: string; detail: string }[]; dateOnly?: boolean }) {
  return (
    <ul className="log">
      {events.map((e) => (
        <li key={e.id}>
          <Timestamp value={e.ts} seconds={!dateOnly} year={false} />
          <span><b>{eventLabel(e.kind)}</b>{e.detail.replace(/\bpayment_hash\b/g, "payment hash").replace(/^payment hash/, "Payment hash")}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- period detail

const STEPS: { state: PeriodState; label: string; sub: string; icon: IconName }[] = [
  { state: "invoice_created", label: "Hold invoice", sub: "Steward node issues an invoice locked to the payment hash", icon: "file" },
  { state: "funds_held", label: "Funds locked", sub: "Funder pays via the hub; funds stay locked in the channel", icon: "lock" },
  { state: "analyzed", label: "Satellite check", sub: "Sentinel-2 optical / Sentinel-1 radar / Landsat → verification report", icon: "satellite" },
  { state: "anchored", label: "Anchored on CKB", sub: "Report SHA-256 hash recorded on CKB testnet", icon: "hash" },
];
const ORDER: PeriodState[] = ["created", "awaiting_invoice", "invoice_created", "funds_held", "analyzing", "analyzed", "anchored", "released", "withheld", "settled", "refunded"];

export function PeriodDetail({ id, initial, parcelName, onOpenAnalysis, onAnalysis, onJobUpdate }: {
  id: string;
  initial?: Period;
  parcelName?: string;
  onOpenAnalysis: (id: string, initial?: Analysis) => void;
  onAnalysis: (a: Analysis | null) => void;
  onJobUpdate?: (j: JobProgress) => void;
}) {
  const toast = useToast();
  const [p, setP] = useState<Period | null>(initial ?? null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [rechecking, setRechecking] = useState(false);

  useEffect(() => {
    let alive = true;
    api.period(id).then((x) => {
      if (alive) {
        setP(x);
        onAnalysis(x.analysis?.job === "done" ? x.analysis : null);
        onJobUpdate?.(periodToJob(x, parcelName));
      }
    }).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick]);
  useEffect(() => {
    if (!p || !isBusyPeriod(p.state)) return;
    const t = setTimeout(() => setTick((x) => x + 1), 1500);
    return () => clearTimeout(t);
  }, [p]);

  if (err) return <ErrorState msg={err} />;
  if (!p) return <LoadingBlock />;
  const idx = ORDER.indexOf(p.state);
  const a = p.analysis;
  const final = p.state === "settled" || p.state === "refunded";
  const own = p.steward_mode === "own_node";
  const days = periodDays(p.period_start, p.period_end);

  async function recheckPeriod() {
    if (!p) return;
    setRechecking(true);
    try {
      const fresh = await api.runAnalysis(p.parcel_id, p.period_start, p.period_end, false);
      toast({ tone: "info", title: "Re-analysis started", text: `${range(p.period_start, p.period_end)}` });
      onJobUpdate?.(analysisToJob(fresh, parcelName));
      onOpenAnalysis(fresh.id, fresh);
    } catch (e) {
      toast({ tone: "danger", title: "Re-analysis failed", text: (e as Error).message });
    } finally {
      setRechecking(false);
    }
  }

  return (
    <div className="panel-body">
      <Head eyebrow={`Monitored period · ${days} days · ${fmtAmt(p)}`} title={range(p.period_start, p.period_end)}
        badge={<><StateBadge state={p.state} />{own && <Badge tone="neutral" icon="network">Steward-run node</Badge>}</>}>
        <p className="time-meta">
          Created <Timestamp value={p.created_at} tz /> · Updated <Timestamp value={p.updated_at} year={false} />
        </p>
      </Head>

      <Card title="Settlement flow" icon="activity">
        <ol className="steps">
          {STEPS.map((s, i) => {
            const done = idx >= ORDER.indexOf(s.state);
            const active = !done && isBusyPeriod(p.state) && i === STEPS.findIndex((x) => idx < ORDER.indexOf(x.state));
            return (
              <li key={s.state} className={done ? "done" : active ? "active" : ""}>
                <span className="dot">{done ? <Icon name="check" size={12} /> : <Icon name={s.icon} size={11} />}</span>
                <div><div className="steps__label">{s.label}</div><div className="steps__sub">{s.sub}</div></div>
              </li>
            );
          })}
          <li className={final ? (p.state === "settled" ? "done" : "done warn") : p.state === "failed" ? "fail" : ""}>
            <span className="dot">{p.state === "failed" ? <Icon name="x" size={12} /> : final ? <Icon name="check" size={12} /> : <Icon name="zap" size={11} />}</span>
            <div>
              <div className="steps__label">{p.state === "settled" ? "Paid to steward" : p.state === "refunded" ? "Refunded to funder" : p.state === "released" ? "Release secret published" : p.state === "withheld" ? "Release secret withheld" : p.state === "failed" ? "Failed" : "Release or refund"}</div>
              <div className="steps__sub">
                {p.state === "settled" ? "Keepwood revealed the release secret (preimage); the steward settled the invoice."
                  : p.state === "refunded" ? "Invoice cancelled; locked funds returned to the funder immediately."
                  : "Forest intact → reveal release secret to settle · otherwise → cancel and refund"}
              </div>
            </div>
          </li>
        </ol>
      </Card>

      {p.error && <Alert tone="danger" title="Period failed">{p.error}</Alert>}

      {isBusyPeriod(p.state) && (
        <LivePipeline progress={p.progress ?? a?.progress ?? periodToJob(p, parcelName)} estimated={!p.progress && !a?.progress} />
      )}

      {a && a.job === "done" && (
        <Card title="Verification report" icon="shield" onClick={() => onOpenAnalysis(a.id)} actions={<ResultBadge result={a.result} job={a.job} />}>
          <p className="note">{a.reason}</p>
          <KV items={[
            ["Report hash (SHA-256)", <Hash value={a.bundle_sha256} n={8} />],
            a.anchor_tx ? ["CKB anchor tx", <Tx hash={a.anchor_tx} />] : null,
          ]} />
          <div className="row between wrap gap">
            <span className="row gap small" style={{ color: "var(--accent)" }}>Open report &amp; verify <Icon name="arrowRight" size={14} /></span>
            <Button variant="outline" size="sm" icon="refresh" loading={rechecking}
              onClick={(e) => { e.stopPropagation(); recheckPeriod(); }}>Re-analyze</Button>
          </div>
        </Card>
      )}
      {(!a || a.job !== "done") && !isBusyPeriod(p.state) && (
        <Button variant="outline" icon="refresh" loading={rechecking} onClick={recheckPeriod}>Re-check forest for this period</Button>
      )}

      {own && (
        <Alert tone={p.state === "withheld" ? "warning" : p.state === "settled" || p.state === "released" ? "success" : "info"} title="Steward runs its own Fiber node">
          {p.state === "awaiting_invoice" ? "Waiting for the steward's node to issue a hold invoice for this payment hash."
            : p.state === "released" ? "Forest intact: Keepwood published the release secret (preimage). The steward's node settles the invoice itself."
            : p.state === "withheld" ? "Check failed: Keepwood withheld the release secret (preimage). The steward's node cannot claim the payout; the funder is refunded."
            : p.state === "settled" ? "The steward's node settled the invoice with the published release secret. Keepwood never held the steward's funds."
            : "Only the node with the registered key can issue this period's invoice; Keepwood verifies payee, amount and asset before paying."}
        </Alert>
      )}

      <Card title="Payment" icon="coins">
        <KV items={[
          ["Amount", <span className="mono">{fmtAmt(p)}</span>],
          ["Route", <>funder → hub → {own ? "steward-run node" : "steward"} <span className="muted">· {p.asset === "CKB" ? "CKB channels" : `${p.asset} channels`}</span></>],
          own && p.steward_pubkey ? ["Steward node", <Hash value={p.steward_pubkey} n={8} />] : null,
          ["Payment hash", <Hash value={p.payment_hash} n={8} />],
          ["Release secret (preimage)", p.preimage ? <Hash value={p.preimage} n={8} /> : <span className="muted">{p.state === "withheld" ? "Withheld (check failed)" : "Hidden until verification passes"}</span>],
          p.preimage ? ["Cryptographic link", <span className="dim">SHA-256(preimage) = payment hash</span>] : null,
        ]} />
      </Card>

      <Card title="Event log" icon="book" subtitle={`${p.events?.length ?? 0} events · ${localTzLabel()}`}>
        <EventLog events={p.events ?? []} />
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- analysis detail + verify

export function AnalysisDetail({ id, initial, parcelName, onAnalysis, onOpenAnalysis, onJobUpdate, layers }: {
  id: string;
  initial?: Analysis;
  parcelName?: string;
  onAnalysis: (a: Analysis | null) => void;
  onOpenAnalysis: (id: string, initial?: Analysis) => void;
  onJobUpdate?: (j: JobProgress) => void;
  layers: Layers;
}) {
  const toast = useToast();
  const [a, setA] = useState<Analysis | null>(initial ?? null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [anchoring, setAnchoring] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [reStart, setReStart] = useState(initial?.period_start ?? "");
  const [reEnd, setReEnd] = useState(initial?.period_end ?? "");
  const [reAnchor, setReAnchor] = useState(false);

  useEffect(() => {
    let alive = true;
    api.analysis(id).then((x) => {
      if (alive) {
        setA(x);
        setReStart((prev) => prev || x.period_start);
        setReEnd((prev) => prev || x.period_end);
        onAnalysis(x.job === "done" ? x : null);
        onJobUpdate?.(analysisToJob(x, parcelName));
      }
    }).catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, tick]);
  useEffect(() => {
    if (!a || !(isBusyAnalysis(a) || anchoring)) return;
    const t = setTimeout(() => setTick((x) => x + 1), isBusyAnalysis(a) ? 1500 : 2500);
    return () => clearTimeout(t);
  }, [a, anchoring]);
  useEffect(() => { if (a?.anchor_tx || a?.error) setAnchoring(false); }, [a?.anchor_tx, a?.error]);

  if (err) return <ErrorState msg={err} />;
  if (!a) return <LoadingBlock />;
  const b = a.bundle;
  const s2 = b?.sources.sentinel2;
  const s1 = b?.sources.sentinel1;
  const ls = b?.sources.landsat_history;
  const bad = a.result === "needs_review";
  const days = periodDays(a.period_start, a.period_end);
  const reDays = periodDays(reStart, reEnd);
  const reErr = reEnd <= reStart ? "End date must be after start date." : reDays > 120 ? "Period is limited to 120 days." : "";

  async function runFresh(s: string, e: string, anchor: boolean) {
    if (!a) return;
    setRerunning(true);
    try {
      const fresh = await api.runAnalysis(a.parcel_id, s, e, anchor);
      toast({ tone: "info", title: "Re-analysis started", text: `${range(s, e)} · fetching fresh satellite imagery.` });
      onJobUpdate?.(analysisToJob(fresh, parcelName));
      onOpenAnalysis(fresh.id, fresh);
    } catch (ex) {
      toast({ tone: "danger", title: "Re-analysis failed", text: (ex as Error).message });
    } finally {
      setRerunning(false);
    }
  }

  return (
    <div className="panel-body">
      <Head eyebrow={`Monitored period · ${days} days · ${b?.algo_version ?? "…"}`} title={range(a.period_start, a.period_end)} badge={<ResultBadge result={a.result} job={a.job} />}>
        <p className="time-meta">
          {a.job === "done" ? "Checked" : "Queued"} <Timestamp value={a.updated_at} tz />
        </p>
        {a.reason && <p>{a.reason}</p>}
      </Head>
      {a.error && <Alert tone="danger" title={a.job === "done" ? "Anchor failed" : "Check failed"}>{a.error}</Alert>}
      {isBusyAnalysis(a) && (
        <LivePipeline progress={a.progress ?? analysisToJob(a, parcelName)} estimated={!a.progress} />
      )}
      {!isBusyAnalysis(a) && a.progress && a.progress.steps.length > 0 && (
        <Disclosure title="Processing log" count={a.progress.steps.length}>
          <div className="disclosure-body">
            <ul className="live-feed live-feed--compact">
              {[...a.progress.steps].reverse().map((s, i) => (
                <li key={i}>
                  <Timestamp value={s.ts} seconds year={false} />
                  <span>{s.message}</span>
                </li>
              ))}
            </ul>
          </div>
        </Disclosure>
      )}
      {!isBusyAnalysis(a) && (
        <Card title="Re-analyze" icon="refresh" subtitle="Run a fresh satellite check without locking funds">
          <div className="row gap wrap">
            <Button variant="primary" size="sm" icon="refresh" loading={rerunning} onClick={() => runFresh(a.period_start, a.period_end, false)}>
              Re-analyze this period
            </Button>
            <Button variant="outline" size="sm" icon="calendar" onClick={() => setCustomOpen((o) => !o)}>
              {customOpen ? "Hide dates" : "Custom dates"}
            </Button>
          </div>
          {customOpen && (
            <div className="stack-sm">
              <div className="grid-form">
                <Field label="Period start"><DatePicker value={reStart} onChange={setReStart} /></Field>
                <Field label="Period end" error={reErr || undefined}><DatePicker value={reEnd} onChange={setReEnd} min={reStart} /></Field>
              </div>
              <Switch checked={reAnchor} onChange={setReAnchor} label="Anchor proof on CKB after check" />
              <Button variant="secondary" size="sm" icon="satellite" loading={rerunning} disabled={!!reErr}
                onClick={() => runFresh(reStart, reEnd, reAnchor)}>Run check ({reDays} days)</Button>
            </div>
          )}
        </Card>
      )}

      {s2 && (
        <>
          <div className="grid-2">
            <Stat label="Clear-sky coverage" value={pct(s2.clean_share)} />
            <Stat label="Baseline forest" value={fmtHa(s2.baseline_forest_ha)} sub={b?.prior_loss?.ha ? `${fmtHa(b.prior_loss.ha)} prior loss excluded` : "3-year seasonal median"} />
            {s1?.loss_ha != null
              ? <Stat label="Forest loss (radar)" value={fmtHa(s1.loss_ha)} tone={bad ? "danger" : "success"} sub={`largest patch ${fmtHa(s1.largest_patch_ha ?? 0)}`} />
              : <Stat label="Forest loss" value={fmtHa(s2.loss_ha)} tone={bad ? "danger" : "success"} sub={`largest patch ${fmtHa(s2.largest_patch_ha ?? 0)}`} />}
            <Stat label="Median NDVI" value={s2.median_ndvi?.toFixed(2) ?? "–"} sub={`3-yr baseline ${s2.baseline_median_ndvi?.toFixed(2) ?? "–"}`} />
          </div>
          {(b?.prior_loss?.reverted ?? []).length > 0 && (
            <Alert tone="info" title="Earlier flag reverted">
              {b!.prior_loss!.reverted!.map((r) => `${fmtHa(r.ha)} flagged in ${r.period.replace("/", " – ")}`).join("; ")} returned to baseline NDVI.
              Trees cannot regrow a closed canopy in months, so that flag was most likely a false alarm (leaf-off, drought or haze).
            </Alert>
          )}
          <Card title="Map layers" icon="layers">
            <div className="stack-sm">
              <Switch checked={layers.loss} onChange={(v) => layers.set("loss", v)} label={<span className="row gap"><span className="swatch" /> New forest loss</span>} description="Pixels that crossed forest-loss thresholds in this period" />
              <Switch checked={layers.ndvi} onChange={(v) => layers.set("ndvi", v)} label="Vegetation index (NDVI)" description="Canopy greenness of the period composite" />
              <Switch checked={layers.prior} onChange={(v) => layers.set("prior", v)} label={<span className="row gap"><span className="swatch swatch--prior" /> Prior loss</span>} description="Loss recorded in earlier periods; excluded from standing forest" />
            </div>
          </Card>
        </>
      )}

      {b?.carbon_estimate && (
        <Card title="Climate value (estimate)" icon="tree" actions={<Badge tone="neutral">Not a carbon credit</Badge>}>
          <div className="grid-2">
            <Stat label="Carbon kept in forest" value={fmtT(b.carbon_estimate.stock_tco2e)} unit="tCO2e" />
            <Stat label="Emitted by forest loss" tone={(b.carbon_estimate.emitted_tco2e ?? 0) > 0 ? "danger" : undefined}
              value={b.carbon_estimate.emitted_tco2e == null ? "unknown" : fmtT(b.carbon_estimate.emitted_tco2e)} unit={b.carbon_estimate.emitted_tco2e != null ? "tCO2e" : undefined} />
          </div>
          <p className="note">
            {fmtHa(b.carbon_estimate.forest_ha)} × {b.carbon_estimate.tco2e_per_ha} tCO2e/ha ({b.carbon_estimate.method}: {b.carbon_estimate.agb_t_dm_per_ha} t biomass/ha,
            root-to-shoot ratio {b.carbon_estimate.root_shoot_ratio}, carbon fraction {b.carbon_estimate.carbon_fraction}). Default factors, not measured on site;
            other forest types differ. For net-zero programs this is a contribution to forest protection, not an offset.
          </p>
        </Card>
      )}

      {b && (
        <Card title="Satellite imagery" icon="satellite" subtitle={(b.baseline.optical_windows?.length ?? 1) > 1 ? `Baseline: same season in ${b.baseline.optical_windows!.map((w) => w[0].slice(0, 4)).join(", ")} (optical), ${b.baseline.start.slice(0, 4)} (radar)` : `Baseline ${range(b.baseline.start, b.baseline.end)} · same season, previous year`}>
          <div className="stack-sm">
            <SceneList title="Sentinel-2 optical · period" coll="sentinel-2-l2a" items={s2?.period_items ?? []} />
            <SceneList title="Sentinel-2 optical · baseline" coll="sentinel-2-l2a" items={s2?.baseline_items ?? []} />
            {s1 && <SceneList title="Sentinel-1 radar · period" coll="sentinel-1-rtc" items={s1.period_items} />}
          </div>
          {s1 && (
            <p className="note">
              Sentinel-1 radar fallback (optical too cloudy): median VH backscatter {s1.vh_db ?? "–"} dB vs {s1.baseline_vh_db ?? "–"} dB baseline.
              {s1.loss_ha != null && <> Pixels dropping ≥ {b.thresholds.vh_drop_db} dB: {fmtHa(s1.loss_ha)}, largest patch {fmtHa(s1.largest_patch_ha ?? 0)}.</>}
            </p>
          )}
          {ls && <p className="note">Landsat {ls.year} reference: {fmtHa(ls.forest_ha)} forest ({ls.items.length} scenes)</p>}
          <Disclosure title="Detection thresholds (JSON)">
            <pre className="codeblock">{JSON.stringify(b.thresholds, null, 2)}</pre>
          </Disclosure>
        </Card>
      )}

      {a.job === "done" && (
        <Card title="On-chain proof (CKB)" icon="hash" actions={a.anchor_tx ? <Badge tone="success" icon="check">Anchored</Badge> : <Badge tone="neutral">Not anchored</Badge>}>
          <KV items={[
            ["Report hash (SHA-256)", <Hash value={a.bundle_sha256} n={10} />],
            a.anchor_tx ? ["CKB transaction", <Tx hash={a.anchor_tx} />] : null,
            a.anchor_tx ? ["On-chain payload", <span className="mono dim">"KWD1" + report SHA-256</span>] : null,
          ]} />
          <div className="row gap wrap">
            {!a.anchor_tx && (
              <Button variant="primary" icon="hash" loading={anchoring} onClick={async () => {
                setAnchoring(true);
                try { await api.anchor(a.id); setTick((x) => x + 1); toast({ tone: "info", title: "Anchoring on CKB", text: "Waiting for the CKB transaction to commit (~30 s)." }); }
                catch (e) { toast({ tone: "danger", title: "Anchor failed", text: (e as Error).message }); setAnchoring(false); }
              }}>{anchoring ? "Anchoring…" : "Anchor on CKB testnet"}</Button>
            )}
            <LinkButton variant="outline" icon="download" href={`${API_URL}/api/analyses/${a.id}/bundle`} download>Evidence bundle (JSON)</LinkButton>
          </div>
        </Card>
      )}

      {a.anchor_tx && <VerifyBox analysis={a} />}
    </div>
  );
}

function Disclosure({ title, children, count }: { title: ReactNode; children: ReactNode; count?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="scenes">
      <button className="scenes__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="row gap">{title}{count != null && <Badge tone="neutral">{count}</Badge>}</span>
        <Icon name="chevronDown" size={15} />
      </button>
      {open && children}
    </div>
  );
}

function SceneList({ title, coll, items }: { title: string; coll: string; items: { id: string; datetime: string; cloud_cover?: number }[] }) {
  if (!items.length) return null;
  return (
    <Disclosure title={title} count={items.length}>
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a href={stacItemUrl(coll, it.id)} target="_blank" rel="noreferrer" title={it.id}>{it.id}</a>
            <span>{it.datetime.slice(0, 10)}{it.cloud_cover != null ? ` · ${Math.round(it.cloud_cover)}% cloud` : ""}</span>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function VerifyBox({ analysis }: { analysis: Analysis }) {
  const [res, setRes] = useState<VerifyResult | null>(null);
  const [busy, setBusy] = useState<"" | "api" | "file">("");
  const [err, setErr] = useState("");

  async function run(bytes: Uint8Array) {
    setErr(""); setRes(null);
    try { setRes(await verifyAnchor(bytes, analysis.anchor_tx, analysis.bundle_sha256)); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(""); }
  }

  return (
    <Card title="Verify independently" icon="shield" tone="accent"
      subtitle="Your browser hashes the report locally and reads the anchor transaction directly from a public CKB node (via CCC), without trusting Keepwood's server.">
      <div className="grid-2">
        <Button variant="primary" icon="shield" loading={busy === "api"} disabled={!!busy} onClick={async () => {
          setBusy("api");
          try { await run(await api.bundleBytes(analysis.id)); } catch (e) { setErr((e as Error).message); setBusy(""); }
        }}>Verify report</Button>
        <FileButton accept="application/json,.json" onFile={async (f) => { setBusy("file"); await run(new Uint8Array(await f.arrayBuffer())); }}>Verify local file</FileButton>
      </div>
      {err && <Alert tone="danger" title="Verification error">{err}</Alert>}
      {res && (
        <ul className="checks">
          <li className="ok"><Icon name="check" size={16} /><span>SHA-256 computed in browser: <Hash value={res.localHash} n={8} /></span></li>
          <li className={res.txFound ? "ok" : "bad"}><Icon name={res.txFound ? "check" : "x"} size={16} />
            <span>{res.txFound ? `Transaction found on CKB testnet (${res.txStatus}${res.blockNumber ? `, block ${res.blockNumber}` : ""})` : "Transaction not found"}</span></li>
          <li className={res.outputIndex >= 0 ? "ok" : "bad"}><Icon name={res.outputIndex >= 0 ? "check" : "x"} size={16} />
            <span>{res.outputIndex >= 0 ? `Output #${res.outputIndex} matches "KWD1" + this exact hash` : "No output matches this hash: the file differs from what was anchored"}</span></li>
        </ul>
      )}
      {res && (res.match
        ? <Alert tone="success" title="Verified">This verification report was committed on chain before any payout decision.</Alert>
        : <Alert tone="danger" title="Not verified">The file or transaction does not match the anchored proof.</Alert>)}
    </Card>
  );
}

// ---------------------------------------------------------------- live satellite pipeline progress

const SAT_STAGES: { id: string; label: string }[] = [
  { id: "grid", label: "10 m grid & prior loss" },
  { id: "s2_period", label: "Sentinel-2 optical (period)" },
  { id: "s2_baseline", label: "Sentinel-2 optical (3-yr baseline)" },
  { id: "s1_radar", label: "Sentinel-1 radar fallback" },
  { id: "landsat", label: "Landsat 2015 history" },
  { id: "bundle", label: "Overlays & SHA-256 report" },
];
const STAGE_ORDER = ["queued", "hold_invoice", "funds_held", "grid", "s2_period", "s2_baseline", "s1_radar", "landsat", "bundle", "anchor", "settle", "refund", "done"];

function fmtElapsed(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function LivePipeline({ progress, estimated = false }: { progress: JobProgress; estimated?: boolean }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (progress.state !== "running" && progress.state !== "queued") return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [progress.state]);

  const startedMs = Date.parse(progress.started_at);
  const elapsed = Number.isFinite(startedMs) && (progress.state === "running" || progress.state === "queued")
    ? Math.max(progress.elapsed_s, (nowMs - startedMs) / 1000)
    : progress.elapsed_s;
  const curIdx = STAGE_ORDER.indexOf(progress.stage);
  const radarSkipped = progress.steps.some((s) => s.stage === "s1_radar" && s.message.toLowerCase().includes("skipped"));

  return (
    <Card title={progress.state === "queued" ? "Queued for analysis" : "Live processing"} icon="satellite" tone="accent"
      subtitle={`${fmtElapsed(elapsed)} elapsed · updates live`}
      actions={<Badge tone="info" dot pulse>{estimated ? (progress.state === "queued" ? "Queued" : "Running") : `${progress.pct}%`}</Badge>}>
      <div className={`live-bar ${estimated ? "is-indet" : ""}`} role="progressbar" aria-valuenow={estimated ? undefined : progress.pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={estimated ? undefined : { width: `${Math.max(3, Math.min(100, progress.pct))}%` }} />
      </div>
      <div className="live-msg">{progress.message || "Preparing satellite query..."}</div>
      <ol className="live-stages">
        {SAT_STAGES.map((st) => {
          const i = STAGE_ORDER.indexOf(st.id);
          const skipped = st.id === "s1_radar" && radarSkipped;
          const done = !estimated && !skipped && curIdx > i;
          const active = !skipped && (estimated ? (progress.state === "running" && st.id === "s2_period") : curIdx === i);
          return (
            <li key={st.id} className={skipped ? "is-skip" : done ? "is-done" : active ? "is-active" : ""}>
              <span className="live-stages__dot">
                {done ? <Icon name="check" size={11} /> : skipped ? "–" : active ? <span className="live-spin" /> : null}
              </span>
              <span>{st.label}</span>
              {skipped && <em className="live-stages__tag">skipped</em>}
            </li>
          );
        })}
      </ol>
      {progress.steps.length > 0 && (
        <ul className="live-feed" aria-live="polite">
          {[...progress.steps].reverse().slice(0, 14).map((s, i) => (
            <li key={`${s.ts}-${i}`}>
              <Timestamp value={s.ts} seconds year={false} />
              <span>{s.message}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- network

const NODE_ICON: Record<string, IconName> = { funder: "wallet", hub: "network", steward: "tree" };

export function NetworkPanel({ status }: { status: Status | null }) {
  if (!status) return <LoadingBlock />;
  const byName = Object.fromEntries(status.fiber.map((n) => [n.name, n]));
  const symbols = (status.assets ?? [{ symbol: "CKB" }]).map((a) => a.symbol);
  const chs = (a: string, b: string) => byName[a]?.channels.filter((c) => c.peer === byName[b]?.pubkey) ?? [];
  const legs: [string, string][] = [["funder", "hub"], ["hub", "steward"]];
  return (
    <div className="panel-body">
      <Head eyebrow="Fiber Network · CKB testnet" title="Payment route">
        <p>Live Fiber Network nodes (fnn v0.10.1). Keepwood runs them for this demo; in production, funders and stewards run their own.</p>
      </Head>

      <div className="route">
        {["funder", "hub", "steward"].map((n, i) => {
          const node = byName[n];
          return (
            <div key={n}>
              <div className={`route__node ${node?.online ? "" : "is-off"}`}>
                <span className="route__icon"><Icon name={NODE_ICON[n]} size={16} /></span>
                <div className="grow">
                  <div className="route__name">{n}</div>
                  {node?.pubkey ? <Hash value={node.pubkey} n={5} /> : <span className="muted small">{node?.error ?? "unknown"}</span>}
                </div>
                <Badge tone={node?.online ? "success" : "danger"} dot>{node?.online ? "Online" : "Offline"}</Badge>
              </div>
              {i < 2 && (
                <div className="route__leg">
                  {(() => {
                    const cs = chs(legs[i][0], legs[i][1]);
                    if (!cs.length) return <span className="muted small">No channel</span>;
                    return symbols.flatMap((sym) => cs.filter((c) => c.asset === sym).map((c) => (
                      <span key={c.channel_id} className="route__ch" title="Outbound (local) vs inbound (remote) channel balance">
                        <Icon name={c.asset === "CKB" ? "hash" : "coins"} size={12} />
                        out {c.local.toFixed(2)} ⇄ in {c.remote.toFixed(2)} {c.asset}
                        {c.state !== "ChannelReady" && <Badge tone="warning">{humanize(c.state)}</Badge>}
                      </span>
                    )));
                  })()}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {status.assets && (
        <Card title="Payout assets" icon="coins">
          <div className="row gap wrap">
            {status.assets.map((a) => <Badge key={a.symbol} tone={a.route_ready ? "success" : "neutral"} dot>{a.symbol} · {a.route_ready ? "route ready" : "no route"}</Badge>)}
          </div>
        </Card>
      )}

      <Card title="Anchor wallet" icon="hash" subtitle="CKB deposit is reused; each anchor only pays the transaction fee">
        {status.anchor ? (
          <KV items={[
            ["Address", <Hash value={status.anchor.address} n={10} />],
            ["Balance", <span className="mono">{status.anchor.balance_ckb?.toLocaleString("en-US")} CKB</span>],
          ]} />
        ) : <span className="muted small">Disabled</span>}
      </Card>

      {status.escrow && (
        <Card title="Budget escrow" icon="lock" subtitle={status.escrow.script}>
          <KV items={[
            ["Multisig address", <Hash value={status.escrow.multisig} n={10} />],
            ["Funder wallet", <Hash value={status.escrow.funder} n={10} />],
            ["Releases sent to", <Hash value={status.escrow.payout} n={10} />],
          ]} />
        </Card>
      )}

      <Card title="Satellite analyzer" icon="cpu" actions={<Badge tone={status.worker_ok ? "success" : "danger"} dot>{status.worker_ok ? "Online" : "Offline"}</Badge>}>
        <p className="note">Microsoft Planetary Computer STAC: Sentinel-2 optical, Sentinel-1 radar, Landsat history.</p>
      </Card>
    </div>
  );
}
