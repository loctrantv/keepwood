"""Find satellite scenes for a forest boundary on Microsoft Planetary Computer.

Sources (see docs/PLAN.md, section 4a):
  sentinel-2-l2a  main optical source, 10 m
  landsat-c2-l2   multi-year baseline (Landsat 8/9), 30 m
  sentinel-1-rtc  radar fallback when optical is cloudy, 10 m

Only item metadata is returned here. Asset URLs are signed later, at read time,
because signed URLs expire and must never go into an Evidence Bundle.

CLI:  python -m app.stac_search <aoi.geojson> <start YYYY-MM-DD> <end YYYY-MM-DD>
"""
from __future__ import annotations

import json
import sys

from pystac_client import Client
from shapely.geometry import mapping, shape

STAC_URL = "https://planetarycomputer.microsoft.com/api/stac/v1"

COLLECTIONS: dict[str, dict] = {
    "sentinel-2-l2a": {"query": {"eo:cloud_cover": {"lt": 80}}},
    "landsat-c2-l2": {"query": {"platform": {"in": ["landsat-8", "landsat-9"]}}},
    "sentinel-1-rtc": {"query": {}},
}


def load_aoi(geojson: dict) -> dict:
    """Accept a Feature, FeatureCollection (first feature) or bare geometry."""
    if geojson.get("type") == "FeatureCollection":
        geojson = geojson["features"][0]
    if geojson.get("type") == "Feature":
        geojson = geojson["geometry"]
    geom = shape(geojson)
    if not geom.is_valid or geom.is_empty:
        raise ValueError("AOI geometry is invalid or empty")
    return mapping(geom)


def open_catalog() -> Client:
    return Client.open(STAC_URL)


def _summary(item) -> dict:
    p = item.properties
    return {
        "id": item.id,
        "datetime": p.get("datetime"),
        "platform": p.get("platform"),
        "cloud_cover": p.get("eo:cloud_cover"),
        "orbit_state": p.get("sat:orbit_state"),
    }


def search(aoi: dict, start: str, end: str, collection: str, max_items: int = 200) -> list[dict]:
    if collection not in COLLECTIONS:
        raise ValueError(f"unknown collection {collection}")
    client = open_catalog()
    result = client.search(
        collections=[collection],
        intersects=aoi,
        datetime=f"{start}/{end}",
        query=COLLECTIONS[collection]["query"] or None,
        max_items=max_items,
    )
    items = [_summary(i) for i in result.items()]
    # Stable order so the same query always yields the same list (needed for reproducible bundles).
    return sorted(items, key=lambda x: (x["datetime"] or "", x["id"]))


def search_all(aoi: dict, start: str, end: str) -> dict[str, list[dict]]:
    return {c: search(aoi, start, end, c) for c in COLLECTIONS}


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    with open(sys.argv[1], encoding="utf-8") as f:
        aoi_geom = load_aoi(json.load(f))
    found = search_all(aoi_geom, sys.argv[2], sys.argv[3])
    for coll, items in found.items():
        print(f"{coll}: {len(items)} items")
        for it in items[:3]:
            print("   ", json.dumps(it))
