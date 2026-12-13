import { MutableRefObject, useEffect, useRef, useState } from "react";
import maplibregl, { GeoJSONSource, ImageSource, LngLatBoundsLike, Map as MLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { RESULT_LABEL, humanize, parcelLabel } from "./api";
import type { Geometry, Overlay, Parcel } from "./api";
import { LngLat, fmtCoord } from "./geo";
import { Icon } from "./ui";

export type Basemap = "satellite" | "hybrid" | "dark";

interface Props {
  parcels: Parcel[];
  selectedId: string | null;
  resultByParcel: Record<string, string>;
  overlay: Overlay | null;
  overlayOpacity: number;
  showNdvi: boolean;
  showLoss: boolean;
  showPrior: boolean;
  drawing: boolean;
  drawClosed: boolean;
  draftPoints: LngLat[];
  selectedVertex: number | null;
  getMapCenterRef: MutableRefObject<(() => LngLat | null) | null>;
  onSelect: (id: string) => void;
  onStartDraw: () => void;
  onDraftPoint: (p: LngLat) => void;
  onUpdateDraftPoint: (index: number, p: LngLat) => void;
  onSelectVertex: (index: number | null) => void;
  onRemoveDraftPoint: (index: number) => void;
  onCloseDraft: () => void;
}

const STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    imagery: {
      type: "raster",
      tiles: ["https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      maxzoom: 18,
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
    },
    darkbase: {
      type: "raster",
      tiles: ["https://services.arcgisonline.com/arcgis/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      maxzoom: 16,
      attribution: "© Esri, HERE, Garmin, OpenStreetMap",
    },
    labels: {
      type: "raster",
      tiles: ["https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      maxzoom: 18,
    },
  },
  layers: [
    { id: "imagery", type: "raster", source: "imagery" },
    { id: "darkbase", type: "raster", source: "darkbase", layout: { visibility: "none" } },
  ],
};

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const BLANK_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const NEAR_ZOOM = 8;
const SNAP_PX = 16;

function bboxOf(g: Geometry): [number, number, number, number] {
  const b = [180, 90, -180, -90] as [number, number, number, number];
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === "number") {
      const [x, y] = c as number[];
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return b;
}

type Ring = [number, number][];

function outerRings(g: Geometry): Ring[] {
  const c = g.coordinates as unknown;
  if (g.type === "Polygon") return [(c as Ring[])[0]];
  if (g.type === "MultiPolygon") return (c as Ring[][]).map((poly) => poly[0]);
  return [];
}

function anchorPoint(g: Geometry): [number, number] {
  const b = bboxOf(g);
  const rings = outerRings(g);
  let best: [number, number] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  let bestW = -1;
  for (const f of [0.5, 0.4, 0.6, 0.3, 0.7]) {
    const y = b[1] + (b[3] - b[1]) * f;
    for (const r of rings) {
      const xs: number[] = [];
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [x1, y1] = r[i], [x2, y2] = r[j];
        if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
      }
      xs.sort((a, c) => a - c);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const w = (xs[k + 1] - xs[k]) * (1 - Math.abs(f - 0.5));
        if (w > bestW) { bestW = w; best = [(xs[k] + xs[k + 1]) / 2, y]; }
      }
    }
  }
  return best;
}

const corners = (b: [number, number, number, number]): [[number, number], [number, number], [number, number], [number, number]] => [
  [b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]],
];

const TREE_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 6 11h3l-4 6h14l-4-6h3zM12 17v4"/></svg>`;

