# Glossary

One term per idea, used the same way in the app, the API, the docs and the submission.

## People and places

| Term | Meaning | Avoid |
|---|---|---|
| Funder | Pays for forest protection: impact fund, foundation, NGO or company program. | donor, buyer, payer |
| Steward | The organization that protects the forest and receives payouts: cooperative, Indigenous organization or local NGO. | community (when you mean the receiving organization), beneficiary |
| Keepwood hub | Keepwood's Fiber node that routes payments and holds the release key (preimage), never the money. | escrow agent, custodian |
| Steward-run node | A Fiber node operated by the steward itself (`steward_mode = own_node`). | cooperative node, own node |
| Parcel | The forest polygon being monitored and paid for. First mention: "forest parcel". | forest area, area, plot, AOI (except in code) |
| Control parcel | One of the 4 preset parcels used to test the method: 3 expected intact, 1 with a known clearing. | control area, sample forest |

## Money flow

| Term | Meaning | Avoid |
|---|---|---|
| Payout period | One monitored time window (normally a calendar month) with one locked payment and one result. | period alone on first mention, cycle, epoch |
| Payout | The amount for one payout period. | reward, grant |
| Hold invoice | A Fiber invoice that locks the payment until the preimage is revealed or the invoice is cancelled. | escrow (for this), pending payment |
| Payment hash / preimage | The hash on the invoice / the secret that releases it. Keepwood creates the preimage. | secret (in technical text), key |
| Release | The preimage is revealed and the steward is paid (`settle_invoice`). | unlock, pay out (as a verb for this step) |
| Refund | The invoice is cancelled or expires and the funder gets the payment back. | return, chargeback |
| Budget escrow | Multi-month budget locked on CKB L1 in a 2-of-2 multisig cell (funder + Keepwood). | vault, smart contract |
| Tranche | One month's share of a budget escrow, released after a verified month. | installment |
| Refund transaction | Pre-signed L1 transaction that returns unused escrow budget to the funder after a block-number time lock. | exit tx |

## Results

Labels in Title Case, as the app shows them. In running text, use the label in the same form.

| Result | Meaning | Money |
|---|---|---|
| Verified Intact | Sentinel-2 had enough cloud-free pixels and found no new forest loss above the thresholds. | Released |
| Verified Intact (radar) | Sentinel-2 was too cloudy; Sentinel-1 radar found no new forest loss. | Released |
| Needs Review | New forest loss above the thresholds (one patch >= 5 ha, or >= 2% of the standing forest). A person reviews the case. | Refunded |
| Cloud Gap | Neither optical nor radar data was usable. | Refunded; the period can be checked again |

## Evidence and method

| Term | Meaning | Avoid |
|---|---|---|
| Evidence Bundle | Canonical JSON produced for every check: scenes used, thresholds, per-step numbers, result and reason. | evidence file, report, proof file |
| Anchor | Write the Evidence Bundle's SHA-256 hash to a CKB testnet transaction (prefix `KWD1`), before any money moves. | write on chain, notarize, timestamp |
| Verify | Re-hash a bundle in the browser and compare it with the anchor read from a public CKB node. | audit, validate |
| Baseline | The reference for change: the same season in the previous 3 years for Sentinel-2, the previous year for Sentinel-1. | reference period, before image |
| Cloud-free share | Share of the parcel with usable optical pixels after cloud, shadow and haze masking (`clean_share` in the bundle). | clean pixels, clear share |
| Forest loss | Canopy removal detected as an NDVI drop (optical) or VH backscatter drop (radar) on pixels that were forest in the baseline. | deforestation (reserve for official data such as INPE DETER), tree cover loss |
| New forest loss | Forest loss in the current payout period, on forest that was still standing. This is what the decision uses. | loss (alone, when the difference matters) |
| Earlier loss | Forest loss flagged in earlier payout periods (pending or confirmed); it stays out of the forest in every later period and confirmed loss is never counted back (`prior_loss` in the bundle, LOST layer on the map). | lost earlier, prior loss (in prose) |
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
