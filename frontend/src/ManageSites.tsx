import { useEffect, useMemo, useState } from "react";
import { Analysis, Geometry, Parcel, api, getAdminToken, isBusyAnalysis, parcelLabel, setAdminToken } from "./api";
import { ResultBadge } from "./Panels";
import {
  Alert, Badge, Button, Card, DatePicker, Empty, Field, FileButton, IconButton, Modal, Segmented, Switch, TextInput, Timestamp,
  fmtDate, localTzLabel, monthRange, periodDays, rollingRange, useToast,
} from "./ui";

const fmtHa = (ha: number) => `${Math.round(ha).toLocaleString("en-US")} ha`;

function parseGeoJSON(raw: string): Geometry {
  const obj = JSON.parse(raw) as Record<string, unknown>;
  let g: Record<string, unknown> = obj;
  if (g.type === "FeatureCollection" && Array.isArray(g.features) && g.features.length > 0) {
    g = (g.features[0] as Record<string, unknown>).geometry as Record<string, unknown>;
  } else if (g.type === "Feature") {
    g = g.geometry as Record<string, unknown>;
  }
  if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon") || !Array.isArray(g.coordinates)) {
    throw new Error("GeoJSON must be a Polygon, MultiPolygon, Feature, or FeatureCollection.");
  }
  return { type: g.type as "Polygon" | "MultiPolygon", coordinates: g.coordinates };
}

interface Props {
  parcels: Parcel[];
  onRefresh: () => Promise<void>;
  onOpenParcel: (id: string) => void;
  onOpenAnalysis: (parcelId: string, analysisId: string) => void;
  onStartDraw: () => void;
}

