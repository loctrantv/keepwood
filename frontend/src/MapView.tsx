import { useEffect, useRef } from "react";
import maplibregl, { GeoJSONSource, ImageSource, LngLatBoundsLike, Map as MLMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Geometry, Overlay, Parcel } from "./api";

interface Props {
  parcels: Parcel[];
  selectedId: string | null;
  resultByParcel: Record<string, string>;
  overlay: Overlay | null;
  showNdvi: boolean;
  showLoss: boolean;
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

const corners = (b: [number, number, number, number]): [[number, number], [number, number], [number, number], [number, number]] => [
  [b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]],
];

export default function MapView(p: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const ready = useRef(false);
  const cb = useRef(p);
  cb.current = p;

  useEffect(() => {
    const m = new maplibregl.Map({ container: el.current!, style: STYLE, center: [-54.4, -4.6], zoom: 5.4, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
    m.on("load", () => {
      m.addSource("parcels", { type: "geojson", data: EMPTY });
      m.addSource("ndvi", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("loss", { type: "image", url: BLANK_PNG, coordinates: corners([0, 0, 0.001, 0.001]) });
      m.addSource("draft", { type: "geojson", data: EMPTY });
      m.addLayer({ id: "ndvi", type: "raster", source: "ndvi", paint: { "raster-opacity": 0.6, "raster-resampling": "nearest" } });
      m.addLayer({ id: "loss", type: "raster", source: "loss", paint: { "raster-opacity": 0.95, "raster-resampling": "nearest" } });
      m.addLayer({
        id: "parcel-fill", type: "fill", source: "parcels",
        paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", ["get", "selected"], 0.04, 0.18] },
      });
      m.addLayer({
        id: "parcel-line", type: "line", source: "parcels",
        paint: { "line-color": ["get", "color"], "line-width": ["case", ["get", "selected"], 3, 1.6] },
      });
      m.addLayer({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", "$type", "Polygon"], paint: { "fill-color": "#ffd166", "fill-opacity": 0.2 } });
      m.addLayer({ id: "draft-line", type: "line", source: "draft", paint: { "line-color": "#ffd166", "line-width": 2, "line-dasharray": [2, 1] } });
      m.addLayer({ id: "draft-pts", type: "circle", source: "draft", filter: ["==", "$type", "Point"], paint: { "circle-radius": 4, "circle-color": "#ffd166" } });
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
    return () => { m.remove(); map.current = null; ready.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sync() {
    const m = map.current;
    if (!m || !ready.current) return;
    const { parcels, selectedId, resultByParcel, overlay, showNdvi, showLoss, drawing, draftPoints } = cb.current;
    const color = (id: string, kind: string) => {
      const r = resultByParcel[id];
      if (r === "needs_review") return "#ff5d5d";
      if (r === "verified_intact" || r === "verified_intact_radar") return "#5fd08a";
      if (r === "cloud_gap") return "#9aa5b1";
      return kind === "preset" ? "#7cc4ff" : "#ffd166";
    };
    (m.getSource("parcels") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: parcels.map((x) => ({
        type: "Feature", geometry: x.geometry as GeoJSON.Geometry,
        properties: { id: x.id, color: color(x.id, x.kind), selected: x.id === selectedId },
      })),
    });
    const setImg = (id: "ndvi" | "loss", url: string | null | undefined, on: boolean) => {
      const src = m.getSource(id) as ImageSource;
      if (url && on && overlay) src.updateImage({ url, coordinates: corners(overlay.bounds) });
      m.setLayoutProperty(id, "visibility", url && on && overlay ? "visible" : "none");
    };
    setImg("ndvi", overlay?.ndvi_png, showNdvi);
    setImg("loss", overlay?.loss_png, showLoss);
    const pts = draftPoints;
    const feats: GeoJSON.Feature[] = pts.map((c) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: {} }));
    if (pts.length >= 3) feats.push({ type: "Feature", geometry: { type: "Polygon", coordinates: [[...pts, pts[0]]] }, properties: {} });
    else if (pts.length === 2) feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: pts }, properties: {} });
    (m.getSource("draft") as GeoJSONSource).setData({ type: "FeatureCollection", features: feats });
    m.getCanvas().style.cursor = drawing ? "crosshair" : "";
  }

  useEffect(sync, [p.parcels, p.selectedId, p.resultByParcel, p.overlay, p.showNdvi, p.showLoss, p.drawing, p.draftPoints]);

  // Fly to the selected parcel.
  useEffect(() => {
    const m = map.current;
    const sel = p.parcels.find((x) => x.id === p.selectedId);
    if (!m || !sel) return;
    const b = bboxOf(sel.geometry);
    m.fitBounds([[b[0], b[1]], [b[2], b[3]]] as LngLatBoundsLike, { padding: 80, duration: 1200, maxZoom: 14.5 });
  }, [p.selectedId, p.parcels]);

  return <div ref={el} className="map" />;
}
