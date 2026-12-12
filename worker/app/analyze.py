"""Period analysis for one AOI -> Evidence Bundle.

All sources are warped onto one EPSG:4326 grid (~10 m) covering the AOI, so
Sentinel-2, Landsat and Sentinel-1 compare pixel by pixel.

Rules (ALGO_VERSION below; thresholds are in the bundle so anyone can re-check):
  1. Sentinel-2 clean coverage >= MIN_CLEAN in the period:
       loss pixel = forest in baseline (NDVI >= FOREST_NDVI) and NDVI dropped >= NDVI_DROP
       largest contiguous loss patch >= PATCH_HA_MIN or loss share >= LOSS_SHARE_MIN -> needs_review,
       else verified_intact
     A Sentinel-2 pixel counts only if it has clean observations on at least MIN_OBS different dates
     (tiles of one acquisition date are one observation), so single cloud-edge leftovers cannot flag loss.
  2. Not enough clean Sentinel-2 but Sentinel-1 in both periods: same rule on pixels whose median VH (dB)
     dropped >= VH_DROP_DB vs baseline -> needs_review, else verified_intact_radar.
     Radar is tested only inside forest: the baseline Sentinel-2 forest mask, or if the baseline is too cloudy,
     a forest mask from the 12 months before the period (so rivers, ponds and tidal flats are left out).
  3. Otherwise -> cloud_gap
  v7: loss is judged against the forest that is still standing. Pixels confirmed lost in earlier periods
     (see loss_history.py) are left out of the baseline forest and the radar mask, so one clearing is acted
     on once, and greening after a clearing (pasture, crops) is never counted back as forest.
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
from rasterio.features import geometry_mask, sieve
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT
from shapely.geometry import mapping, shape

from . import loss_history
from .stac_search import load_aoi, open_catalog

ALGO_VERSION = "keepwood-v7"
# Calibrated 2026-12-08 on the control parcels in dry and rainy months (see docs/CONTROL_PARCELS.md).
# v3 adds haze handling: v2 read thin cloud missed by SCL as forest loss (Tapajos Jan 2026: 217 ha false loss).
FOREST_NDVI = 0.75
NDVI_DROP = 0.20
MIN_CLEAN = 0.60
PATCH_HA_MIN = 5.0         # one contiguous patch this large = clearing; between DETER (3 ha) and PRODES (6.25 ha) mapping units
LOSS_SHARE_MIN = 0.02      # or this share of baseline forest lost in total
CLOUD_BUFFER_PX = 3        # grow SCL cloud/shadow mask by 30 m (cloud edges)
MIN_SCENE_CLEAN = 0.30     # skip scenes with less than 30% clean pixels over the AOI
HAZE_BLUE_MAX = 0.07       # B02 surface reflectance above this = thin cloud / haze (forest is ~0.01-0.03)
SIEVE_PX = 25              # drop loss clusters smaller than 0.25 ha (scattered haze, not clearing)
VH_DROP_DB = 3.0           # per-pixel drop of median VH backscatter vs baseline (v3 used a parcel-wide 1.5 dB)
MAX_S2_ITEMS = 12           # items read at most (overlapping tiles of one date count once)
MAX_S2_DATES = 6            # distinct acquisition dates per composite
MIN_OBS = 2                 # clean observations (dates) a pixel needs, when the composite has >= 2 dates
FOREST_MASK_DAYS = 365      # look-back window for the radar forest mask when the baseline is cloudy
MAX_AREA_KM2 = 120.0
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


S2_CLEAN_SCL = (4, 5, 6)                 # vegetation, bare soil, water
S2_CLOUD_SCL = (3, 8, 9, 10)             # cloud shadow, cloud medium/high probability, thin cirrus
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


def dilate(mask: np.ndarray, px: int) -> np.ndarray:
    """Grow a boolean mask by px pixels (4-neighbourhood), no SciPy needed."""
    out = mask.copy()
    for _ in range(px):
        g = out.copy()
        g[1:] |= out[:-1]; g[:-1] |= out[1:]; g[:, 1:] |= out[:, :-1]; g[:, :-1] |= out[:, 1:]
        out = g
    return out


def ndvi(nir, red):
    with np.errstate(divide="ignore", invalid="ignore"):
        return (nir - red) / (nir + red)


def s2_composite(catalog, geom, grid, start, end):
    """Median NDVI over distinct dates. Returns (ndvi, items used, clean observation count per pixel)."""
    cands = items(catalog, "sentinel-2-l2a", geom, start, end, {"eo:cloud_cover": {"lt": 80}})
    cands.sort(key=lambda it: (it.properties.get("eo:cloud_cover", 100), it.id))
    by_date, used = {}, []
    for it in cands[:MAX_S2_ITEMS]:
        day = it.properties["datetime"][:10]
        if day not in by_date and len(by_date) >= MAX_S2_DATES:
            continue
        scl = read(it.assets["SCL"].href, grid, Resampling.nearest, nodata=0)
        clean = np.isin(scl, S2_CLEAN_SCL) & ~dilate(np.isin(scl, S2_CLOUD_SCL), CLOUD_BUFFER_PX) & grid.inside
        if clean.sum() / grid.inside.sum() < MIN_SCENE_CLEAN:
            continue
        off = 1000.0 if str(it.properties.get("s2:processing_baseline", "0")) >= "04.00" else 0.0
        blue = (read(it.assets["B02"].href, grid, nodata=0) - off) / 10000.0
        clean &= blue < HAZE_BLUE_MAX
        red = read(it.assets["B04"].href, grid, nodata=0) - off
        nir = read(it.assets["B08"].href, grid, nodata=0) - off
        v = np.where(clean, ndvi(nir, red), np.nan)
        prev = by_date.get(day)
        by_date[day] = v if prev is None else np.where(np.isfinite(prev), prev, v)  # tiles of one date: fill gaps
        used.append({"id": it.id, "datetime": it.properties["datetime"],
                     "cloud_cover": it.properties.get("eo:cloud_cover"),
                     "clean_share": round(float(clean.sum() / grid.inside.sum()), 4)})
    if not by_date:
        return np.full((grid.height, grid.width), np.nan, "float32"), used, np.zeros((grid.height, grid.width), "int16")
    stack = np.stack(list(by_date.values()))
    nobs = np.isfinite(stack).sum(axis=0).astype("int16")
    with np.errstate(all="ignore"):
        comp = np.nanmedian(stack, axis=0)
    need = MIN_OBS if len(by_date) >= MIN_OBS else 1
    comp = np.where(nobs >= need, comp, np.nan)
    return comp, used, nobs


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


def s1_vh_db(catalog, geom, grid, start, end):
    """Per-pixel temporal median of VH backscatter in dB (median also damps speckle)."""
    cands = items(catalog, "sentinel-1-rtc", geom, start, end)
    cands.sort(key=lambda it: it.id)
    stack, used = [], []
    for it in cands[:6]:
        if "vh" not in it.assets:
            continue
        vh = read(it.assets["vh"].href, grid, Resampling.bilinear)
        ok = np.isfinite(vh) & (vh > 0) & grid.inside
        if ok.sum() < 10:
            continue
        stack.append(np.where(ok, 10 * np.log10(np.where(ok, vh, 1.0)), np.nan))
        used.append({"id": it.id, "datetime": it.properties["datetime"]})
    if not stack:
        return None, used
    with np.errstate(all="ignore"):
        return np.nanmedian(np.stack(stack), axis=0), used


def patches_ha(mask: np.ndarray, grid: Grid) -> list[float]:
    """Areas (ha) of 8-connected patches, largest first."""
    if not mask.any():
        return []
    from rasterio.features import shapes
    from shapely.geometry import shape as _shape
    px_area = abs(grid.transform.a * grid.transform.e)
    return sorted((round(_shape(g).area / px_area * grid.pixel_ha, 2)
                   for g, v in shapes(mask.astype("uint8"), mask=mask, transform=grid.transform, connectivity=8) if v == 1),
                  reverse=True)


def clean_loss(loss: np.ndarray) -> np.ndarray:
    if SIEVE_PX and loss.any():
        loss = loss & sieve(loss.astype("uint8"), size=SIEVE_PX, connectivity=8).astype(bool)
    return loss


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
    elif kind == "prior":  # loss confirmed in earlier periods
        rgba[arr, 0] = 205
        rgba[arr, 1] = 210
        rgba[arr, 2] = 222
        rgba[arr, 3] = 150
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
    aoi_sha = hashlib.sha256(canonical(mapping(geom))).hexdigest()
    prior, prior_info = loss_history.prior(parcel_id, aoi_sha, period_start, (grid.height, grid.width))
    prior &= grid.inside
    prior_info["ha"] = round(float(prior.sum() * grid.pixel_ha), 2)

    cur, cur_used, _ = s2_composite(cat, geom, grid, period_start, period_end)
    base, base_used, _ = s2_composite(cat, geom, grid, baseline_start, baseline_end)
    cur_ok = np.isfinite(cur) & grid.inside
    base_ok = np.isfinite(base) & grid.inside
    both = cur_ok & base_ok
    forest_base = both & (base >= FOREST_NDVI) & ~prior
    loss = clean_loss(forest_base & ((base - cur) >= NDVI_DROP))
    s2_patches = patches_ha(loss, grid)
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
        "largest_patch_ha": s2_patches[0] if s2_patches else 0.0,
        "patch_count": len(s2_patches),
        "median_ndvi": round(float(np.nanmedian(cur[cur_ok])), 4) if cur_ok.any() else None,
        "baseline_median_ndvi": round(float(np.nanmedian(base[base_ok])), 4) if base_ok.any() else None,
    }

    sources = {"sentinel2": s2}
    status, reason = None, None
    if clean_share >= MIN_CLEAN and forest_base.sum() > 0:
        if s2["largest_patch_ha"] >= PATCH_HA_MIN or s2["loss_share"] >= LOSS_SHARE_MIN:
            status = "needs_review"
            reason = (f"Sentinel-2: {s2['loss_ha']} ha of new forest loss (NDVI drop >= {NDVI_DROP}), "
                      f"largest patch {s2['largest_patch_ha']} ha")
        else:
            status = "verified_intact"
            reason = (f"Sentinel-2: {clean_share:.0%} cloud-free, no new forest loss above the thresholds "
                      f"(scattered change {s2['loss_ha']} ha)")
    else:
        # Test radar only inside forest: the optical baseline's forest, or if that is too cloudy, forest seen in
        # the 12 months before the period. Water and tidal flats change backscatter with the water level.
        mask_src = "baseline_sentinel2"
        if (base_ok.sum() / n_inside) >= MIN_CLEAN:
            radar_mask = (base >= FOREST_NDVI) & base_ok
        else:
            yr, _, _ = s2_composite(cat, geom, grid, period_start - timedelta(days=FOREST_MASK_DAYS), period_start)
            yr_ok = np.isfinite(yr) & grid.inside
            if yr_ok.sum() / n_inside >= MIN_CLEAN:
                radar_mask, mask_src = (yr >= FOREST_NDVI) & yr_ok, f"sentinel2_{FOREST_MASK_DAYS}d_before_period"
            else:
                radar_mask, mask_src = grid.inside, "whole_parcel"
        radar_mask = radar_mask & ~prior
        vh_cur, s1_cur = s1_vh_db(cat, geom, grid, period_start, period_end)
        vh_base, s1_base = s1_vh_db(cat, geom, grid, baseline_start, baseline_end)
        s1 = {"collection": "sentinel-1-rtc", "period_items": s1_cur, "baseline_items": s1_base,
              "forest_mask": mask_src}
        sources["sentinel1"] = s1
        if vh_cur is not None and vh_base is not None:
            d = vh_cur - vh_base
            ok = radar_mask & np.isfinite(d)
            rloss = clean_loss(ok & (d <= -VH_DROP_DB))
            rp = patches_ha(rloss, grid)
            s1.update({
                "vh_db": round(float(np.nanmedian(vh_cur[ok])), 3) if ok.any() else None,
                "baseline_vh_db": round(float(np.nanmedian(vh_base[ok])), 3) if ok.any() else None,
                "vh_change_db": round(float(np.nanmedian(d[ok])), 3) if ok.any() else None,
                "compared_ha": round(float(ok.sum() * grid.pixel_ha), 2),
                "loss_ha": round(float(rloss.sum() * grid.pixel_ha), 2),
                "loss_share": share(rloss, ok),
                "largest_patch_ha": rp[0] if rp else 0.0,
                "patch_count": len(rp),
            })
            loss = rloss  # overlay shows the radar loss pixels
            if s1["largest_patch_ha"] >= PATCH_HA_MIN or s1["loss_share"] >= LOSS_SHARE_MIN:
                status, reason = "needs_review", (f"Sentinel-1: {s1['loss_ha']} ha of new forest loss (VH drop >= {VH_DROP_DB} dB), "
                                                  f"largest patch {s1['largest_patch_ha']} ha")
            else:
                status, reason = "verified_intact_radar", \
                    f"Sentinel-2 only {clean_share:.0%} cloud-free; Sentinel-1 shows no new forest loss above the thresholds"
        else:
            status, reason = "cloud_gap", f"Sentinel-2 only {clean_share:.0%} cloud-free and no Sentinel-1 pair"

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
    # Loss below the decision thresholds is treated as noise (counted as 0, not as emissions).
    if status == "needs_review":
        lost = s2["loss_ha"] if "sentinel1" not in sources else sources["sentinel1"]["loss_ha"]
    elif status in ("verified_intact", "verified_intact_radar"):
        lost = 0.0
    else:
        lost = None  # not measurable this period
    kept_ha = round(max(s2["baseline_forest_ha"] - (lost or 0.0), 0.0), 2) if s2["baseline_forest_ha"] else None
    carbon = carbon_estimate(kept_ha, lost)
    if lost == 0.0 and s2["loss_ha"]:
        carbon["note"] += f" {s2['loss_ha']} ha of NDVI change was below the detection thresholds and is not counted."

    if prior_info["ha"]:
        reason += f"; {prior_info['ha']} ha of earlier loss excluded"

    bundle = {
        "schema": "keepwood.evidence/1",
        "algo_version": ALGO_VERSION,
        "parcel_id": parcel_id,
        "aoi_sha256": aoi_sha,
        "aoi_area_ha": round(km2 * 100, 2),
        "period": {"start": period_start.isoformat(), "end": period_end.isoformat()},
        "baseline": {"start": baseline_start.isoformat(), "end": baseline_end.isoformat()},
        "stac_api": "https://planetarycomputer.microsoft.com/api/stac/v1",
        "thresholds": {"forest_ndvi": FOREST_NDVI, "ndvi_drop": NDVI_DROP, "min_clean": MIN_CLEAN,
                       "patch_ha_min": PATCH_HA_MIN, "loss_share_min": LOSS_SHARE_MIN,
                       "vh_drop_db": VH_DROP_DB, "pixel_m": PIXEL_M, "cloud_buffer_px": CLOUD_BUFFER_PX,
                       "min_scene_clean": MIN_SCENE_CLEAN, "haze_blue_max": HAZE_BLUE_MAX, "sieve_px": SIEVE_PX,
                       "min_obs_dates": MIN_OBS, "max_s2_dates": MAX_S2_DATES, "forest_mask_days": FOREST_MASK_DAYS,
                       "confirm_gap_days": loss_history.CONFIRM_GAP_DAYS},
        "prior_loss": prior_info,
        "sources": sources,
        "carbon_estimate": carbon,
        "status": status,
        "reason": reason,
    }
    digest = hashlib.sha256(canonical(bundle)).hexdigest()
    if parcel_id and status != "cloud_gap":
        loss_history.save(parcel_id, aoi_sha, period_start, period_end, loss & grid.inside, status == "needs_review")
    return {
        "bundle": bundle,
        "bundle_sha256": digest,
        "overlay": {  # not part of the hash: display only
            "bounds": list(grid.bounds),
            "ndvi_png": png(np.where(grid.inside, cur, np.nan), "ndvi") if cur_ok.any() else None,
            "loss_png": png(loss, "loss") if loss.any() else None,
            "prior_png": png(prior, "prior") if prior.any() else None,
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
