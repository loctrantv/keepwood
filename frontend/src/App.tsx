import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MapView from "./MapView";
import MapDrawHUD from "./MapDrawHUD";
import ManageSites from "./ManageSites";
import Notice, { NOTICE_KEY } from "./Notice";
import StatsPage from "./Stats";
import MapTimeline from "./MapTimeline";
import { Analysis, Geometry, JobProgress, Parcel, Period, Status, api, parcelLabel } from "./api";
import { AnalysisDetail, NetworkPanel, ParcelPanel, PeriodDetail, analysisToJob, periodToJob, resultTone } from "./Panels";
import {
  Badge, Button, Icon, IconButton, Logo, Pagination, StatusDot, fmtDate, useDismissToast, useToast,
} from "./ui";

const MINE_PAGE = 8; // user parcels per sidebar page (the server caps user parcels at 300)

type View =
  | { kind: "intro" }
  | { kind: "network" }
  | { kind: "parcel"; id: string }
  | { kind: "analysis"; id: string; parcelId: string; initial?: Analysis }
  | { kind: "period"; id: string; parcelId: string; initial?: Period };

const fmtArea = (ha: number) => `${Math.round(ha).toLocaleString("en-US")} ha`;

export default function App() {
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [status, setStatus] = useState<Status | null>(null);
  const [serverJobs, setServerJobs] = useState<JobProgress[]>([]);
  const [localJobs, setLocalJobs] = useState<Record<string, JobProgress>>({});
  const [jobsTick, setJobsTick] = useState(0);
  const [jobsOpen, setJobsOpen] = useState(false);
  const jobsWrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [apiDown, setApiDown] = useState(false);
  const [view, setView] = useState<View>({ kind: "intro" });
  const hashPage = (): "map" | "manage" | "impact" => (location.hash === "#impact" ? "impact" : location.hash === "#manage" ? "manage" : "map");
  const [page, setPageState] = useState<"map" | "manage" | "impact">(hashPage);
  const setPage = useCallback((p: "map" | "manage" | "impact") => {
    setPageState(p);
    window.history.replaceState(null, "", p === "map" ? location.pathname + location.search : `#${p}`);
  }, []);
  useEffect(() => {
    const onHash = () => setPageState(hashPage());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const [history, setHistory] = useState<View[]>([]);
  const [overlayAnalysis, setOverlayAnalysis] = useState<Analysis | null>(null);
  const [overlayOpacity, setOverlayOpacity] = useState(0.85);
  const [layers, setLayers] = useState({ ndvi: false, loss: true, prior: true });
  const [results, setResults] = useState<Record<string, string>>({});
  const [drawing, setDrawing] = useState(false);
  const [drawClosed, setDrawClosed] = useState(false);
  const [draft, setDraft] = useState<[number, number][]>([]);
  const [selectedVertex, setSelectedVertex] = useState<number | null>(null);
  const [draftName, setDraftName] = useState("");
  const [drawErr, setDrawErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sheet, setSheet] = useState<"peek" | "half" | "full">("peek");
  const getMapCenterRef = useRef<(() => [number, number] | null) | null>(null);
  const dragStartY = useRef<number | null>(null);
  const [showNotice, setShowNotice] = useState(() => {
    try { return localStorage.getItem(NOTICE_KEY) !== "1"; } catch { return true; }
  });
  const toast = useToast();
  const dismiss = useDismissToast();
  const downToast = useRef(0);

  const closeNotice = useCallback(() => {
    try { localStorage.setItem(NOTICE_KEY, "1"); } catch { /* private mode */ }
    setShowNotice(false);
  }, []);

  const loadParcels = useCallback(async () => {
    try {
      const list = await api.parcels();
      setParcels(list);
      setResults((prev) => {
        const next = { ...prev };
        for (const p of list) {
          if (p.last_result) next[p.id] = p.last_result;
        }
        return next;
      });
    } catch {
      setApiDown(true);
    }
  }, []);
  useEffect(() => { loadParcels(); }, [loadParcels]);
  useEffect(() => {
    const load = () => api.status().then((s) => { setStatus(s); setApiDown(false); }).catch(() => setApiDown(true));
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, []);
  const trackJob = useCallback((j: JobProgress) => {
    setLocalJobs((prev) => ({ ...prev, [j.id]: j }));
    if (j.state === "queued" || j.state === "running") {
      setJobsTick((n) => n + 1);
    }
  }, []);
  const jobs = useMemo(() => {
    const byId = new Map<string, JobProgress>();
    for (const j of serverJobs) byId.set(j.id, j);
    for (const j of Object.values(localJobs)) {
      if (!byId.has(j.id)) byId.set(j.id, j);
    }
    const rank: Record<string, number> = { running: 0, queued: 1, done: 2, failed: 3 };
    return [...byId.values()].sort((a, b) => (rank[a.state] ?? 9) - (rank[b.state] ?? 9) || b.updated_at.localeCompare(a.updated_at));
  }, [serverJobs, localJobs]);
  const activeJobs = useMemo(() => jobs.filter((j) => j.state === "running" || j.state === "queued"), [jobs]);
  const hasActiveJobs = activeJobs.length > 0;
  const busyParcelIds = useMemo(() => new Set(activeJobs.map((j) => j.parcel_id)), [activeJobs]);
  useEffect(() => {
    let alive = true;
    const load = () => api.jobs().then((list) => { if (alive) setServerJobs(list); }).catch(() => { /* optional on older API */ });
    load();
    const t = setInterval(load, hasActiveJobs || jobsOpen ? 2500 : 12000);
    return () => { alive = false; clearInterval(t); };
  }, [hasActiveJobs, jobsOpen, jobsTick]);
  // Fallback background poll for locally started jobs when connected to an API server without /api/jobs.
  const localActiveKey = useMemo(
    () => Object.values(localJobs)
      .filter((j) => (j.state === "queued" || j.state === "running") && !serverJobs.some((s) => s.id === j.id))
      .map((j) => `${j.kind}:${j.id}`)
      .join(","),
    [localJobs, serverJobs],
  );
  useEffect(() => {
    if (!localActiveKey) return;
    let alive = true;
    const poll = () => {
      for (const entry of localActiveKey.split(",")) {
        const [kind, id] = entry.split(":");
        const pName = localJobs[id]?.parcel_name ?? "";
        if (kind === "period") {
          api.period(id).then((p) => alive && setLocalJobs((prev) => ({ ...prev, [id]: periodToJob(p, pName) }))).catch(() => {});
        } else {
          api.analysis(id).then((a) => alive && setLocalJobs((prev) => ({ ...prev, [id]: analysisToJob(a, pName) }))).catch(() => {});
        }
      }
    };
    const t = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localActiveKey]);
  useEffect(() => {
    if (!jobsOpen) return;
    const onDown = (e: MouseEvent) => {
      if (jobsWrapRef.current && !jobsWrapRef.current.contains(e.target as Node)) setJobsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setJobsOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [jobsOpen]);
  useEffect(() => {
    if (apiDown && !downToast.current) {
      downToast.current = toast({ tone: "danger", title: "API unreachable", text: "Retrying every 20 seconds. Data on screen may be stale.", sticky: true });
    } else if (!apiDown && downToast.current) {
      dismiss(downToast.current);
      downToast.current = 0;
    }
  }, [apiDown, toast, dismiss]);

  const go = (v: View) => {
    setHistory((h) => [...h, view]);
    setView(v);
    setDrawerOpen(false);
    if (v.kind === "parcel") setSheet("half");
    else if (v.kind === "analysis" || v.kind === "period" || v.kind === "network") setSheet("full");
    else setSheet("peek");
  };
  const back = () => {
    const n = [...history];
    const prev = n.pop();
    setHistory(n);
    const target = prev ?? { kind: "intro" as const };
    setView(target);
    setSheet(target.kind === "intro" ? "peek" : target.kind === "parcel" ? "half" : "full");
  };
  const home = () => { setHistory([]); setView({ kind: "intro" }); setSheet("peek"); setDrawerOpen(false); };
  const selectedId = view.kind === "parcel" ? view.id : view.kind === "analysis" || view.kind === "period" ? view.parcelId : null;
  const selected = parcels.find((p) => p.id === selectedId) ?? null;

  // Overlays: the timeline drives them on a parcel view, the evidence views on analysis/period; nothing elsewhere.
  useEffect(() => {
    if (view.kind === "intro" || view.kind === "network") setOverlayAnalysis(null);
    if (panelRef.current) {
      panelRef.current.scrollTop = 0;
      const body = panelRef.current.querySelector(".panel-body");
      if (body) body.scrollTop = 0;
    }
  }, [view]);
  const onResult = useCallback((id: string, r: string) => setResults((x) => (x[id] === r ? x : { ...x, [id]: r })), []);

  const presets = useMemo(() => parcels.filter((p) => p.kind === "preset"), [parcels]);
  const mine = useMemo(() => parcels.filter((p) => p.kind === "user").reverse(), [parcels]); // newest first
  const [minePage, setMinePage] = useState(0);
  const minePages = Math.max(1, Math.ceil(mine.length / MINE_PAGE));
  useEffect(() => { if (minePage >= minePages) setMinePage(minePages - 1); }, [minePage, minePages]);
  // Fallback fetch for older API servers that do not include last_result on /api/parcels.
  const visibleMissing = useMemo(
    () => [...parcels.filter((p) => p.kind === "preset"), ...mine.slice(minePage * MINE_PAGE, (minePage + 1) * MINE_PAGE)]
      .filter((p) => p.last_result === undefined && p.analysis_count === undefined)
      .map((p) => p.id).join(","),
    [parcels, mine, minePage],
  );
  useEffect(() => {
    if (!visibleMissing) return;
    let alive = true;
    for (const id of visibleMissing.split(",")) {
      api.analysesPage(id, 5, 0)
        .then((pg) => { const d = pg.items.find((a) => a.job === "done"); if (alive && d) onResult(id, d.result); })
        .catch(() => { /* marker stays neutral */ });
    }
    return () => { alive = false; };
  }, [visibleMissing, onResult]);
  const nodes = status?.fiber ?? [];
  const nodesOnline = nodes.filter((n) => n.online).length;
  const netTone = !status ? "neutral" : nodesOnline === nodes.length && nodes.length ? "success" : nodesOnline ? "warning" : "danger";

  function startDrawing() {
    setDrawing(true);
    setDrawClosed(false);
    setDraft([]);
    setSelectedVertex(null);
    setDraftName("");
    setDrawErr("");
    setDrawerOpen(false);
    setSheet("peek");
  }

  function cancelDrawing() {
    setDrawing(false);
    setDrawClosed(false);
    setDraft([]);
    setSelectedVertex(null);
    setDraftName("");
    setDrawErr("");
  }

  function addCenterPoint() {
    const pt = getMapCenterRef.current?.();
    if (!pt || drawClosed) return;
    setDrawErr("");
    setDraft((d) => [...d, pt]);
  }

  function cycleSheet() {
    setSheet((s) => (s === "peek" ? "half" : s === "half" ? "full" : "peek"));
  }

  function onSheetTouchStart(e: React.TouchEvent) {
    dragStartY.current = e.touches[0].clientY;
  }

  function onSheetTouchEnd(e: React.TouchEvent) {
    if (dragStartY.current == null) return;
    const dy = e.changedTouches[0].clientY - dragStartY.current;
    dragStartY.current = null;
    if (dy < -32) setSheet((s) => (s === "peek" ? "half" : "full"));
    else if (dy > 32) setSheet((s) => (s === "full" ? "half" : "peek"));
  }

  async function saveDraft() {
    setDrawErr("");
    if (draft.length < 3) return setDrawErr("Click at least 3 corners on the map.");
    if (!draftName.trim()) return setDrawErr("Give the site a name.");
    setSaving(true);
    try {
      const p = await api.createParcel(draftName.trim(), { type: "Polygon", coordinates: [[...draft, draft[0]]] });
      cancelDrawing();
      await loadParcels();
      toast({ tone: "success", title: "Site saved", text: `${p.name} · ${fmtArea(p.area_ha)}` });
      go({ kind: "parcel", id: p.id });
    } catch (e) { setDrawErr((e as Error).message); }
    finally { setSaving(false); }
  }

  async function importDraftGeoJSON(name: string, geom: Geometry) {
    setDrawErr("");
    setSaving(true);
    try {
      const p = await api.createParcel(name, geom, "", "imported GeoJSON");
      cancelDrawing();
      await loadParcels();
      toast({ tone: "success", title: "Site imported", text: `${p.name} · ${fmtArea(p.area_ha)}` });
      go({ kind: "parcel", id: p.id });
    } catch (e) { setDrawErr((e as Error).message); }
    finally { setSaving(false); }
  }

  const openJob = (j: JobProgress) => {
    setJobsOpen(false);
    setPage("map");
    if (j.kind === "period" && j.period_id) go({ kind: "period", id: j.period_id, parcelId: j.parcel_id });
    else if (j.analysis_id) go({ kind: "analysis", id: j.analysis_id, parcelId: j.parcel_id });
    else go({ kind: "parcel", id: j.parcel_id });
  };

  const pt = selected ? parcelLabel(selected.name).title : "Parcel";
  const crumb = view.kind === "network" ? "Network" : view.kind === "analysis" ? `${pt} / Verification report` : view.kind === "period" ? `${pt} / Payout period` : pt;
  const sheetTitle = view.kind === "intro" ? "Keepwood overview" : crumb;

  return (
    <div className={`app ${page !== "map" ? "is-impact" : ""} sheet-${sheet} ${drawerOpen ? "drawer-open" : ""}`}>
      <header className="top">
        <div className="top__left">
          {page === "map" && (
            <button type="button" className="mob-menu" aria-label="Open sites list" aria-expanded={drawerOpen} onClick={() => setDrawerOpen((o) => !o)}>
              <Icon name={drawerOpen ? "x" : "menu"} size={18} />
            </button>
          )}
          <button className="brand" onClick={() => { setPage("map"); home(); }} aria-label="Keepwood home">
            <Logo />
            <span className="brand__name">Keepwood</span>
            <span className="brand__tag">Satellite-verified forest payouts on Fiber</span>
          </button>
        </div>
        <nav className="topnav" aria-label="Pages">
          <button type="button" className={page === "map" ? "is-active" : ""} aria-current={page === "map" ? "page" : undefined} onClick={() => setPage("map")}>
            <Icon name="layers" size={14} /> Explorer
          </button>
          <button type="button" className={page === "impact" ? "is-active" : ""} aria-current={page === "impact" ? "page" : undefined} onClick={() => setPage("impact")}>
            <Icon name="activity" size={14} /> Impact
          </button>
        </nav>
        <div className="top__right">
          {jobs.length > 0 && (
            <div className="jobwrap" ref={jobsWrapRef}>
              <button
                type="button"
                className={`jobpill ${hasActiveJobs ? "is-live" : ""}`}
                aria-expanded={jobsOpen}
                onClick={() => setJobsOpen((o) => !o)}
                title="View live satellite processing and recent runs"
              >
                <StatusDot tone={hasActiveJobs ? "info" : "success"} pulse={hasActiveJobs} />
                {hasActiveJobs ? (
                  <>
                    <span className="opt-txt">{activeJobs.length === 1 ? "Processing" : `${activeJobs.length} running`}</span>
                    <b>{activeJobs[0].pct}%</b>
                  </>
                ) : (
                  <>
                    <span className="opt-txt">Jobs</span>
                    <b>{jobs.length}</b>
                  </>
                )}
              </button>
              {jobsOpen && (
                <div className="jobpop" role="dialog" aria-label="Live processing queue">
                  <div className="jobpop__head">
                    <span>{hasActiveJobs ? `${activeJobs.length} active job${activeJobs.length > 1 ? "s" : ""}` : "Recent jobs"}</span>
                    <span className="muted">Click to inspect</span>
                  </div>
                  <div className="jobpop__list">
                    {jobs.map((j) => {
                      const live = j.state === "running" || j.state === "queued";
                      const title = j.parcel_name ? parcelLabel(j.parcel_name).title : j.parcel_id;
                      const mins = Math.floor(Math.max(0, j.elapsed_s) / 60);
                      const secs = Math.floor(Math.max(0, j.elapsed_s) % 60);
                      const elapsed = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
                      return (
                        <button key={j.id} type="button" className={`jobitem ${live ? "is-live" : ""}`} onClick={() => openJob(j)}>
                          <div className="jobitem__top">
                            <span className="jobitem__title">{title}</span>
                            <Badge tone={j.state === "done" ? "success" : j.state === "failed" ? "danger" : "info"} dot={live} pulse={live}>
                              {j.state === "running" ? `${j.pct}%` : j.state === "queued" ? "Queued" : j.state === "done" ? "Done" : "Failed"}
                            </Badge>
                          </div>
                          <div className="jobitem__meta">
                            <span>{j.kind === "period" ? "Payout period" : "Verification"} · {fmtDate(j.period_start)} → {fmtDate(j.period_end)}</span>
                            <span>{elapsed}</span>
                          </div>
                          {live && (
                            <div className="jobitem__bar">
                              <span style={{ width: `${Math.max(4, Math.min(100, j.pct))}%` }} />
                            </div>
                          )}
                          <div className="jobitem__msg">{j.message || j.stage}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
          <Badge tone="accent" dot className="opt-badge">CKB Testnet</Badge>
          <button className="netpill" onClick={() => { setPage("map"); go({ kind: "network" }); }} title="Fiber nodes, payment channels and wallets">
            <span className="netpill__item"><StatusDot tone={netTone} pulse={!status} /> <span className="opt-txt">Fiber </span><b>{nodesOnline}/{nodes.length || "–"}</b></span>
            <span className="netpill__sep opt" />
            <span className="netpill__item opt"><Icon name="cpu" size={14} /> Analyzer <b>{status ? (status.worker_ok ? "online" : "down") : "…"}</b></span>
          </button>
          <IconButton icon="info" label="About this demo" onClick={() => setShowNotice(true)} />
        </div>
      </header>

      {drawerOpen && <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}

      <aside className="side">
        <div className="side__mobhead">
          <span>Monitored sites</span>
          <IconButton icon="x" size="sm" label="Close sites drawer" onClick={() => setDrawerOpen(false)} />
        </div>
        <section className="side__section">
          <div className="side__title"><span>Reference sites</span><span className="count">{presets.length}</span></div>
          <ul className="plist">
            {presets.map((p) => <ParcelItem key={p.id} p={p} active={p.id === selectedId} busy={busyParcelIds.has(p.id)} result={results[p.id]} onClick={() => go({ kind: "parcel", id: p.id })} />)}
          </ul>
        </section>

        <section className="side__section">
          <div className="side__title"><span>Your parcels</span><span className="count">{mine.length}</span></div>
          <Button variant={drawing ? "secondary" : "outline"} icon={drawing ? "x" : "pen"} block
            onClick={() => (drawing ? cancelDrawing() : startDrawing())}>
            {drawing ? "Cancel drawing" : "Draw or import site"}
          </Button>
          <ul className="plist">
            {mine.slice(minePage * MINE_PAGE, (minePage + 1) * MINE_PAGE).map((p) => <ParcelItem key={p.id} p={p} active={p.id === selectedId} busy={busyParcelIds.has(p.id)} result={results[p.id]} onClick={() => go({ kind: "parcel", id: p.id })} />)}
          </ul>
          <Pagination page={minePage} pageSize={MINE_PAGE} total={mine.length} onChange={setMinePage} />
        </section>

        <section className="legend">
          <div className="legend__row"><StatusDot tone="success" /><span><b>Forest intact</b> · steward paid</span></div>
          <div className="legend__row"><StatusDot tone="danger" /><span><b>Forest loss flagged</b> · funder refunded</span></div>
          <div className="legend__row"><StatusDot tone="neutral" /><span><b>No clear imagery</b> · funder refunded</span></div>
        </section>
      </aside>

      <main className="mapwrap">
        <MapView
          parcels={parcels}
          selectedId={selectedId}
          resultByParcel={results}
          overlay={overlayAnalysis?.overlay ?? null}
          overlayOpacity={overlayOpacity}
          showNdvi={layers.ndvi}
          showLoss={layers.loss}
          showPrior={layers.prior}
          drawing={drawing}
          drawClosed={drawClosed}
          draftPoints={draft}
          selectedVertex={selectedVertex}
          getMapCenterRef={getMapCenterRef}
          onSelect={(id) => go({ kind: "parcel", id })}
          onStartDraw={startDrawing}
          onDraftPoint={(pt) => { setDrawErr(""); setSelectedVertex(null); setDraft((d) => [...d, pt]); }}
          onUpdateDraftPoint={(i, pt) => setDraft((d) => d.map((p, k) => (k === i ? pt : p)))}
          onSelectVertex={setSelectedVertex}
          onRemoveDraftPoint={(i) => {
            setSelectedVertex(null);
            setDraft((d) => {
              const next = d.filter((_, k) => k !== i);
              if (next.length < 3) setDrawClosed(false);
              return next;
            });
          }}
          onCloseDraft={() => { setSelectedVertex(null); setDrawClosed(true); }}
        />
        {drawing && (
          <MapDrawHUD
            points={draft}
            closed={drawClosed}
            selectedVertex={selectedVertex}
            name={draftName}
            error={drawErr}
            saving={saving}
            onNameChange={setDraftName}
            onAddCenter={addCenterPoint}
            onRemoveSelectedVertex={() => {
              if (selectedVertex == null) return;
              const idx = selectedVertex;
              setSelectedVertex(null);
              setDraft((d) => {
                const next = d.filter((_, k) => k !== idx);
                if (next.length < 3) setDrawClosed(false);
                return next;
              });
            }}
            onUndo={() => {
              setSelectedVertex(null);
              setDraft((d) => {
                const next = d.slice(0, -1);
                if (next.length < 3) setDrawClosed(false);
                return next;
              });
            }}
            onClear={() => { setDraft([]); setSelectedVertex(null); setDrawClosed(false); setDrawErr(""); }}
            onToggleClosed={() => { setSelectedVertex(null); setDrawClosed((c) => !c); }}
            onSave={saveDraft}
            onImportGeoJSON={importDraftGeoJSON}
            onCancel={cancelDrawing}
          />
        )}
        {view.kind === "parcel" && selected && !drawing && (
          <MapTimeline key={selected.id} parcelId={selected.id} onSelect={setOverlayAnalysis}
            opacity={overlayOpacity} onOpacityChange={setOverlayOpacity}
            layers={{ ...layers, set: (k, v) => setLayers((l) => ({ ...l, [k]: v })) }} />
        )}
      </main>

      <section className="panel" ref={panelRef}>
        <div className="sheet-grip" onClick={cycleSheet} onTouchStart={onSheetTouchStart} onTouchEnd={onSheetTouchEnd}
          role="button" tabIndex={0} aria-label={sheet === "peek" ? "Expand details" : "Adjust panel height"}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), cycleSheet())}>
          <span className="sheet-grip__bar" />
          <div className="sheet-grip__row">
            <span className="sheet-grip__left">
              {view.kind !== "intro" && (
                <IconButton icon="arrowLeft" label="Back" size="sm"
                  onClick={(e) => { e.stopPropagation(); (history.length ? back : home)(); }} />
              )}
              <span className="sheet-grip__title">{sheetTitle}</span>
            </span>
            <span className="sheet-grip__hint">{sheet === "peek" ? "Details ▲" : sheet === "half" ? "Full ▲" : "Map ▼"}</span>
          </div>
        </div>
        {view.kind !== "intro" && (
          <div className="panel__bar">
            <IconButton icon="arrowLeft" label="Back" size="sm" onClick={history.length ? back : home} />
            <span className="panel__crumb">{crumb}</span>
          </div>
        )}
        {view.kind === "intro" && <Intro onPick={(id) => go({ kind: "parcel", id })} presets={presets} results={results} />}
        {view.kind === "network" && <NetworkPanel status={status} />}
        {view.kind === "parcel" && selected && (
          <ParcelPanel
            key={selected.id}
            parcel={selected}
            activeJobs={jobs}
            onResult={onResult}
            onJobStarted={trackJob}
            assets={status?.assets}
            onOpenAnalysis={(id, initial) => go({ kind: "analysis", id, parcelId: selected.id, initial })}
            onOpenPeriod={(id, initial) => go({ kind: "period", id, parcelId: selected.id, initial })}
          />
        )}
        {view.kind === "analysis" && (
          <AnalysisDetail key={view.id} id={view.id} initial={view.initial} parcelName={selected?.name}
            onAnalysis={setOverlayAnalysis} onJobUpdate={trackJob}
            onOpenAnalysis={(id, initial) => go({ kind: "analysis", id, parcelId: view.parcelId, initial })}
            layers={{ ...layers, set: (k, v) => setLayers((l) => ({ ...l, [k]: v })) }} />
        )}
        {view.kind === "period" && (
          <PeriodDetail key={view.id} id={view.id} initial={view.initial} parcelName={selected?.name}
            onAnalysis={setOverlayAnalysis} onJobUpdate={trackJob}
            onOpenAnalysis={(id, initial) => go({ kind: "analysis", id, parcelId: view.parcelId, initial })} />
        )}
      </section>
      {page === "manage" && (
        <main className="impact">
          <ManageSites
            parcels={parcels}
            onRefresh={loadParcels}
            onBack={() => setPage("map")}
            onOpenParcel={(id) => { setPage("map"); go({ kind: "parcel", id }); }}
            onOpenAnalysis={(parcelId, id) => { setPage("map"); go({ kind: "analysis", id, parcelId }); }}
            onStartDraw={() => { setPage("map"); startDrawing(); }}
          />
        </main>
      )}
      {page === "impact" && (
        <main className="impact">
          <StatsPage
            onOpenPeriod={(parcelId, id) => { setPage("map"); go({ kind: "period", id, parcelId }); }}
            onOpenParcel={(id) => { setPage("map"); go({ kind: "parcel", id }); }}
          />
        </main>
      )}
      <Notice open={showNotice} onClose={closeNotice} />
    </div>
  );
}

function ParcelItem({ p, active, busy, result, onClick }: { p: Parcel; active: boolean; busy?: boolean; result?: string; onClick: () => void }) {
  const l = parcelLabel(p.name);
  return (
    <li>
      <button className={`pitem ${active ? "is-active" : ""}`} onClick={onClick} aria-current={active || undefined}>
        <StatusDot tone={busy ? "info" : result ? resultTone(result) : p.kind === "preset" ? "info" : "warning"} pulse={busy} />
        <span className="pitem__text">
          <span className="pitem__name">{l.title}</span>
          <span className="pitem__meta">{busy ? "Analyzing satellite imagery…" : [l.country, fmtArea(p.area_ha), l.role].filter(Boolean).join(" · ")}</span>
        </span>
        <Icon name="chevronRight" size={15} className="pitem__chev" />
      </button>
    </li>
  );
}

const FLOW: { icon: "lock" | "satellite" | "hash" | "zap"; title: string; text: string }[] = [
  { icon: "lock", title: "Lock", text: "The funder's payout is locked in a Fiber hold invoice. Keepwood never holds the funds — only the release secret (preimage)." },
  { icon: "satellite", title: "Check", text: "Sentinel-2 optical imagery against a 3-year seasonal baseline, Sentinel-1 radar during cloud cover, plus Landsat history." },
  { icon: "hash", title: "Prove", text: "The SHA-256 hash of the verification report is anchored on CKB before any funds move." },
  { icon: "zap", title: "Pay or refund", text: "Forest intact: reveal the release secret and the steward is paid in seconds. Otherwise the funder is refunded immediately." },
];

function Intro({ presets, onPick, results }: { presets: Parcel[]; onPick: (id: string) => void; results: Record<string, string> }) {
  return (
    <div className="panel-body">
      <div className="hero">
        <Badge tone="accent" dot pulse>Live on CKB testnet</Badge>
        <h2>Pay for forests that are still standing.</h2>
        <p className="lead">
          A funder commits a payout for a forest parcel. Keepwood checks it with free satellite data and pays the steward only if the
          forest is still there. Otherwise the money goes back to the funder.
        </p>
      </div>

      <section className="kw-card">
        <ol className="flow">
          {FLOW.map((f) => (
            <li key={f.title}>
              <span className="flow__n"><Icon name={f.icon} size={14} /></span>
              <div><b>{f.title}</b><span>{f.text}</span></div>
            </li>
          ))}
        </ol>
      </section>

      <div className="stack-sm">
        <div className="side__title" style={{ padding: 0 }}><span>Explore a reference site</span></div>
        <div className="quick">
          {presets.map((p) => {
            const l = parcelLabel(p.name);
            return (
            <button key={p.id} className="pitem pitem--card" onClick={() => onPick(p.id)}>
              <StatusDot tone={results[p.id] ? resultTone(results[p.id]) : "info"} />
              <span className="pitem__text">
                <span className="pitem__name">{l.title}</span>
                <span className="pitem__meta">{[l.country, fmtArea(p.area_ha), l.role].filter(Boolean).join(" · ")}</span>
              </span>
              <Icon name="arrowRight" size={15} className="kw-muted" />
            </button>
            );
          })}
        </div>
      </div>

      <section className="kw-card">
        <header className="kw-card__head">
          <div className="kw-card__title"><span className="kw-card__icon"><Icon name="tree" size={15} /></span><div>For net-zero programs<div className="kw-card__subtitle">Contribution, not offset</div></div></div>
        </header>
        <p className="note">
          Companies with net-zero targets can fund forest protection beyond their value chain and see each payout tied to verified
          results, with an estimated carbon figure. Keepwood issues no carbon credits and makes no carbon-neutral claims.
        </p>
      </section>

      <p className="note">
        Testnet only, no real money. All Fiber nodes are run by Keepwood for this demo. Results are for reference only and have not been
        validated against field data at the surveyed sites.
      </p>
    </div>
  );
}
