import { useEffect, useRef } from "react";
import maplibregl, { GeoJSONSource, ImageSource, LngLatBoundsLike, Map as MLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { RESULT_LABEL, humanize, parcelLabel } from "./api";
import type { Geometry, Overlay, Parcel } from "./api";

interface Props {
  parcels: Parcel[];
  selectedId: string | null;
  resultByParcel: Record<string, string>;
  overlay: Overlay | null;
  showNdvi: boolean;
  showLoss: boolean;
  showPrior: boolean;
  drawing: boolean;
  draftPoints: [number, number][];
  onSelect: (id: string) => void;
  onDraftPoint: (p: [number, number]) => void;
}

const STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    imagery: {
      type: "raster",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      tileSize: 256,
      maxzoom: 18,
      attribution: "Imagery © Esri, Maxar, Earthstar Geographics",
    },
  },
  layers: [{ id: "imagery", type: "raster", source: "imagery" }],
};

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const BLANK_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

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

/** Outer rings of a Polygon or MultiPolygon. */
function outerRings(g: Geometry): Ring[] {
  const c = g.coordinates as unknown;
  if (g.type === "Polygon") return [(c as Ring[])[0]];
  if (g.type === "MultiPolygon") return (c as Ring[][]).map((poly) => poly[0]);
  return [];
}

/** A point inside the polygon, near its middle: the midpoint of the widest inside span on a few horizontal scan lines. */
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
        // prefer spans near the middle line: penalize off-center scan lines a little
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

const NEAR_ZOOM = 8; // from this zoom every marker shows its full label

const TREE_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 6 11h3l-4 6h14l-4-6h3zM12 17v4"/></svg>`;

