# Keepwood forest check: threshold review pack

For remote-sensing practitioners reviewing the `keepwood-v8` decision rule. Each monthly payout period ends in one of three results, and the result moves money:

- `verified_intact` / `verified_intact_radar` (Verified Intact, Verified Intact (radar)): the payout is released to the steward.
- `needs_review` (Needs Review): the funder is refunded.
- `cloud_gap` (Cloud Gap): no usable data; the funder is refunded.

A false `needs_review` costs a steward a month's payout. A false `verified_intact` pays for a forest that was cleared. Please judge each threshold against both costs.

Code: `worker/app/analyze.py`. Every result also ships an Evidence Bundle (canonical JSON, hash anchored on CKB testnet) that lists the scenes, thresholds and per-step numbers used.

## Pipeline

1. Payout period window vs. a baseline: for Sentinel-2 the same window in each of the previous `BASELINE_YEARS` years (scenes taken from each year in turn, median per pixel), for Sentinel-1 the previous year. All sources are resampled to one ~10 m grid (EPSG:4326) over the parcel.
2. Sentinel-2 L2A (Planetary Computer). Per scene: keep SCL 4/5/6, dilate cloud/shadow by `CLOUD_BUFFER_PX`, drop pixels with B02 > `HAZE_BLUE_MAX`, skip scenes under `MIN_SCENE_CLEAN`. Tiles from the same date merge into one observation. Median NDVI over at most `MAX_S2_DATES` dates; a pixel needs `MIN_OBS` cloud-free dates when 2 or more dates exist.
3. Forest-loss pixel: baseline NDVI >= `FOREST_NDVI` and drop >= `NDVI_DROP`, on forest still standing (earlier loss confirmed in previous payout periods is left out, see step 7). Clusters under `SIEVE_PX` are removed.
4. `needs_review` if one 8-connected patch >= `PATCH_HA_MIN`, or total new forest loss >= `LOSS_SHARE_MIN` of the standing baseline forest.
5. If the period's cloud-free share, or the share of the parcel comparable with the baseline, is < `MIN_CLEAN`: Sentinel-1 RTC, per-pixel median VH (dB) for both windows, loss = drop >= `VH_DROP_DB`, same patch rule. Radar is compared only inside a forest mask: the baseline Sentinel-2 forest if the baseline is >= 60% cloud-free, else the forest seen in the `FOREST_MASK_DAYS` before the period, else the whole parcel (recorded as `s1.forest_mask`).
6. Carbon estimate (reference only): forest loss ha × 708.3 tCO2e/ha (IPCC 2006 Tier 1, tropical rain forest, South America).
7. Earlier loss (`worker/app/loss_history.py`): flagged pixels stay out of the forest and the radar mask in later periods. Radar flags are confirmed at once. Optical flags are pending: confirmed after `CONFIRM_LOW_OBS` later low observations or `REVERT_DAYS`, reverted as a false flag if they return within `REVERT_NDVI` of the baseline NDVI within `REVERT_DAYS`. Recorded in the bundle as `prior_loss` (confirmed, pending, reverted).

## Thresholds and questions

