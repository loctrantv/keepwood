# Glossary

One term per idea, used the same way in the app, the API, the docs and the submission.

## People and places

| Term | Meaning | Avoid |
|---|---|---|
| Funder | Pays for forest protection: impact fund, foundation, NGO or company program. | donor, buyer, payer |
| Steward | The organization that protects the forest and receives payouts: cooperative, Indigenous organization or local NGO. | community (when you mean the receiving organization), beneficiary |
| Keepwood hub | Keepwood's Fiber node that routes payments and holds the release secret (preimage), never the money. | escrow agent, custodian |
| Steward-run node | A Fiber node operated by the steward itself (`steward_mode = own_node`). | cooperative node, own node |
| Parcel | The forest polygon being monitored and paid for. First mention: "forest parcel". | forest area, area, plot, AOI (except in code) |
| Reference site | One of the 4 preset parcels used to demonstrate and test the method: 3 intact sites, 1 clearing site. | control parcel, sample forest |

## Money flow

| Term | Meaning | Avoid |
|---|---|---|
| Payout period | One monitored time window (normally a calendar month) with one locked payment and one result. | period alone on first mention, cycle, epoch |
| Payout | The amount for one payout period. | reward, grant |
| Hold invoice | A Fiber invoice that locks the payment until the preimage is revealed or the invoice is cancelled. | escrow (for this), pending payment |
| Payment hash / release secret (preimage) | The SHA-256 hash on the hold invoice and the secret preimage that unlocks it. Keepwood creates the preimage. | key (alone) |
| Release | The release secret (preimage) is revealed and the steward settles the invoice (`settle_invoice`). | unlock, pay out (as a verb for this step) |
| Refund | The invoice is cancelled or expires and the funder gets the payment back. | return, chargeback |
| Budget escrow | Multi-month budget locked on CKB in a 2-of-2 multisig cell (funder + Keepwood). | vault, smart contract |
| Monthly release (tranche) | One month's share of a budget escrow, released to the funder's Fiber node after a verified month. | installment |
| Refund transaction | Pre-signed CKB transaction that returns unused escrow budget to the funder after a block-number time lock. | exit tx |

## Results

Labels as the app shows them (API enum values in parentheses).

| Result | Meaning | Money |
|---|---|---|
| Forest intact (`verified_intact`) | Sentinel-2 optical had enough clear-sky coverage and found no new forest loss above the thresholds. | Released |
| Forest intact (radar) (`verified_intact_radar`) | Sentinel-2 was too cloudy; Sentinel-1 radar found no new forest loss. | Released |
| Forest loss flagged (`needs_review`) | New forest loss above the thresholds (one patch >= 5 ha, or >= 2% of the standing forest). Flagged for human review. | Refunded |
| No clear imagery (`cloud_gap`) | Neither optical nor radar data was usable. | Refunded; the period can be checked again |

## Evidence and method

| Term | Meaning | Avoid |
|---|---|---|
| Verification report (Evidence Bundle) | Canonical JSON produced for every check: imagery used, thresholds, per-step numbers, result and reason. | evidence file, proof file |
| On-chain proof (anchor) | Write the verification report's SHA-256 hash to a CKB testnet transaction (prefix `KWD1`), before any funds move. | write on chain, notarize, timestamp |
| Verify | Re-hash a report locally in the browser and compare it with the anchor read from a public CKB node. | audit, validate |
| Baseline | The reference for change: the same season in the previous 3 years for Sentinel-2 optical, the previous year for Sentinel-1 radar. | reference period, before image |
| Clear-sky coverage | Share of the parcel with usable optical pixels after cloud, shadow and haze masking (`clean_share` in the bundle). | clean pixels, clear share |
| Forest loss | Canopy removal detected as an NDVI drop (optical) or VH radar backscatter drop on pixels that were forest in the baseline. | deforestation (reserve for official data such as INPE DETER), tree cover loss |
| New forest loss | Forest loss in the current payout period, on forest that was still standing (`New loss` layer on the map). | loss (alone, when the difference matters) |
| Prior loss | Forest loss flagged in earlier payout periods (pending or confirmed); excluded from future checks and never counted back once confirmed (`prior_loss` in the bundle, `Prior loss` layer on the map). | LOST (ambiguous with LOSS) |
| Reverted flag | A flagged pixel that returned to baseline NDVI within 180 days: treated as a false flag (leaf-off, drought, haze) and put back into the forest. | false positive (in UI text) |
| Loss patch | A connected group of forest-loss pixels; its area decides Needs Review (>= 5 ha). | cluster, blob |
| Carbon estimate | Illustrative tCO2e figure from IPCC 2006 Tier 1 default factors. Not measured, not a carbon credit. | carbon credit, offset, carbon savings |

## Data sources

Write them as: Sentinel-2 L2A (optical, 10 m), Sentinel-1 RTC (radar, VH), Landsat 8/9 Collection 2 Level-2 (history), Microsoft Planetary Computer (STAC catalog), INPE DETER (Brazilian deforestation alerts), OpenStreetMap (boundaries).

## Style

- Units: ha, km², tCO2e, dB, m. A space between number and unit (12.5 ha). Thousands with a comma in English (6,384 ha).
- Dates: 12 Dec 2026 in prose, 2026-12-12 in data. Month ranges with an en dash: Jan–May 2026.
- Assets: CKB, SUSD (testnet stablecoin), RUSD (stablecoin planned for production).
- Fiber, CKB, L1, UDT, xUDT: as written here; "Fiber Network" on first mention.