function resultColor(result: string | undefined, kind: string) {
  if (result === "needs_review") return "#f87171";
  if (result === "verified_intact" || result === "verified_intact_radar") return "#34d399";
  if (result === "cloud_gap") return "#94a3b8";
  return kind === "preset" ? "#60a5fa" : "#fbbf24";
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Marker element: a pin that opens into a label card (name, country · area, last result). */
function markerHtml(x: Parcel, result: string | undefined) {
  const l = parcelLabel(x.name);
  const meta = [l.country, `${Math.round(x.area_ha).toLocaleString("en-US")} ha`].filter(Boolean).join(" · ");
  const res = result ? RESULT_LABEL[result] ?? humanize(result) : x.kind === "preset" ? "Not checked yet" : "Your parcel";
  return `<span class="mk__pin">${TREE_SVG}</span><span class="mk__card"><span class="mk__title">${esc(l.title)}</span>` +
    `<span class="mk__meta">${esc(meta)}</span><span class="mk__res"><i></i>${esc(res)}</span></span><span class="mk__tail"></span><span class="mk__dot"></span>`;
}

export default function MapView(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const markers = useRef(new Map<string, { marker: maplibregl.Marker; el: HTMLButtonElement; key: string }>());
  const cb = useRef(p);
  cb.current = p;

  useEffect(() => {
    const m = new maplibregl.Map({ container: el.current!, style: STYLE, center: [108, 2], zoom: 3.6, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
    // the map is hidden while the Impact page is open: resize when its box changes
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current!);
    m.once("remove", () => ro.disconnect());
    const zoomClass = () => el.current?.classList.toggle("map--near", m.getZoom() >= NEAR_ZOOM);
    m.on("zoom", zoomClass);
    zoomClass();
    m.on("load", () => {
      m.addSource("parcels", { type: "geojson", data: EMPTY });
      m.addSource("ndvi", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("prior", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("loss", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("draft", { type: "geojson", data: EMPTY });
      m.addLayer({ id: "ndvi", type: "raster", source: "ndvi", paint: { "raster-opacity": 0.6, "raster-resampling": "nearest" } });
      m.addLayer({ id: "prior", type: "raster", source: "prior", paint: { "raster-opacity": 0.85, "raster-resampling": "nearest" } });
      m.addLayer({ id: "loss", type: "raster", source: "loss", paint: { "raster-opacity": 0.95, "raster-resampling": "nearest" } });
      m.addLayer({
        id: "parcel-fill", type: "fill", source: "parcels",
        paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.04, 0.18] },
      });
      m.addLayer({
        id: "parcel-line", type: "line", source: "parcels",
        paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "selected"], 3, 1.6] },
      });
      m.addLayer({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#3ee6a3", "fill-opacity": 0.2 } });
      m.addLayer({ id: "draft-line", type: "line", source: "draft", paint: { "line-color": "#3ee6a3", "line-width": 2, "line-dasharray": [2, 1] } });
      m.addLayer({ id: "draft-pts", type: "circle", source: "draft", filter: ["==", "$type", "Point"], paint: { "circle-radius": 4, "circle-color": "#3ee6a3" } });
      m.on("click", "parcel-fill", (e) => {
        if (cb.current.drawing) return;
        const id = e.features?.[0]?.properties?.id;
        if (id) cb.current.onSelect(id as string);
      });
      m.on("click", (e) => {
        if (cb.current.drawing) cb.current.onDraftPoint([+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)]);
      });
      m.on("mouseenter", "parcel-fill", () => { if (!cb.current.drawing) m.getCanvas().style.cursor = "pointer"; });
      m.on("mouseleave", "parcel-fill", () => { if (!cb.current.drawing) m.getCanvas().style.cursor = ""; });
      ready.current = true;
      sync();
    });
    map.current = m;
    const ms = markers.current;
    return () => { ms.forEach((v) => v.marker.remove()); ms.clear(); m.remove(); map.current = null; ready.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sync() {
    const m = map.current;
    if (!m || !ready.current) return;
    const { parcels, selectedId, resultByParcel, overlay, showNdvi, showLoss, showPrior, drawing, draftPoints } = cb.current;
    const color = (id: string, kind: string) => resultColor(resultByParcel[id], kind);
    (m.getSource("parcels") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: parcels.map((x) => ({
        type: "Feature", geometry: x.geometry as GeoJSON.Geometry,
        properties: { id: x.id, color: color(x.id, x.kind), selected: x.id === selectedId },
      })),
    });
    // Markers: add new, update changed, remove gone.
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

    const setImg = (id: "ndvi" | "loss" | "prior", url: string | null | undefined, on: boolean) => {
      const src = m.getSource(id) as ImageSource;
      if (url && on && overlay) src.updateImage({ url, coordinates: corners(overlay.bounds) });
      m.setLayoutProperty(id, "visibility", url && on && overlay ? "visible" : "none");
    };
    setImg("ndvi", overlay?.ndvi_png, showNdvi);
    setImg("prior", overlay?.prior_png, showPrior);
    setImg("loss", overlay?.loss_png, showLoss);
    const pts = draftPoints;
    const feats: GeoJSON.Feature[] = pts.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {} }));
    if (pts.length >= 3) feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...pts, pts[0]]] }, properties: {} });
    else if (pts.length === 2) feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: pts }, properties: {} });
    (m.getSource("draft") as GeoJSONSource).setData({ type: "FeatureCollection", features: feats });
    m.getCanvas().style.cursor = drawing ? "crosshair" : "";
  }

  useEffect(sync, [p.parcels, p.selectedId, p.resultByParcel, p.overlay, p.showNdvi, p.showLoss, p.showPrior, p.drawing, p.draftPoints]);

  // Fly to the selected parcel.
  useEffect(() => {
    const m = map.current;
    const sel = p.parcels.find((x) => x.id === p.selectedId);
    if (!m || !sel) return;
    const b = bboxOf(sel.geometry);
    m.fitBounds([[b[0], b[1]], [b[2], b[3]]] as LngLatBoundsLike, { padding: { top: 70, bottom: 170, left: 60, right: 60 }, duration: 1200, maxZoom: 14.5 });
  }, [p.selectedId, p.parcels]);

  return <div ref={el} className="map" />;
}
