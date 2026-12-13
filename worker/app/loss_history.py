"""Forest-loss memory per parcel (keepwood-v8).

Each analysed period stores four masks:
  flag        pixels counted as new forest loss in that period
  structural  flagged pixels of a radar Needs Review decision (VH drop = canopy structure loss)
  low         pixels observed cloud-free and NOT back near the baseline NDVI (still lower than before)
  back        pixels observed back at forest NDVI, within REVERT_NDVI of the baseline

The forest state before a period is rebuilt from the stored periods that END on or before that period's
start, in date order. Re-running a period gives the same state as long as its earlier periods were analysed;
a period analysed before its earlier periods sees only the history that exists at that time.

  flagged by radar (structure loss)  -> confirmed loss at once
  flagged by optical (NDVI drop)     -> pending
  pending, then still low in CONFIRM_LOW_OBS later observations -> confirmed
  pending, then back to baseline NDVI within REVERT_DAYS    -> reverted: a false flag (trees cannot
                                                               regrow a closed canopy in months)
  pending for more than REVERT_DAYS without coming back     -> confirmed

Confirmed and pending pixels stay out of the forest in later periods, so one clearing is counted once.
Confirmed loss is never counted back (greening after a clearing is pasture or crops, not forest).

Files: $KEEPWOOD_STATE_DIR (default <repo>/data/loss)/<parcel>-<aoi sha256[:16]>/<start>_<end>.npz
A changed boundary has a new AOI hash, so it starts a fresh history.
"""
from __future__ import annotations

import hashlib
import os
import re
from datetime import date
from pathlib import Path

import numpy as np

REVERT_DAYS = 180
REVERT_NDVI = 0.10
CONFIRM_LOW_OBS = 2
KEYS = ("flag", "structural", "low", "back")
STATE_DIR = Path(os.environ.get("KEEPWOOD_STATE_DIR") or Path(__file__).resolve().parents[2] / "data" / "loss")


def _dir(parcel_id: str, aoi_sha: str) -> Path:
    return STATE_DIR / f"{re.sub(r'[^A-Za-z0-9_.-]', '_', parcel_id)}-{aoi_sha[:16]}"


def save(parcel_id: str, aoi_sha: str, start: date, end: date, masks: dict[str, np.ndarray]) -> None:
    d = _dir(parcel_id, aoi_sha)
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"{start.isoformat()}_{end.isoformat()}.npz"
    tmp = path.with_name(path.name + ".tmp.npz")
    shape = next(iter(masks.values())).shape
    np.savez_compressed(tmp, shape=np.array(shape), v=np.array(8),
                        **{k: np.packbits(masks[k].astype(bool), axis=None) for k in KEYS})
    os.replace(tmp, path)


def _load(parcel_id: str, aoi_sha: str, shape: tuple[int, int]):
    d = _dir(parcel_id, aoi_sha)
    if not d.is_dir():
        return []
    out = []
    n = shape[0] * shape[1]
    for f in sorted(d.glob("*_*.npz")):
        if ".tmp" in f.name:
            continue
        try:
            s, e = f.stem.split("_")
            z = np.load(f)
            if tuple(z["shape"]) != tuple(shape) or "v" not in z:  # skip other grids and pre-v8 files
                continue
            m = {k: np.unpackbits(z[k], count=n).reshape(shape).astype(bool) for k in KEYS}
            out.append((date.fromisoformat(s), date.fromisoformat(e), m))
        except Exception:  # noqa: BLE001 - a broken file must not stop the analysis
            continue
    return sorted(out, key=lambda r: (r[1], r[0]))


def state(parcel_id: str | None, aoi_sha: str, before: date, shape: tuple[int, int]):
    """Forest-loss state from periods ending on or before `before`.
    Returns (excluded mask, info for the bundle). Excluded = confirmed | pending."""
    confirmed = np.zeros(shape, bool)
    pending = np.zeros(shape, bool)
    since = np.zeros(shape, "int32")      # ordinal day the pixel was flagged
    lows = np.zeros(shape, "int8")        # later low observations of a pending pixel
    reverted_by_period: dict[str, np.ndarray] = {}
    origin = np.full(shape, -1, "int16")  # index of the period that flagged a pending pixel
    used: list[str] = []
    if parcel_id:
        recs = [r for r in _load(parcel_id, aoi_sha, shape) if r[1] <= before]
        for i, (s, e, m) in enumerate(recs):
            used.append(f"{s.isoformat()}/{e.isoformat()}")
            age = e.toordinal() - since
            back = pending & m["back"] & (age <= REVERT_DAYS)
            if back.any():
                for j in np.unique(origin[back]):
                    key = used[j] if j >= 0 else "?"
                    reverted_by_period[key] = reverted_by_period.get(key, np.zeros(shape, bool)) | (back & (origin == j))
                pending &= ~back
            lows = np.where(pending & m["low"], lows + 1, lows)
            done = pending & ((lows >= CONFIRM_LOW_OBS) | (age > REVERT_DAYS))
            confirmed |= done
            pending &= ~done
            confirmed |= m["structural"]
            pending &= ~confirmed
            new = m["flag"] & ~confirmed & ~pending
            pending |= new
            since[new] = e.toordinal()
            lows[new] = 0
            origin[new] = i
    excluded = confirmed | pending
    return excluded, {
        "confirmed_mask": confirmed, "pending_mask": pending,
        "reverted": {k: v for k, v in reverted_by_period.items()},
        "periods": used,
        "mask_sha256": hashlib.sha256(np.packbits(excluded, axis=None).tobytes()).hexdigest() if excluded.any() else None,
        "rule": (f"radar-flagged loss is confirmed at once; optical-flagged loss is pending, confirmed "
                 f"after {CONFIRM_LOW_OBS} later low observations or {REVERT_DAYS} days, and reverted as a false flag if "
                 f"it returns within {REVERT_NDVI} NDVI of the baseline within {REVERT_DAYS} days; confirmed loss is never "
                 "counted back"),
    }