export default function ManageSites({ parcels, onRefresh, onOpenParcel, onOpenAnalysis, onStartDraw }: Props) {
  const toast = useToast();
  const [filter, setFilter] = useState<"all" | "preset" | "user">("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  // Monitored period for single or batch re-analysis
  const def = useMemo(() => monthRange(1), []);
  const [start, setStart] = useState(def.start);
  const [end, setEnd] = useState(def.end);
  const [anchor, setAnchor] = useState(false);
  const days = periodDays(start, end);
  const rangeErr = end <= start ? "End date must be after start date." : days > 120 ? "Period is limited to 120 days." : "";

  // Live jobs started from this page: parcelId -> Analysis
  const [jobs, setJobs] = useState<Record<string, Analysis>>({});
  const [busyBatch, setBusyBatch] = useState(false);
  const [busyId, setBusyId] = useState("");

  // Admin token (session only) for editing/resetting reference sites & bypassing rate limits
  const [adminToken, setTokenState] = useState(() => getAdminToken());
  const [adminModal, setAdminModal] = useState(false);
  const [tokenDraft, setTokenDraft] = useState(adminToken);

  // Import GeoJSON modal
  const [importOpen, setImportOpen] = useState(false);
  const [impName, setImpName] = useState("");
  const [impNote, setImpNote] = useState("");
  const [impGeo, setImpGeo] = useState("");
  const [impErr, setImpErr] = useState("");
  const [impSaving, setImpSaving] = useState(false);

  // Edit parcel modal
  const [editing, setEditing] = useState<Parcel | null>(null);
  const [editName, setEditName] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editGeo, setEditGeo] = useState("");
  const [editErr, setEditErr] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  // Confirm delete / reset modal
  const [confirm, setConfirm] = useState<{ kind: "delete" | "reset"; parcel: Parcel } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const hasAdmin = !!adminToken;

  // Poll any active jobs queued from this page
  const activeJobIds = useMemo(
    () => Object.values(jobs).filter((a) => isBusyAnalysis(a)).map((a) => a.id).join(","),
    [jobs],
  );
  useEffect(() => {
    if (!activeJobIds) return;
    let alive = true;
    const poll = async () => {
      const ids = activeJobIds.split(",");
      let finishedAny = false;
      for (const id of ids) {
        try {
          const updated = await api.analysis(id);
          if (!alive) return;
          setJobs((prev) => ({ ...prev, [updated.parcel_id]: updated }));
          if (!isBusyAnalysis(updated)) finishedAny = true;
        } catch { /* retry next tick */ }
      }
      if (finishedAny && alive) void onRefresh();
    };
    const t = setInterval(poll, 3000);
    return () => { alive = false; clearInterval(t); };
  }, [activeJobIds, onRefresh]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return parcels.filter((p) => {
      if (filter !== "all" && p.kind !== filter) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.note.toLowerCase().includes(q) || p.id.toLowerCase().includes(q);
    });
  }, [parcels, filter, query]);

  const allSelected = filtered.length > 0 && filtered.every((p) => selected.has(p.id));
  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) filtered.forEach((p) => next.delete(p.id));
      else filtered.forEach((p) => next.add(p.id));
      return next;
    });
  }
  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function runOne(p: Parcel) {
    if (rangeErr) return;
    setBusyId(p.id);
    try {
      const an = await api.runAnalysis(p.id, start, end, anchor);
      setJobs((prev) => ({ ...prev, [p.id]: an }));
      toast({ tone: "info", title: "Re-analysis queued", text: `${parcelLabel(p.name).title} · ${fmtDate(start)} → ${fmtDate(end)}` });
    } catch (e) {
      toast({ tone: "danger", title: "Could not start check", text: (e as Error).message });
    } finally {
      setBusyId("");
    }
  }

  async function runBatch() {
    if (rangeErr || !selected.size) return;
    setBusyBatch(true);
    let ok = 0;
    let firstErr = "";
    const targets = parcels.filter((p) => selected.has(p.id));
    for (const p of targets) {
      try {
        const an = await api.runAnalysis(p.id, start, end, anchor);
        setJobs((prev) => ({ ...prev, [p.id]: an }));
        ok++;
      } catch (e) {
        if (!firstErr) firstErr = (e as Error).message;
      }
    }
    setBusyBatch(false);
    if (ok) toast({ tone: "info", title: `Queued ${ok} satellite check${ok === 1 ? "" : "s"}`, text: `${fmtDate(start)} → ${fmtDate(end)}. Jobs run sequentially.` });
    if (firstErr) toast({ tone: "danger", title: "Some checks failed to queue", text: firstErr });
  }

  async function saveImport() {
    setImpErr("");
    if (!impName.trim()) return setImpErr("Give the test site a name.");
    if (!impGeo.trim()) return setImpErr("Upload a .geojson file or paste GeoJSON coordinates.");
    let geom: Geometry;
    try { geom = parseGeoJSON(impGeo); }
    catch (e) { return setImpErr((e as Error).message); }
    setImpSaving(true);
    try {
      const created = await api.createParcel(impName.trim(), geom, impNote.trim(), "imported GeoJSON");
      await onRefresh();
      setImportOpen(false); setImpName(""); setImpNote(""); setImpGeo("");
      toast({ tone: "success", title: "Test site added", text: `${created.name} · ${fmtHa(created.area_ha)}` });
    } catch (e) {
      setImpErr((e as Error).message);
    } finally {
      setImpSaving(false);
    }
  }

  function openEdit(p: Parcel) {
    setEditing(p);
    setEditName(p.name);
    setEditNote(p.note);
    setEditGeo("");
    setEditErr("");
  }

  async function saveEdit() {
    if (!editing) return;
    setEditErr("");
    if (!editName.trim()) return setEditErr("Name is required.");
    let geom: Geometry | undefined;
    if (editGeo.trim()) {
      try { geom = parseGeoJSON(editGeo); }
      catch (e) { return setEditErr((e as Error).message); }
    }
    setEditSaving(true);
    try {
      await api.updateParcel(editing.id, { name: editName.trim(), note: editNote.trim(), ...(geom ? { geometry: geom } : {}) });
      await onRefresh();
      setEditing(null);
      toast({ tone: "success", title: "Site updated", text: editName.trim() });
    } catch (e) {
      setEditErr((e as Error).message);
    } finally {
      setEditSaving(false);
    }
  }

  async function runConfirm() {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      if (confirm.kind === "delete") {
        await api.deleteParcel(confirm.parcel.id);
        setSelected((prev) => { const n = new Set(prev); n.delete(confirm.parcel.id); return n; });
        toast({ tone: "success", title: "Site deleted", text: parcelLabel(confirm.parcel.name).title });
      } else {
        const res = await api.resetParcel(confirm.parcel.id);
        toast({ tone: "success", title: "History cleared", text: `Removed ${res.analyses_deleted} checks and ${res.periods_deleted} periods.` });
      }
      setConfirm(null);
      await onRefresh();
    } catch (e) {
      toast({ tone: "danger", title: "Action failed", text: (e as Error).message });
    } finally {
      setConfirmBusy(false);
    }
  }

  function saveAdminToken() {
    setAdminToken(tokenDraft);
    setTokenState(tokenDraft.trim());
    setAdminModal(false);
    toast({ tone: tokenDraft.trim() ? "success" : "info", title: tokenDraft.trim() ? "Admin token saved" : "Admin token cleared",
      text: tokenDraft.trim() ? "Stored in this browser tab only (sessionStorage)." : "Returned to public demo mode." });
  }

  const presetCount = parcels.filter((p) => p.kind === "preset").length;
  const userCount = parcels.length - presetCount;

  return (
    <div className="st-page">
      <div className="st-wrap">
        <header className="st-head">
          <div>
            <div className="eyebrow">Test sites &amp; re-analysis · Local time ({localTzLabel()})</div>
            <h1>Manage monitored sites</h1>
            <p>Add, edit, or remove test polygons (GeoJSON or drawn on map) and run fresh satellite checks for any period since 2018.</p>
          </div>
          <div className="row gap wrap">
            <Button variant="primary" size="sm" icon="upload" onClick={() => { setImpErr(""); setImportOpen(true); }}>Import GeoJSON</Button>
            <Button variant="outline" size="sm" icon="pen" onClick={onStartDraw}>Draw on map</Button>
            <Button variant={hasAdmin ? "secondary" : "ghost"} size="sm" icon="lock" onClick={() => { setTokenDraft(adminToken); setAdminModal(true); }}>
              {hasAdmin ? "Admin unlocked" : "Admin token"}
            </Button>
          </div>
        </header>

        <Card title="Re-analysis period" icon="refresh"
          subtitle={`Monitored window: ${fmtDate(start)} → ${fmtDate(end)} (${days} days) · checks run without locking Fiber funds`}
          actions={
            <Button variant="primary" size="sm" icon="satellite" loading={busyBatch}
              disabled={!selected.size || !!rangeErr} onClick={runBatch}>
              Re-analyze selected ({selected.size})
            </Button>
          }>
          <div className="mg-bar">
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
            <div className="mg-dates">
              <Field label="Period start"><DatePicker value={start} onChange={setStart} /></Field>
              <Field label="Period end" error={rangeErr || undefined}><DatePicker value={end} onChange={setEnd} min={start} /></Field>
              <div className="mg-switch">
                <Switch checked={anchor} onChange={setAnchor} label="Anchor on CKB" description="Write SHA-256 proof on chain" />
              </div>
            </div>
          </div>
          {!hasAdmin && (
            <p className="note">Public demo limits write requests to 6 per 10 minutes. Set your Admin token above for unlimited batch re-analysis or editing reference sites.</p>
          )}
        </Card>

        <Card title="All test sites" icon="layers"
          subtitle={`${parcels.length} sites · ${presetCount} reference · ${userCount} custom`}
          actions={
            <div className="row gap wrap">
              <Segmented value={filter} onChange={setFilter} items={[
                { value: "all", label: `All (${parcels.length})` },
                { value: "preset", label: `Reference (${presetCount})` },
                { value: "user", label: `Custom (${userCount})` },
              ]} />
            </div>
          }>
          <div className="mg-toolbar">
            <label className="mg-check">
              <input type="checkbox" checked={allSelected} onChange={toggleAll} />
              <span>Select all shown ({filtered.length})</span>
            </label>
            <div className="mg-search">
              <TextInput icon="search" value={query} onChange={setQuery} placeholder="Search by name, ID or note…" />
            </div>
          </div>

          {filtered.length === 0 ? (
            <Empty icon="layers" title="No sites match">Try clearing your search or import a GeoJSON polygon above.</Empty>
          ) : (
            <div className="st-tablewrap">
              <table className="st-table st-table--rows mg-table">
                <thead>
                  <tr>
                    <th style={{ width: 32 }} />
                    <th>Site</th>
                    <th className="num">Area</th>
                    <th>History</th>
                    <th>Latest check</th>
                    <th style={{ textAlign: "right" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((p) => {
                    const l = parcelLabel(p.name);
                    const job = jobs[p.id];
                    const canMutate = p.kind === "user" || hasAdmin;
                    const busy = busyId === p.id || (job && isBusyAnalysis(job));
                    return (
                      <tr key={p.id}>
                        <td>
                          <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggleOne(p.id)}
                            aria-label={`Select ${l.title}`} />
                        </td>
                        <td>
                          <div className="mg-site">
                            <div className="row gap wrap">
                              <button type="button" className="st-link" onClick={() => onOpenParcel(p.id)}>{l.title}</button>
                              <Badge tone={p.kind === "preset" ? "info" : "neutral"}>{p.kind === "preset" ? "Reference" : "Custom"}</Badge>
                              {l.role && <Badge tone={l.role.toLowerCase().includes("clearing") || l.role.toLowerCase().includes("loss") ? "danger" : "success"}>{l.role}</Badge>}
                            </div>
                            <div className="mg-meta">
                              {l.country && <>{l.country} · </>}
                              <span className="mono">{p.id}</span> · Added <Timestamp value={p.created_at} year={false} />
                            </div>
                            {p.note && <div className="mg-note">{p.note}</div>}
                          </div>
                        </td>
                        <td className="num">{fmtHa(p.area_ha)}</td>
                        <td>
                          <div className="mg-counts">
                            <span><b>{p.analysis_count ?? 0}</b> checks</span>
                            <span><b>{p.period_count ?? 0}</b> payouts</span>
                          </div>
                        </td>
                        <td>
                          {job ? (
                            <div className="mg-latest">
                              <div className="row gap">
                                <ResultBadge result={job.result} job={job.job} />
                                <button type="button" className="st-link small" onClick={() => onOpenAnalysis(p.id, job.id)}>Open report</button>
                              </div>
                              <div className="mg-meta">{fmtDate(job.period_start)} → {fmtDate(job.period_end)} · <Timestamp value={job.updated_at} year={false} /></div>
                            </div>
                          ) : p.last_result ? (
                            <div className="mg-latest">
                              <ResultBadge result={p.last_result} job="done" />
                              <div className="mg-meta">
                                {p.last_period_start && p.last_period_end ? `${fmtDate(p.last_period_start)} → ${fmtDate(p.last_period_end)} · ` : ""}
                                <Timestamp value={p.last_checked_at} year={false} />
                              </div>
                            </div>
                          ) : (
                            <span className="muted small">Not checked yet</span>
                          )}
                        </td>
                        <td>
                          <div className="mg-actions">
                            <Button variant="outline" size="sm" icon="refresh" loading={busy} disabled={!!rangeErr}
                              title={`Run fresh check for ${fmtDate(start)} → ${fmtDate(end)}`} onClick={() => runOne(p)}>
                              Re-analyze
                            </Button>
                            <IconButton icon="eye" size="sm" label="Open on map" onClick={() => onOpenParcel(p.id)} />
                            <IconButton icon="pen" size="sm" label={canMutate ? "Edit site" : "Unlock Admin token to edit reference sites"}
                              disabled={!canMutate} onClick={() => openEdit(p)} />
                            {hasAdmin && (
                              <IconButton icon="undo" size="sm" label="Reset check & payout history"
                                onClick={() => setConfirm({ kind: "reset", parcel: p })} />
                            )}
                            <IconButton icon="trash" size="sm" label={canMutate ? "Delete site" : "Unlock Admin token to delete reference sites"}
                              disabled={!canMutate} onClick={() => setConfirm({ kind: "delete", parcel: p })} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* Import GeoJSON modal */}
      <Modal open={importOpen} onClose={() => setImportOpen(false)} eyebrow="New test site" title="Import GeoJSON boundary"
        footer={
          <>
            <Button variant="ghost" onClick={() => setImportOpen(false)}>Cancel</Button>
            <Button variant="primary" icon="check" loading={impSaving} onClick={saveImport}>Create site</Button>
          </>
        }>
        <div className="stack">
          <Field label="Site name" hint="e.g. Nam Cat Tien block 2, Vietnam (intact site)">
            <TextInput value={impName} onChange={setImpName} placeholder="Site name" maxLength={120} autoFocus />
          </Field>
          <Field label="Notes (optional)" hint="Expected outcome, forest type, or reference source">
            <textarea className="kw-textarea" rows={2} value={impNote} onChange={(e) => setImpNote(e.target.value)} maxLength={600}
              placeholder="e.g. Dry-season dipterocarp forest, expected intact." />
          </Field>
          <Field label="GeoJSON boundary" hint="Polygon, MultiPolygon, Feature or FeatureCollection (1–12,000 ha, EPSG:4326)" error={impErr || undefined}>
            <div className="stack-sm">
              <FileButton accept=".geojson,.json,application/geo+json,application/json" onFile={async (f) => {
                const txt = await f.text();
                setImpGeo(txt);
                if (!impName.trim()) setImpName(f.name.replace(/\.(geo)?json$/i, "").replace(/[-_]+/g, " "));
                setImpErr("");
              }}>Choose .geojson file</FileButton>
              <textarea className="kw-textarea mono" rows={5} value={impGeo} onChange={(e) => setImpGeo(e.target.value)}
                placeholder='{"type":"Polygon","coordinates":[[[106.8,10.5],...]]}' />
            </div>
          </Field>
        </div>
      </Modal>

      {/* Edit site modal */}
      <Modal open={!!editing} onClose={() => setEditing(null)} eyebrow={editing?.id} title="Edit test site"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button variant="primary" icon="check" loading={editSaving} onClick={saveEdit}>Save changes</Button>
          </>
        }>
        <div className="stack">
          <Field label="Site name">
            <TextInput value={editName} onChange={setEditName} maxLength={120} autoFocus />
          </Field>
          <Field label="Notes">
            <textarea className="kw-textarea" rows={3} value={editNote} onChange={(e) => setEditNote(e.target.value)} maxLength={600} />
          </Field>
          <Field label="Replace boundary (optional)" hint="Upload a new .geojson to update the polygon. Leave blank to keep current boundary." error={editErr || undefined}>
            <div className="stack-sm">
              <FileButton accept=".geojson,.json,application/geo+json,application/json" onFile={async (f) => { setEditGeo(await f.text()); setEditErr(""); }}>
                Upload replacement .geojson
              </FileButton>
              {editGeo && <Badge tone="info" icon="check">New GeoJSON loaded ({editGeo.length.toLocaleString("en-US")} bytes)</Badge>}
            </div>
          </Field>
        </div>
      </Modal>

      {/* Confirm delete / reset modal */}
      <Modal open={!!confirm} onClose={() => setConfirm(null)} eyebrow={confirm?.parcel.id}
        title={confirm?.kind === "delete" ? "Delete test site?" : "Reset check & payout history?"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" loading={confirmBusy} onClick={runConfirm}>
              {confirm?.kind === "delete" ? "Delete permanently" : "Reset history"}
            </Button>
          </>
        }>
        {confirm && (
          <Alert tone="danger" title={parcelLabel(confirm.parcel.name).title}>
            {confirm.kind === "delete"
              ? "This removes the parcel, all its checks, payout records, and prior-loss masks. Parcels with an active CKB escrow or in-progress payout cannot be deleted."
              : "This deletes all past checks, payout records, and stored loss-history masks for this site so you can re-analyze from scratch. On-chain CKB proofs are unaffected."}
          </Alert>
        )}
      </Modal>

      {/* Admin token modal */}
      <Modal open={adminModal} onClose={() => setAdminModal(false)} eyebrow="Server authorization" title="Admin token"
        footer={
          <>
            {hasAdmin && <Button variant="ghost" onClick={() => { setTokenDraft(""); setAdminToken(""); setTokenState(""); setAdminModal(false); }}>Clear token</Button>}
            <Button variant="primary" icon="check" onClick={saveAdminToken}>Save for this tab</Button>
          </>
        }>
        <div className="stack">
          <p className="note">
            Matches <code>KW_ADMIN_TOKEN</code> on the Go API. Unlocks editing/resetting reference sites and skips the public 6-requests/10-min rate limit for batch re-analysis.
          </p>
          <Field label="X-Admin-Token">
            <TextInput value={tokenDraft} onChange={setTokenDraft} placeholder="Paste KW_ADMIN_TOKEN" mono autoFocus onEnter={saveAdminToken} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
