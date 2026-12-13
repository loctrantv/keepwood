import { useEffect, useMemo } from "react";
import { Geometry } from "./api";
import { LngLat, ringAreaHa, ringPerimeterKm } from "./geo";
import { Alert, Button, FileButton, Icon, TextInput } from "./ui";

const MIN_HA = 1;
const MAX_HA = 12000;

interface Props {
  points: LngLat[];
  closed: boolean;
  selectedVertex?: number | null;
  name: string;
  error: string;
  saving: boolean;
  onNameChange: (v: string) => void;
  onAddCenter?: () => void;
  onRemoveSelectedVertex?: () => void;
  onUndo: () => void;
  onClear: () => void;
  onToggleClosed: () => void;
  onSave: () => void;
  onImportGeoJSON: (name: string, geom: Geometry) => void;
  onCancel: () => void;
}

function parseGeoJSONFile(raw: string): Geometry {
  const obj = JSON.parse(raw) as Record<string, unknown>;
  let g: Record<string, unknown> = obj;
  if (g.type === "FeatureCollection" && Array.isArray(g.features) && g.features.length > 0) {
    g = (g.features[0] as Record<string, unknown>).geometry as Record<string, unknown>;
  } else if (g.type === "Feature") {
    g = g.geometry as Record<string, unknown>;
  }
  if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon") || !Array.isArray(g.coordinates)) {
    throw new Error("File must contain a Polygon or MultiPolygon GeoJSON.");
  }
  return { type: g.type as "Polygon" | "MultiPolygon", coordinates: g.coordinates };
}

export default function MapDrawHUD({
  points, closed, selectedVertex, name, error, saving, onNameChange, onAddCenter, onRemoveSelectedVertex, onUndo, onClear, onToggleClosed, onSave, onImportGeoJSON, onCancel,
}: Props) {
  const areaHa = useMemo(() => ringAreaHa(points), [points]);
  const perimKm = useMemo(() => ringPerimeterKm(points), [points]);
  const ready = points.length >= 3;
  const tooSmall = ready && areaHa < MIN_HA;
  const tooLarge = ready && areaHa > MAX_HA;
  const areaValid = ready && !tooSmall && !tooLarge;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === "INPUT" || tag === "TEXTAREA";
      if (e.key === "Escape") { e.preventDefault(); onCancel(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); onUndo(); return; }
      if (!inInput && e.key === "Backspace" && points.length > 0) { e.preventDefault(); onUndo(); return; }
      if (!inInput && e.key === "Enter" && points.length >= 3 && !closed) { e.preventDefault(); onToggleClosed(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [points.length, closed, onCancel, onUndo, onToggleClosed]);

  const hint = !points.length
    ? "Click on the map to place the first corner, or upload a .geojson boundary"
    : !ready
      ? `Click to add corners (${3 - points.length} more needed)`
      : !closed
        ? "Click the first vertex or double-click to close · Drag any vertex to refine · Right-click to remove"
        : "Boundary closed · Drag any vertex to fine-tune, then name and save";

  const areaTone = !ready ? "neutral" : areaValid ? "ok" : "bad";
  const areaText = !ready ? "–" : areaHa >= 100 ? `${Math.round(areaHa).toLocaleString("en-US")} ha` : `${areaHa.toFixed(1)} ha`;

  return (
    <div className="drawhud" role="region" aria-label="Draw monitored site">
      <div className="drawhud__top">
        <div className="drawhud__title">
          <span className="drawhud__dot" />
          <div>
            <div className="drawhud__head">Draw monitored site</div>
            <div className="drawhud__hint">{hint}</div>
          </div>
        </div>

        <div className="drawhud__stats">
          <span className="drawhud__stat"><b>{points.length}</b> pts</span>
          <span className={`drawhud__stat is-${areaTone}`} title={ready ? `${(areaHa / 100).toFixed(2)} km² (allowed: 1–12,000 ha)` : "Allowed: 1–12,000 ha"}>
            <b>{areaText}</b>
          </span>
          {points.length >= 2 && (
            <span className="drawhud__stat" title="Estimated perimeter">
              <b>{perimKm.toFixed(1)}</b> km
            </span>
          )}
        </div>

        <div className="drawhud__btns">
          {!closed && onAddCenter && (
            <Button size="sm" variant="primary" icon="plus" className="drawhud__addcenter" onClick={onAddCenter}>
              Add corner
            </Button>
          )}
          {selectedVertex != null && onRemoveSelectedVertex && (
            <Button size="sm" variant="danger" icon="trash" onClick={onRemoveSelectedVertex}>
              Remove #{selectedVertex + 1}
            </Button>
          )}
          {!points.length && (
            <FileButton size="sm" variant="outline" accept=".geojson,.json,application/geo+json,application/json"
              onFile={async (f) => {
                try {
                  const geom = parseGeoJSONFile(await f.text());
                  const fallbackName = f.name.replace(/\.(geo)?json$/i, "").replace(/[-_]+/g, " ").trim();
                  onImportGeoJSON(name.trim() || fallbackName || "Imported site", geom);
                } catch (ex) {
                  alert((ex as Error).message);
                }
              }}>
              Upload .geojson
            </FileButton>
          )}
          <Button size="sm" variant="ghost" icon="undo" disabled={!points.length} title="Undo last vertex (Ctrl+Z)" onClick={onUndo}>Undo</Button>
          {points.length > 0 && (
            <Button size="sm" variant="ghost" icon="trash" title="Clear all vertices" onClick={onClear}>Clear</Button>
          )}
          {ready && (
            <Button size="sm" variant={closed ? "outline" : "secondary"} icon={closed ? "pen" : "check"} onClick={onToggleClosed}>
              {closed ? "Edit corners" : "Close shape"}
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="x" title="Cancel drawing (Esc)" onClick={onCancel}>Cancel</Button>
        </div>
      </div>

      {ready && (
        <div className="drawhud__save">
          <div className="drawhud__name">
            <TextInput value={name} onChange={onNameChange} placeholder="Name this forest site (e.g. Village forest block A)"
              maxLength={80} autoFocus={closed} onEnter={() => areaValid && onSave()} />
          </div>
          <Button variant="primary" size="sm" icon="check" loading={saving} disabled={!areaValid || !name.trim()} onClick={onSave}>
            Save site
          </Button>
        </div>
      )}

      {(tooSmall || tooLarge || error) && (
        <div className="drawhud__err">
          <Alert tone="danger">
            {error || (tooLarge
              ? `Selected area (${Math.round(areaHa).toLocaleString("en-US")} ha) exceeds the 12,000 ha limit. Drag vertices inward to shrink it.`
              : `Selected area (${areaHa.toFixed(2)} ha) is below the 1 ha minimum.`)}
          </Alert>
        </div>
      )}
      <div className="drawhud__keys">
        <span><Icon name="info" size={12} /> Shortcuts: <b>Ctrl+Z</b> undo · <b>Double-click</b> close · <b>Right-click</b> remove vertex · <b>Esc</b> cancel</span>
      </div>
    </div>
  );
}
