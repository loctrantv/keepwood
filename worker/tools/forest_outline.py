"""Trim a protected-area boundary to the forest actually inside it.

Builds a dry-season Sentinel-2 NDVI composite, keeps pixels at or above the forest
threshold, closes small gaps, drops fragments, and intersects the result with the
original boundary. Parcels drawn this way leave out open water, tidal flats and
aquaculture ponds, whose radar backscatter swings with the water level.

Usage (from worker/):
  .venv/bin/python -m tools.forest_outline IN.geojson OUT.geojson START END [START END ...]
"""
import json
import sys
from datetime import date

import numpy as np
from rasterio.features import shapes
from shapely.geometry import Polygon, mapping, shape
from shapely.ops import unary_union

from app.analyze import FOREST_NDVI, area_km2, dilate, make_grid, s2_composite
from app.stac_search import load_aoi, open_catalog

NDVI_MIN = FOREST_NDVI - 0.05  # a little looser than the loss test, so forest edges stay inside
CLOSE_PX = 3                   # fill channels narrower than about 60 m
MIN_PART_HA = 20.0             # drop forest fragments smaller than this
SIMPLIFY_DEG = 0.0002          # about 20 m


def outline(aoi: dict, windows: list[tuple[date, date]]) -> tuple[dict, dict]:
    geom = shape(load_aoi(aoi))
    grid = make_grid(geom)
    cat = open_catalog()
    layers, used = [], []
    for start, end in windows:
        comp, items, _ = s2_composite(cat, geom, grid, start, end)
        layers.append(comp)
        used += [it["id"] for it in items]
    with np.errstate(all="ignore"):
        ndvi = np.nanmax(np.stack(layers), axis=0)  # forest in any dry window counts
    forest = (ndvi >= NDVI_MIN) & grid.inside
    forest = ~dilate(~dilate(forest, CLOSE_PX), CLOSE_PX) & grid.inside  # morphological closing
    polys = []
    for g, v in shapes(forest.astype("uint8"), mask=forest, transform=grid.transform):
        s = shape(g)  # fill small holes (gaps, clearings stay monitored); keep big ones (ponds, open water)
        p = Polygon(s.exterior, [h for h in s.interiors if area_km2(Polygon(h)) * 100 >= MIN_PART_HA])
        if area_km2(p) * 100 >= MIN_PART_HA:
            polys.append(p)
    out = unary_union(polys).buffer(0).simplify(SIMPLIFY_DEG, preserve_topology=True).intersection(geom)
    out = out.buffer(0)
    info = {"forest_ha": round(float(forest.sum() * grid.pixel_ha), 1), "boundary_km2": round(area_km2(geom), 2),
            "outline_km2": round(area_km2(out), 2), "parts": len(getattr(out, "geoms", [out])), "items": used}
    return mapping(out), info


def rounded(g: dict) -> dict:
    def r(c):
        return [round(c[0], 5), round(c[1], 5)] if isinstance(c[0], float) else [r(x) for x in c]
    return {"type": g["type"], "coordinates": r(json.loads(json.dumps(g["coordinates"])))}


if __name__ == "__main__":
    src, dst, *dates = sys.argv[1:]
    windows = [(date.fromisoformat(a), date.fromisoformat(b)) for a, b in zip(dates[::2], dates[1::2])]
    feat = json.load(open(src, encoding="utf8"))
    geo, info = outline(feat, windows)
    props = dict(feat.get("properties") or {}, outline=info | {"ndvi_min": NDVI_MIN, "windows": [[str(a), str(b)] for a, b in windows]})
    props["outline"].pop("items")
    json.dump({"type": "Feature", "properties": props, "geometry": rounded(geo)}, open(dst, "w", encoding="utf8"), ensure_ascii=False)
    print(json.dumps(info | {"items": len(info["items"])}))