| Name | Value | Why this value | Question for review |
|---|---|---|---|
| `FOREST_NDVI` | 0.75 | Closed canopy in Amazon and mangrove samples sits at 0.80-0.90 in the dry season | Too high for mangroves in the wet season, or for degraded forest? In U Minh Thuong melaleuca forest only about 1,000-2,000 of 7,900 ha pass it, so most of that parcel is not checked |
| `NDVI_DROP` | 0.20 | Clear-cuts drop 0.3-0.6; haze and phenology mostly < 0.15 on the control parcels | Better as a relative drop, or per-biome? |
| `PATCH_HA_MIN` | 5 ha | Between DETER (3 ha) and PRODES (6.25 ha) minimum mapping units | Right size for mangrove loss (often narrow strips along channels)? |
| `LOSS_SHARE_MIN` | 2% | Catches scattered loss that never forms one 5 ha patch | Too sensitive on small parcels? |
| `MIN_CLEAN` | 0.60 | Below this, one month of optical data is not trusted | Should radar always run and be combined, not only as fallback? |
| `CLOUD_BUFFER_PX` | 3 (30 m) | Removes cloud-edge false loss seen in Tapajós January | Enough for cumulus shadows? |
| `HAZE_BLUE_MAX` | 0.07 | Forest B02 is about 0.01-0.03; thin haze that SCL misses is above 0.07 | Conflicts with bright mangrove mud or water? |
| `MIN_SCENE_CLEAN` | 0.30 | Very cloudy scenes add mostly cloud edges | - |
| `SIEVE_PX` | 25 (0.25 ha) | Removes salt-and-pepper haze residue | - |
| `MIN_OBS` | 2 dates | One flooded or hazy date cannot fake a loss alone (added in v6 after Can Gio false flags) | Does this hide real forest loss in months with only 2–3 cloud-free dates? |
| `VH_DROP_DB` | 3 dB | v3 used a parcel-wide 1.5 dB and flagged intact forest; per-pixel 3 dB matched the Altamira clearing | Tide and soil-moisture effects on VH over mangroves? VV/VH ratio instead? |
| `BASELINE_YEARS` | 3 | Leuweung Sancang Oct 2026: a one-year baseline flagged 58.9 ha (patch 8.5 ha) of dry-season NDVI drop that recovered to baseline by December; the 3-year baseline flags 0 ha. Altamira Jun 2026 (real clearing) stays flagged (11.9 ha, patch 6.5 ha) | Does a 3-year median hide slow degradation, or lower NDVI enough to drop real forest below `FOREST_NDVI` (Leuweung forest compared fell from 1,670 to 1,398 ha)? |
| `REVERT_DAYS` / `REVERT_NDVI` | 180 days / 0.10 | A closed canopy cannot regrow in months; a flagged pixel back within 0.10 of its baseline NDVI was not cleared | Can pasture or crops reach forest NDVI within 0.10 in the wet season and be reverted wrongly? |
| `CONFIRM_LOW_OBS` | 2 | A real clearing stays low (Altamira Jun flag: NDVI 0.62 to 0.64 in Jul and Aug); seasonal drops recover | Enough in regions with a long dry season? |
| `FOREST_MASK_DAYS` | 365 | Keeps radar off mudflats and ponds when the baseline month was cloudy | - |

## Known weak spots

- Mangroves: tide and flooding lower both NDVI and VH. Under v5 Can Gio was flagged in Sep, Oct and Dec 2026 (wet season, likely false). v6 verifies all three by radar; the method still has no tide filter.
- Baseline cloud: when the baseline is not comparable on >= 60% of the parcel, the decision falls back to radar.
- Radar as confirmation of optical loss was tested and rejected (Dec 2026): VH change over the Altamira clearing patches was -0.3 to +0.25 dB in June and about -1.1 dB in August and September, against -0.2 to -0.6 dB in intact forest the same months. Felled trees left on the ground keep VH high, so a radar gate would have paid for the June clearing.
- A refunded period cannot be paid later on a single hold invoice (holds last at most 14 days). With a budget escrow, the tranche of a flagged month stays in the multisig until the deadline, so a reverted flag can still be released to the steward after review.
- Loss memory is per boundary: a changed polygon starts a fresh history. A false `needs_review` removes those pixels from the forest for good, until the history is reset.
- Degradation (selective logging, fire scars under canopy) is not detected; the rule only sees canopy removal.
- No field validation yet. Boundaries are approximate (OSM, trimmed to dry-season NDVI >= 0.70).

## Reproduce

Worker running on port 8791, then:

```bash
bash worker/samples/try_presets.sh p-can-gio-mangrove:2026-10 p-u-minh-thuong-peat:2026-09 p-leuweung-sancang:2026-01 p-altamira-loss:2026-06
```

Each line prints the result, baseline forest ha, cloud-free share, forest loss ha, largest patch and radar loss. Change a constant in `worker/app/analyze.py`, restart the worker and run again. Results per month for the three control parcels are in [CONTROL_PARCELS.md](CONTROL_PARCELS.md).

## What would help most

1. A yes/no on each flagged month in CONTROL_PARCELS.md from high-resolution imagery (Planet, Google Earth, field photos).
2. A mangrove-appropriate index (MVI, NDVI with SWIR) and tide-height filter for scene selection.
3. Whether a period should need two consecutive flagged months before refunding.
