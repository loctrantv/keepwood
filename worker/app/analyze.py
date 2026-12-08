"""Period analysis for one AOI -> Evidence Bundle.

All sources are warped onto one EPSG:4326 grid (~10 m) covering the AOI, so
Sentinel-2, Landsat and Sentinel-1 compare pixel by pixel.

Rules (ALGO_VERSION below; thresholds are in the bundle so anyone can re-check):
  1. Sentinel-2 clean coverage >= MIN_CLEAN in the period:
       loss pixel = forest in baseline (NDVI >= FOREST_NDVI) and NDVI dropped >= NDVI_DROP
       loss_ha >= LOSS_HA_MIN or loss share >= LOSS_SHARE_MIN -> needs_review, else verified_intact
  2. Not enough clean Sentinel-2 but Sentinel-1 in both periods:
       median VH (dB) drop over baseline forest <= -VH_DROP_DB -> needs_review, else verified_intact_radar
  3. Otherwise -> cloud_gap
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import math
from dataclasses import dataclass
from datetime import date, timedelta

import warnings

import numpy as np
import planetary_computer
import rasterio
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT
from shapely.geometry import mapping, shape

from .stac_search import load_aoi, open_catalog

ALGO_VERSION = "keepwood-ndvi-2"
# Calibrated 2026-12-06 on the two control parcels (DETER 26204 Altamira: 297 ha vs 328 ha reported;
# Tapajos interior: 0.0 ha). See docs/CONTROL_PARCELS.md.
FOREST_NDVI = 0.75
NDVI_DROP = 0.20
MIN_CLEAN = 0.60
LOSS_HA_MIN = 1.0
LOSS_SHARE_MIN = 0.02
VH_DROP_DB = 1.5
MAX_S2_ITEMS = 6
MAX_AREA_KM2 = 60.0
PIXEL_M = 10.0

warnings.filterwarnings("ignore", message="All-NaN slice")

# Illustrative carbon estimate (IPCC Tier 1 defaults). NOT a carbon credit and not a measured stock.
# IPCC 2006 Guidelines, Vol. 4 (AFOLU): Table 4.7 above-ground biomass, tropical rain forest, South America
# (300 t d.m./ha); Table 4.4 root-to-shoot ratio, tropical rain forest (0.37); Table 4.3 carbon fraction (0.47).
CARBON = {
    "method": "IPCC 2006 Tier 1 defaults, tropical rain forest (South America)",
    "agb_t_dm_per_ha": 300.0,
    "root_shoot_ratio": 0.37,
    "carbon_fraction": 0.47,
}
CO2_PER_C = 44.0 / 12.0
TCO2E_PER_HA = round(CARBON["agb_t_dm_per_ha"] * (1 + CARBON["root_shoot_ratio"]) * CARBON["carbon_fraction"] * CO2_PER_C, 1)


def carbon_estimate(forest_ha: float | None, loss_ha: float | None) -> dict:
    return {
        **CARBON,
        "tco2e_per_ha": TCO2E_PER_HA,
        "forest_ha": forest_ha,
        "stock_tco2e": round(forest_ha * TCO2E_PER_HA) if forest_ha is not None else None,
        "loss_ha": loss_ha,
        "emitted_tco2e": round(loss_ha * TCO2E_PER_HA) if loss_ha is not None else None,
        "note": "Illustrative estimate from default factors, not measured and not a carbon credit or offset.",
    }


S2_CLEAN_SCL = (4, 5, 6, 7, 11)          # vegetation, bare, water, unclassified, snow
LANDSAT_BAD_BITS = (1, 3, 4, 5)          # dilated cloud, cloud, shadow, snow


@dataclass
class Grid:
    bounds: tuple[float, float, float, float]
    width: int
    height: int
    transform: object
    inside: np.ndarray      # bool mask: pixel centre inside AOI
    pixel_ha: float


def make_grid(geom) -> Grid:
    w, s, e, n = geom.bounds
    lat = (s + n) / 2
    deg_y = PIXEL_M / 111_320.0
    deg_x = PIXEL_M / (111_320.0 * math.cos(math.radians(lat)))
    width = max(1, math.ceil((e - w) / deg_x))
    height = max(1, math.ceil((n - s) / deg_y))
    e2, s2 = w + width * deg_x, n - height * deg_y
    transform = from_bounds(w, s2, e2, n, width, height)
    inside = geometry_mask([mapping(geom)], out_shape=(height, width), transform=transform, invert=True)
    return Grid((w, s2, e2, n), width, height, transform, inside, PIXEL_M * PIXEL_M / 10_000)


def area_km2(geom) -> float:
    w, s, e, n = geom.bounds
    lat = (s + n) / 2
    return geom.area * (111.32 ** 2) * math.cos(math.radians(lat))


def read(href: str, grid: Grid, resampling=Resampling.bilinear, nodata=None) -> np.ndarray:
    with rasterio.open(planetary_computer.sign(href)) as src:
        with WarpedVRT(src, crs="EPSG:4326", transform=grid.transform, width=grid.width,
                       height=grid.height, resampling=resampling,
                       src_nodata=nodata if nodata is not None else src.nodata) as vrt:
            return vrt.read(1, masked=True).filled(np.nan).astype("float32") \
                if np.issubdtype(vrt.dtypes[0], np.floating) else vrt.read(1).astype("float32")


def items(catalog, collection: str, geom, start: date, end: date, query=None, limit=60):
    s = catalog.search(collections=[collection], intersects=mapping(geom),
                       datetime=f"{start.isoformat()}/{end.isoformat()}", query=query or None, max_items=limit)
    return list(s.items())


def ndvi(nir, red):
    with np.errstate(divide="ignore", invalid="ignore"):
        return (nir - red) / (nir + red)


def s2_composite(catalog, geom, grid, start, end):
    cands = items(catalog, "sentinel-2-l2a", geom, start, end, {"eo:cloud_cover": {"lt": 80}})
    cands.sort(key=lambda it: (it.properties.get("eo:cloud_cover", 100), it.id))
    stack, used = [], []
    for it in cands[:MAX_S2_ITEMS]:
        scl = read(it.assets["SCL"].href, grid, Resampling.nearest, nodata=0)
        clean = np.isin(scl, S2_CLEAN_SCL) & grid.inside
        if clean.sum() == 0:
            continue
        off = 1000.0 if str(it.properties.get("s2:processing_baseline", "0")) >= "04.00" else 0.0
        red = read(it.assets["B04"].href, grid, nodata=0) - off
        nir = read(it.assets["B08"].href, grid, nodata=0) - off
        v = np.where(clean, ndvi(nir, red), np.nan)
        stack.append(v)
        used.append({"id": it.id, "datetime": it.properties["datetime"],
                     "cloud_cover": it.properties.get("eo:cloud_cover"),
                     "clean_share": round(float(clean.sum() / grid.inside.sum()), 4)})
    if not stack:
        return np.full((grid.height, grid.width), np.nan, "float32"), used
    with np.errstate(all="ignore"):
        comp = np.nanmedian(np.stack(stack), axis=0)
    return comp, used


def landsat_composite(catalog, geom, grid, start, end):
    cands = items(catalog, "landsat-c2-l2", geom, start, end,
                  {"eo:cloud_cover": {"lt": 60}, "platform": {"in": ["landsat-8", "landsat-9"]}})
    cands.sort(key=lambda it: (it.properties.get("eo:cloud_cover", 100), it.id))
    stack, used = [], []
    for it in cands[:4]:
        qa = read(it.assets["qa_pixel"].href, grid, Resampling.nearest, nodata=1).astype("uint16")
        bad = np.zeros(qa.shape, bool)
        for b in LANDSAT_BAD_BITS:
            bad |= (qa >> b) & 1 == 1
        clean = ~bad & (qa != 1) & grid.inside
        if clean.sum() == 0:
            continue
        red = read(it.assets["red"].href, grid, nodata=0) * 0.0000275 - 0.2
        nir = read(it.assets["nir08"].href, grid, nodata=0) * 0.0000275 - 0.2
        stack.append(np.where(clean, ndvi(nir, red), np.nan))
        used.append({"id": it.id, "datetime": it.properties["datetime"],
                     "cloud_cover": it.properties.get("eo:cloud_cover")})
    if not stack:
        return None, used
    with np.errstate(all="ignore"):
        return np.nanmedian(np.stack(stack), axis=0), used


def s1_vh_db(catalog, geom, grid, start, end, mask):
    cands = items(catalog, "sentinel-1-rtc", geom, start, end)
    cands.sort(key=lambda it: it.id)
    vals, used = [], []
    for it in cands[:6]:
        if "vh" not in it.assets:
            continue
        vh = read(it.assets["vh"].href, grid, Resampling.bilinear)
        sel = mask & np.isfinite(vh) & (vh > 0)
        if sel.sum() < 10:
            continue
        vals.append(float(np.median(10 * np.log10(vh[sel]))))
        used.append({"id": it.id, "datetime": it.properties["datetime"]})
    return (float(np.median(vals)) if vals else None), used


def share(mask, base):
    n = int(base.sum())
    return round(float(mask.sum() / n), 4) if n else 0.0


def png(arr: np.ndarray, kind: str) -> str:
    from PIL import Image
    h, w = arr.shape
    rgba = np.zeros((h, w, 4), "uint8")
    if kind == "ndvi":
        v = np.clip((np.nan_to_num(arr, nan=-1) - 0.2) / 0.7, 0, 1)
        rgba[..., 0] = (200 * (1 - v)).astype("uint8")
        rgba[..., 1] = (60 + 140 * v).astype("uint8")
        rgba[..., 2] = (40 * (1 - v)).astype("uint8")
        rgba[..., 3] = np.where(np.isfinite(arr), 200, 0)
    else:  # loss mask
        rgba[arr, 0] = 230
        rgba[arr, 1] = 40
        rgba[arr, 2] = 40
        rgba[arr, 3] = 230
    buf = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(buf, "PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def canonical(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def analyze(aoi_obj: dict, period_start: date, period_end: date,
            baseline_start: date | None = None, baseline_end: date | None = None,
            history_year: int | None = 2015, parcel_id: str | None = None) -> dict:
    geom = shape(load_aoi(aoi_obj))
    km2 = area_km2(geom)
    if km2 > MAX_AREA_KM2:
        raise ValueError(f"AOI is {km2:.1f} km2, limit is {MAX_AREA_KM2} km2")
    baseline_start = baseline_start or period_start - timedelta(days=365)
    baseline_end = baseline_end or period_end - timedelta(days=365)
    grid = make_grid(geom)
    cat = open_catalog()
    n_inside = int(grid.inside.sum())

    cur, cur_used = s2_composite(cat, geom, grid, period_start, period_end)
    base, base_used = s2_composite(cat, geom, grid, baseline_start, baseline_end)
    cur_ok = np.isfinite(cur) & grid.inside
    base_ok = np.isfinite(base) & grid.inside
    both = cur_ok & base_ok
    forest_base = both & (base >= FOREST_NDVI)
    loss = forest_base & ((base - cur) >= NDVI_DROP)
    clean_share = round(float(cur_ok.sum() / n_inside), 4)

    s2 = {
        "collection": "sentinel-2-l2a",
        "period_items": cur_used, "baseline_items": base_used,
        "clean_share": clean_share,
        "baseline_clean_share": round(float(base_ok.sum() / n_inside), 4),
        "compared_ha": round(float(both.sum() * grid.pixel_ha), 2),
        "baseline_forest_ha": round(float(forest_base.sum() * grid.pixel_ha), 2),
        "current_forest_ha": round(float((both & (cur >= FOREST_NDVI)).sum() * grid.pixel_ha), 2),
        "loss_ha": round(float(loss.sum() * grid.pixel_ha), 2),
        "loss_share": share(loss, forest_base),
        "median_ndvi": round(float(np.nanmedian(cur[cur_ok])), 4) if cur_ok.any() else None,
        "baseline_median_ndvi": round(float(np.nanmedian(base[base_ok])), 4) if base_ok.any() else None,
    }

    sources = {"sentinel2": s2}
    status, reason = None, None
    if clean_share >= MIN_CLEAN and forest_base.sum() > 0:
        if s2["loss_ha"] >= LOSS_HA_MIN or s2["loss_share"] >= LOSS_SHARE_MIN:
            status = "needs_review"
            reason = f"Sentinel-2: {s2['loss_ha']} ha of baseline forest lost NDVI >= {NDVI_DROP}"
        else:
            status = "verified_intact"
            reason = f"Sentinel-2: {clean_share:.0%} clean pixels, loss {s2['loss_ha']} ha"
    else:
        radar_mask = (base >= FOREST_NDVI) & base_ok if base_ok.any() else grid.inside
        vh_cur, s1_cur = s1_vh_db(cat, geom, grid, period_start, period_end, radar_mask)
        vh_base, s1_base = s1_vh_db(cat, geom, grid, baseline_start, baseline_end, radar_mask)
        s1 = {"collection": "sentinel-1-rtc", "period_items": s1_cur, "baseline_items": s1_base,
              "vh_db": round(vh_cur, 3) if vh_cur is not None else None,
              "baseline_vh_db": round(vh_base, 3) if vh_base is not None else None}
        sources["sentinel1"] = s1
        if vh_cur is not None and vh_base is not None:
            s1["vh_change_db"] = round(vh_cur - vh_base, 3)
            if s1["vh_change_db"] <= -VH_DROP_DB:
                status, reason = "needs_review", f"Sentinel-1: VH dropped {s1['vh_change_db']} dB"
            else:
                status, reason = "verified_intact_radar", \
                    f"Sentinel-2 only {clean_share:.0%} clean; Sentinel-1 VH change {s1['vh_change_db']} dB"
        else:
            status, reason = "cloud_gap", f"Sentinel-2 only {clean_share:.0%} clean and no Sentinel-1 pair"

    if history_year:
        hist, hist_used = landsat_composite(cat, geom, grid, date(history_year, 6, 1), date(history_year, 9, 30))
        if hist is not None:
            ok = np.isfinite(hist) & grid.inside
            sources["landsat_history"] = {
                "collection": "landsat-c2-l2", "year": history_year, "items": hist_used,
                "clean_share": round(float(ok.sum() / n_inside), 4),
                "forest_ha": round(float((ok & (hist >= FOREST_NDVI)).sum() * grid.pixel_ha), 2),
            }

    # Carbon kept = baseline forest still forest now (or baseline forest when optical is too cloudy);
    # emitted = Sentinel-2 loss. Unknown when Sentinel-2 could not measure loss this period.
    s2_ok = clean_share >= MIN_CLEAN
    kept_ha = round(max(s2["baseline_forest_ha"] - s2["loss_ha"], 0.0), 2) if s2_ok else s2["baseline_forest_ha"] or None
    carbon = carbon_estimate(kept_ha, s2["loss_ha"] if s2_ok else None)

    bundle = {
        "schema": "keepwood.evidence/1",
        "algo_version": ALGO_VERSION,
        "parcel_id": parcel_id,
        "aoi_sha256": hashlib.sha256(canonical(mapping(geom))).hexdigest(),
        "aoi_area_ha": round(km2 * 100, 2),
        "period": {"start": period_start.isoformat(), "end": period_end.isoformat()},
        "baseline": {"start": baseline_start.isoformat(), "end": baseline_end.isoformat()},
        "stac_api": "https://planetarycomputer.microsoft.com/api/stac/v1",
        "thresholds": {"forest_ndvi": FOREST_NDVI, "ndvi_drop": NDVI_DROP, "min_clean": MIN_CLEAN,
                       "loss_ha_min": LOSS_HA_MIN, "loss_share_min": LOSS_SHARE_MIN,
                       "vh_drop_db": VH_DROP_DB, "pixel_m": PIXEL_M},
        "sources": sources,
        "carbon_estimate": carbon,
        "status": status,
        "reason": reason,
    }
    digest = hashlib.sha256(canonical(bundle)).hexdigest()
    return {
        "bundle": bundle,
        "bundle_sha256": digest,
        "overlay": {  # not part of the hash: display only
            "bounds": list(grid.bounds),
            "ndvi_png": png(np.where(grid.inside, cur, np.nan), "ndvi") if cur_ok.any() else None,
            "loss_png": png(loss, "loss") if loss.any() else None,
        },
    }


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser()
    p.add_argument("aoi"); p.add_argument("start"); p.add_argument("end")
    p.add_argument("--no-history", action="store_true")
    a = p.parse_args()
    with open(a.aoi, encoding="utf-8") as f:
        aoi = json.load(f)
    r = analyze(aoi, date.fromisoformat(a.start), date.fromisoformat(a.end),
                history_year=None if a.no_history else 2015)
    print(json.dumps(r["bundle"], indent=2))
    print("sha256", r["bundle_sha256"])