function resultColor(result: string | undefined, kind: string) {
  if (result === "needs_review") return "#f87171";
  if (result === "verified_intact" || result === "verified_intact_radar") return "#34d399";
  if (result === "cloud_gap") return "#94a3b8";
  return kind === "preset" ? "#60a5fa" : "#fbbf24";
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function markerHtml(x: Parcel, result: string | undefined) {
  const l = parcelLabel(x.name);
  const meta = [l.country, `${Math.round(x.area_ha).toLocaleString("en-US")} ha`].filter(Boolean).join(" · ");
  const res = result ? RESULT_LABEL[result] ?? humanize(result) : x.kind === "preset" ? "Not checked yet" : "Your parcel";
  return `<span class="mk__pin">${TREE_SVG}</span><span class="mk__card"><span class="mk__title">${esc(l.title)}</span>` +
    `<span class="mk__meta">${esc(meta)}</span><span class="mk__res"><i></i>${esc(res)}</span></span><span class="mk__tail"></span><span class="mk__dot"></span>`;
}

const BASEMAPS: { id: Basemap; label: string }[] = [
  { id: "satellite", label: "Satellite" },
  { id: "hybrid", label: "Hybrid" },
  { id: "dark", label: "Dark" },
];

export default function MapView(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const coordRef = useRef<HTMLSpanElement>(null);
  const zoomRef = useRef<HTMLSpanElement>(null);
  const map = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const markers = useRef(new Map<string, { marker: maplibregl.Marker; el: HTMLButtonElement; key: string }>());
  const vertexMarkers = useRef<maplibregl.Marker[]>([]);
  const cursorPt = useRef<LngLat | null>(null);
  const snapClose = useRef(false);
  const cb = useRef(p);
  cb.current = p;

  const [basemap, setBasemap] = useState<Basemap>("satellite");
  const [bmOpen, setBmOpen] = useState(false);

  function updatePreview(pt: LngLat | null) {
    const m = map.current;
    if (!m || !ready.current) return;
    const src = m.getSource("draft-preview") as GeoJSONSource | undefined;
    if (!src) return;
    const { drawing, drawClosed, draftPoints } = cb.current;
    if (!drawing || drawClosed || !pt || draftPoints.length === 0) {
      src.setData(EMPTY);
      snapClose.current = false;
      vertexMarkers.current[0]?.getElement().classList.remove("is-snap");
      return;
    }
    let target = pt;
    let snapped = false;
    if (draftPoints.length >= 3) {
      const a = m.project(draftPoints[0]);
      const b = m.project(pt);
      if (Math.hypot(a.x - b.x, a.y - b.y) <= SNAP_PX) {
        target = draftPoints[0];
        snapped = true;
      }
    }
    snapClose.current = snapped;
    vertexMarkers.current[0]?.getElement().classList.toggle("is-snap", snapped);
    const feats: GeoJSON.Feature[] = [
      { type: "Feature", geometry: { type: "LineString", coordinates: [draftPoints[draftPoints.length - 1], target] }, properties: {} },
    ];
    if (draftPoints.length >= 2) {
      const ring = [...draftPoints, ...(snapped ? [] : [target]), draftPoints[0]];
      feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: {} });
      if (!snapped) {
        feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: [target, draftPoints[0]] }, properties: { closing: true } });
      }
    }
    src.setData({ type: "FeatureCollection", features: feats });
  }

  useEffect(() => {
    const m = new maplibregl.Map({
      container: el.current!,
      style: STYLE,
      center: [108, 2],
      zoom: 3.6,
      attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current!);
    m.once("remove", () => ro.disconnect());

    const syncHud = () => {
      el.current?.classList.toggle("map--near", m.getZoom() >= NEAR_ZOOM);
      if (zoomRef.current) zoomRef.current.textContent = `Z ${m.getZoom().toFixed(1)}`;
      if (coordRef.current && !cursorPt.current) {
        const c = m.getCenter();
        coordRef.current.textContent = fmtCoord(c.lng, c.lat);
      }
    };
    m.on("zoom", syncHud);
    m.on("move", syncHud);
    syncHud();

    m.on("mousemove", (e) => {
      const pt: LngLat = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)];
      cursorPt.current = pt;
      if (coordRef.current) coordRef.current.textContent = fmtCoord(pt[0], pt[1]);
      if (cb.current.drawing && !cb.current.drawClosed) updatePreview(pt);
    });
    m.on("mouseout", () => {
      cursorPt.current = null;
      updatePreview(null);
    });

    m.on("load", () => {
      m.addSource("parcels", { type: "geojson", data: EMPTY });
      m.addSource("ndvi", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("prior", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("loss", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("draft", { type: "geojson", data: EMPTY });
      m.addSource("draft-preview", { type: "geojson", data: EMPTY });

      m.addLayer({ id: "ndvi", type: "raster", source: "ndvi", paint: { "raster-opacity": 0.65, "raster-resampling": "nearest" } });
      m.addLayer({ id: "prior", type: "raster", source: "prior", paint: { "raster-opacity": 0.85, "raster-resampling": "nearest" } });
      m.addLayer({ id: "loss", type: "raster", source: "loss", paint: { "raster-opacity": 0.95, "raster-resampling": "nearest" } });

      // Crisp double-stroke parcel boundaries for legibility against bright canopy and dark water
      m.addLayer({
        id: "parcel-fill", type: "fill", source: "parcels",
        paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.06, 0.18] },
      });
      m.addLayer({
        id: "parcel-casing", type: "line", source: "parcels",
        paint: { "line-color": "#05070a", "line-opacity": 0.72, "line-width": ["case", ["get", "selected"], 5.5, 3.4] },
      });
      m.addLayer({
        id: "parcel-line", type: "line", source: "parcels",
        paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "selected"], 2.6, 1.7] },
      });
      m.addLayer({ id: "labels", type: "raster", source: "labels", layout: { visibility: "none" }, paint: { "raster-opacity": 0.9 } });

      // Live drawing layers
      m.addLayer({ id: "draft-preview-fill", type: "fill", source: "draft-preview", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#3ee6a3", "fill-opacity": 0.14 } });
      m.addLayer({ id: "draft-preview-line", type: "line", source: "draft-preview", filter: ["==", "$type", "LineString"], paint: { "line-color": "#22d3ee", "line-width": 2, "line-dasharray": [3, 2], "line-opacity": 0.9 } });
      m.addLayer({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#3ee6a3", "fill-opacity": 0.2 } });
      m.addLayer({ id: "draft-casing", type: "line", source: "draft", filter: ["!=", "$type", "Point"], paint: { "line-color": "#05070a", "line-width": 4.5, "line-opacity": 0.7 } });
      m.addLayer({ id: "draft-line", type: "line", source: "draft", filter: ["!=", "$type", "Point"], paint: { "line-color": "#3ee6a3", "line-width": 2.4 } });

      m.on("click", "parcel-fill", (e) => {
        if (cb.current.drawing) return;
        const id = e.features?.[0]?.properties?.id;
        if (id) cb.current.onSelect(id as string);
      });
      m.on("click", (e) => {
        if (!cb.current.drawing || cb.current.drawClosed) return;
        if (snapClose.current && cb.current.draftPoints.length >= 3) {
          cb.current.onCloseDraft();
          return;
        }
        cb.current.onDraftPoint([+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)]);
      });
      m.on("dblclick", (e) => {
        if (!cb.current.drawing || cb.current.drawClosed) return;
        e.preventDefault();
        if (cb.current.draftPoints.length >= 3) cb.current.onCloseDraft();
      });
      m.on("mouseenter", "parcel-fill", () => { if (!cb.current.drawing) m.getCanvas().style.cursor = "pointer"; });
      m.on("mouseleave", "parcel-fill", () => { if (!cb.current.drawing) m.getCanvas().style.cursor = ""; });

      ready.current = true;
      sync();
      applyBasemap(basemap);
    });

    map.current = m;
    cb.current.getMapCenterRef.current = () => {
      const c = m.getCenter();
      return [+c.lng.toFixed(6), +c.lat.toFixed(6)];
    };
    const ms = markers.current;
    return () => {
      cb.current.getMapCenterRef.current = null;
      vertexMarkers.current.forEach((v) => v.remove());
      vertexMarkers.current = [];
      ms.forEach((v) => v.marker.remove());
      ms.clear();
      m.remove();
      map.current = null;
      ready.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyBasemap(bm: Basemap) {
    const m = map.current;
    if (!m || !ready.current) return;
    m.setLayoutProperty("imagery", "visibility", bm === "dark" ? "none" : "visible");
    m.setLayoutProperty("darkbase", "visibility", bm === "dark" ? "visible" : "none");
    m.setLayoutProperty("labels", "visibility", bm === "hybrid" ? "visible" : "none");
  }

  useEffect(() => { applyBasemap(basemap); }, [basemap]);

  function sync() {
    const m = map.current;
    if (!m || !ready.current) return;
    const { parcels, selectedId, resultByParcel, overlay, overlayOpacity, showNdvi, showLoss, showPrior, drawing, drawClosed, draftPoints } = cb.current;
    const color = (id: string, kind: string) => resultColor(resultByParcel[id], kind);

    // Disable double-click zoom during drawing so dblclick closes the polygon cleanly
    if (drawing) m.doubleClickZoom.disable();
    else m.doubleClickZoom.enable();

    (m.getSource("parcels") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: parcels.map((x) => ({
        type: "Feature", geometry: x.geometry as GeoJSON.Geometry,
        properties: { id: x.id, color: color(x.id, x.kind), selected: x.id === selectedId },
      })),
    });

    const seen = new Set<string>();
    for (const x of parcels) {
      seen.add(x.id);
      const r = resultByParcel[x.id];
      const b = bboxOf(x.geometry);
      const key = `${x.name}|${x.area_ha}|${r ?? ""}|${b.join(",")}`;
      let mk = markers.current.get(x.id);
      if (!mk) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mk";
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (!cb.current.drawing) cb.current.onSelect(x.id);
        });
        const marker = new maplibregl.Marker({ element: btn, anchor: "bottom" }).setLngLat(anchorPoint(x.geometry)).addTo(m);
        mk = { marker, el: btn, key: "" };
        markers.current.set(x.id, mk);
      }
      if (mk.key !== key) {
        mk.el.innerHTML = markerHtml(x, r);
        mk.el.style.setProperty("--mk", resultColor(r, x.kind));
        mk.el.setAttribute("aria-label", `${parcelLabel(x.name).title}: ${r ? RESULT_LABEL[r] ?? humanize(r) : "not checked yet"}`);
        mk.marker.setLngLat(anchorPoint(x.geometry));
        mk.key = key;
      }
      const sel = x.id === selectedId;
      mk.el.classList.toggle("is-selected", sel);
      mk.el.classList.toggle("is-drawing", drawing);
      mk.el.style.zIndex = sel ? "3" : "";
      mk.el.tabIndex = drawing ? -1 : 0;
    }
    for (const [id, v] of markers.current) if (!seen.has(id)) { v.marker.remove(); markers.current.delete(id); }

    const setImg = (id: "ndvi" | "loss" | "prior", url: string | null | undefined, on: boolean, opacity: number) => {
      const src = m.getSource(id) as ImageSource;
      if (url && on && overlay) src.updateImage({ url, coordinates: corners(overlay.bounds) });
      m.setLayoutProperty(id, "visibility", url && on && overlay ? "visible" : "none");
      m.setPaintProperty(id, "raster-opacity", opacity);
    };
    setImg("ndvi", overlay?.ndvi_png, showNdvi, overlayOpacity * 0.8);
    setImg("prior", overlay?.prior_png, showPrior, overlayOpacity * 0.9);
    setImg("loss", overlay?.loss_png, showLoss, overlayOpacity);

    // Draft polygon & line
    const feats: GeoJSON.Feature[] = [];
    if (draftPoints.length >= 3 && drawClosed) {
      feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...draftPoints, draftPoints[0]]] }, properties: {} });
    } else if (draftPoints.length >= 2) {
      feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: draftPoints }, properties: {} });
      if (draftPoints.length >= 3) {
        feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...draftPoints, draftPoints[0]]] }, properties: {} });
      }
    }
    (m.getSource("draft") as GeoJSONSource).setData({ type: "FeatureCollection", features: feats });

    // Draggable vertex handles
    vertexMarkers.current.forEach((v) => v.remove());
    vertexMarkers.current = [];
    if (drawing) {
      draftPoints.forEach((pt, idx) => {
        const dot = document.createElement("div");
        const isFirst = idx === 0;
        const closable = isFirst && !drawClosed && draftPoints.length >= 3;
        const isSel = cb.current.selectedVertex === idx;
        dot.className = `vtx ${isFirst ? "vtx--first" : ""} ${closable ? "vtx--closable" : ""} ${isSel ? "vtx--selected" : ""}`;
        dot.title = closable
          ? "Click to close polygon · Drag to adjust · Right-click to remove"
          : `Vertex ${idx + 1} · Drag to adjust · Right-click to remove`;
        dot.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (closable) cb.current.onCloseDraft();
          else cb.current.onSelectVertex(cb.current.selectedVertex === idx ? null : idx);
        });
        dot.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          cb.current.onRemoveDraftPoint(idx);
        });
        const vm = new maplibregl.Marker({ element: dot, draggable: true }).setLngLat(pt).addTo(m);
        vm.on("drag", () => {
          const ll = vm.getLngLat();
          cb.current.onUpdateDraftPoint(idx, [+ll.lng.toFixed(6), +ll.lat.toFixed(6)]);
        });
        vertexMarkers.current.push(vm);
      });
    }

    updatePreview(cursorPt.current);
    m.getCanvas().style.cursor = drawing && !drawClosed ? "crosshair" : "";
  }

  useEffect(sync, [
    p.parcels, p.selectedId, p.resultByParcel, p.overlay, p.overlayOpacity,
    p.showNdvi, p.showLoss, p.showPrior, p.drawing, p.drawClosed, p.draftPoints, p.selectedVertex,
  ]);

  function fitSelected() {
    const m = map.current;
    const sel = p.parcels.find((x) => x.id === p.selectedId);
    if (!m || !sel) return;
    const b = bboxOf(sel.geometry);
    m.fitBounds([[b[0], b[1]], [b[2], b[3]]] as LngLatBoundsLike, { padding: { top: 80, bottom: 190, left: 70, right: 80 }, duration: 900, maxZoom: 14.5 });
  }

  function fitAll() {
    const m = map.current;
    if (!m || !p.parcels.length) return;
    const b: [number, number, number, number] = [180, 90, -180, -90];
    for (const x of p.parcels) {
      const xb = bboxOf(x.geometry);
      b[0] = Math.min(b[0], xb[0]); b[1] = Math.min(b[1], xb[1]);
      b[2] = Math.max(b[2], xb[2]); b[3] = Math.max(b[3], xb[3]);
    }
    m.fitBounds([[b[0], b[1]], [b[2], b[3]]] as LngLatBoundsLike, { padding: { top: 80, bottom: 100, left: 80, right: 80 }, duration: 1000, maxZoom: 11 });
  }

  // Fly to the selected parcel whenever selection changes, and close any open basemap menu.
  useEffect(() => { setBmOpen(false); fitSelected(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [p.selectedId]);
  useEffect(() => { if (p.drawing) setBmOpen(false); }, [p.drawing]);

  return (
    <>
      <div ref={el} className="map" />
      {p.drawing && !p.drawClosed && <div className="map-reticle" aria-hidden="true" />}

      {/* Professional GIS vertical toolbar */}
      <div className="maptools" role="toolbar" aria-label="Map tools">
        <div className="maptools__grp">
          <button type="button" className="maptools__btn" title="Zoom in" aria-label="Zoom in" onClick={() => map.current?.zoomIn({ duration: 250 })}>
            <Icon name="plus" size={15} />
          </button>
          <button type="button" className="maptools__btn" title="Zoom out" aria-label="Zoom out" onClick={() => map.current?.zoomOut({ duration: 250 })}>
            <Icon name="minus" size={15} />
          </button>
        </div>

        <div className="maptools__grp">
          <button type="button" className="maptools__btn" title="Center on selected parcel" aria-label="Center on selected parcel"
            disabled={!p.selectedId} onClick={fitSelected}>
            <Icon name="crosshair" size={15} />
          </button>
          <button type="button" className="maptools__btn" title="Fit all monitored sites" aria-label="Fit all monitored sites"
            disabled={!p.parcels.length} onClick={fitAll}>
            <Icon name="globe" size={15} />
          </button>
        </div>

        <div className="maptools__grp maptools__bmwrap">
          <button type="button" className={`maptools__btn ${bmOpen ? "is-active" : ""}`} title="Switch basemap" aria-label="Switch basemap"
            aria-expanded={bmOpen} onClick={() => setBmOpen((o) => !o)}>
            <Icon name="map" size={15} />
          </button>
          {bmOpen && (
            <div className="maptools__pop" role="menu">
              <div className="maptools__pophead">Basemap</div>
              {BASEMAPS.map((b) => (
                <button key={b.id} type="button" role="menuitemradio" aria-checked={basemap === b.id}
                  className={`maptools__bm ${basemap === b.id ? "is-on" : ""}`}
                  onClick={() => { setBasemap(b.id); setBmOpen(false); }}>
                  <span>{b.label}</span>
                  {basemap === b.id && <Icon name="check" size={13} />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="maptools__grp">
          <button type="button" className={`maptools__btn ${p.drawing ? "is-accent" : ""}`}
            title={p.drawing ? "Drawing active" : "Draw new monitored site"} aria-label="Draw new monitored site"
            onClick={() => { if (!p.drawing) p.onStartDraw(); }}>
            <Icon name="pen" size={15} />
          </button>
        </div>
      </div>

      {/* Crisp live coordinate & zoom HUD */}
      <div className="maphud" aria-hidden="true">
        <span ref={coordRef} className="maphud__coord">–</span>
        <span className="maphud__sep" />
        <span ref={zoomRef} className="maphud__zoom">Z –</span>
        <span className="maphud__sep" />
        <span className="maphud__bm">{BASEMAPS.find((b) => b.id === basemap)?.label}</span>
      </div>
    </>
  );
}
