"""Cumulative forest-loss memory per parcel (keepwood-v7).

Each analysed period stores its own loss mask (the pixels flagged as newly lost in that period).
The loss already confirmed before a period is rebuilt from the stored periods that END on or before
that period's start, so the result does not depend on the order periods were analysed in, and
re-running a period only replaces its own file.

A pixel counts as lost (and leaves the forest for every later period, regrowth included) when:
  - its period was decided needs_review (the loss was acted on: the payout was refunded), or
  - it was flagged in two periods whose gap is at most CONFIRM_GAP_DAYS (persistent change, not haze).
Greening after a clearing (pasture, crops, plantation) is never counted back as forest here.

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

CONFIRM_GAP_DAYS = 100
STATE_DIR = Path(os.environ.get("KEEPWOOD_STATE_DIR") or Path(__file__).resolve().parents[2] / "data" / "loss")


def _dir(parcel_id: str, aoi_sha: str) -> Path:
    return STATE_DIR / f"{re.sub(r'[^A-Za-z0-9_.-]', '_', parcel_id)}-{aoi_sha[:16]}"


def save(parcel_id: str, aoi_sha: str, start: date, end: date, loss: np.ndarray, decided: bool) -> None:
    d = _dir(parcel_id, aoi_sha)
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"{start.isoformat()}_{end.isoformat()}.npz"
    tmp = path.with_name(path.name + ".tmp.npz")
    np.savez_compressed(tmp, loss=np.packbits(loss.astype(bool), axis=None), shape=np.array(loss.shape),
                        decided=np.array(bool(decided)))
    os.replace(tmp, path)


def _load(parcel_id: str, aoi_sha: str, shape: tuple[int, int]):
    d = _dir(parcel_id, aoi_sha)
    if not d.is_dir():
        return []
    out = []
    for f in sorted(d.glob("*_*.npz")):
        if ".tmp" in f.name:
            continue
        try:
            s, e = f.stem.split("_")
            z = np.load(f)
            if tuple(z["shape"]) != tuple(shape):
                continue
            m = np.unpackbits(z["loss"], count=shape[0] * shape[1]).reshape(shape).astype(bool)
            out.append((date.fromisoformat(s), date.fromisoformat(e), m, bool(z["decided"])))
        except Exception:  # noqa: BLE001 - a broken file must not stop the analysis
            continue
    return sorted(out, key=lambda r: (r[1], r[0]))


def prior(parcel_id: str | None, aoi_sha: str, before: date, shape: tuple[int, int]):
    """Loss confirmed by periods ending on or before `before`. Returns (mask, info for the bundle)."""
    mask = np.zeros(shape, bool)
    used: list[str] = []
    if parcel_id:
        recs = [r for r in _load(parcel_id, aoi_sha, shape) if r[1] <= before]
        for i, (s, e, m, decided) in enumerate(recs):
            used.append(f"{s.isoformat()}/{e.isoformat()}")
            if decided:
                mask |= m
                continue
            for s0, e0, m0, _ in recs[:i]:
                if e0 <= s and (s - e0).days <= CONFIRM_GAP_DAYS:
                    mask |= m & m0
    return mask, {
        "periods": used,
        "mask_sha256": hashlib.sha256(np.packbits(mask, axis=None).tobytes()).hexdigest() if mask.any() else None,
        "rule": (f"pixel lost in a needs_review period, or flagged in two periods at most {CONFIRM_GAP_DAYS} days "
                 "apart; lost pixels stay out of the forest (regrowth is not counted back)"),
    }
