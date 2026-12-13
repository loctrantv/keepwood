# Keepwood

Pay for forests that stay standing.

Keepwood is a results-based forest payment prototype on CKB and Fiber Network. A funder commits a payout for a forest parcel for each payout period. Free satellite data checks whether the forest is still standing. The payout is released to the steward only if it is; otherwise the funder is refunded. The hash of every Evidence Bundle is anchored on CKB before any money moves, so anyone can verify the decision.

Built for the CKBoost "Show Me the Use Case: Fiber Network" hackathon. Everything runs on CKB testnet. Results are for reference only and have not been validated against field data. Carbon estimates use IPCC 2006 Tier 1 default factors and are not carbon credits.

Live demo: [UPDATE: URL]

## How a payout period works

1. Keepwood creates a preimage and gives the steward its payment hash.
2. The steward's node issues a Fiber hold invoice locked to that hash, in CKB or a testnet stablecoin (SUSD; RUSD is also supported).
3. The funder pays through the Keepwood hub (funder -> hub -> steward), tagging the payment with Fiber onion `custom_records` (`0x4b574431` = `KWD1|<period_id>|<parcel_id>|<dates>`). The payment is now locked in the channels; the steward cannot claim it yet.
4. The analyzer checks the parcel for the period and returns a verification report (canonical Evidence Bundle JSON).
5. Keepwood anchors `KWD1 + sha256(bundle)` in a CKB testnet cell.
6. Forest intact: Keepwood reveals the release secret (preimage) and the steward settles the invoice.
   Forest loss flagged or No clear imagery: the invoice is cancelled and the funder is refunded.

Keepwood never holds the money. It only decides whether to reveal the preimage, and the evidence behind that decision is anchored on CKB.

### Steward-run node

A steward (cooperative or NGO) can run its own Fiber node instead of using Keepwood's. The payout period is created with that node's public key; the steward node issues the hold invoice for Keepwood's hash and posts it to the API. Keepwood checks that the invoice is signed by that node and matches the amount, asset and hash, then pays it. If the forest is verified, Keepwood publishes the preimage and the steward's node settles the invoice itself; if not, the preimage is withheld and the funder is refunded. Keepwood never touches the steward's keys or funds. Daemon: `scripts/fiber/coop_steward.py`.

### Multi-month budget escrow (CKB L1)

A Fiber hold lasts at most 14 days, so a funder who commits for many months locks the budget on CKB L1 instead:

- The budget sits in a 2-of-2 multisig cell (funder + Keepwood, standard `secp256k1_blake160_multisig_all` script, no custom contract).
- Each time a month is verified and paid, both keys sign a release of one tranche to the funder's Fiber node to fund the next payout; the rest goes back into a new multisig cell.
- For every escrow cell both keys pre-sign a refund transaction to the funder whose input carries an absolute block-number `since` (the block expected at the deadline). The chain rejects it before that block and accepts it after, so the funder can recover unused budget without Keepwood, and cannot pull it back early. (The standard multisig lock only accepts a block-number `since` here; a timestamp `since` fails with script error -23.)
- Months that fail verification release nothing; their tranche returns to the funder at the deadline.

## Forest check (keepwood-v8)

- Sentinel-2 L2A median NDVI on a 10 m grid, against a baseline of the same season in the previous 3 years, so one dry or wet year does not look like forest loss. The optical rule decides only when at least 60% of the parcel is comparable with that baseline. Cloud and shadow masked by SCL with a 3 px buffer, thin haze masked by blue reflectance.
- Tiles from the same day count as one observation; a pixel needs 2 cloud-free dates when 2 or more exist, so a single cloudy or flooded scene cannot fake forest loss.
- Forest-loss pixel: baseline NDVI >= 0.75 and a drop >= 0.20. Flagged as Forest loss flagged (`needs_review`) if one loss patch is >= 5 ha or new forest loss is >= 2% of the standing forest.
- Otherwise: Sentinel-1 RTC against the previous year, per-pixel VH drop >= 3 dB, same patch rule. Radar is compared only inside known forest: the baseline Sentinel-2 forest, or if the baseline was cloudy, the forest seen in the previous 365 days.
- Prior loss: flagged pixels stay out of the forest in later payout periods, so one clearing causes one refund. Optical flags are pending first: they are confirmed when the pixel is still low in 2 later observations (or after 180 days), and reverted as a false flag if the pixel returns to baseline NDVI within 180 days, because trees cannot regrow a closed canopy in months. Radar flags are confirmed at once. Confirmed loss is never counted back as forest (greening after a clearing is pasture or crops). Each verification report lists the earlier periods used, reverted flags and a hash of the mask; the map shows it as the `Prior loss` layer.
- Tested and rejected: using radar to confirm optical loss. On the Altamira clearing VH fell by only 0.3–1.1 dB (felled trees stay on the ground for weeks), too close to seasonal change in intact forest, so it would have paid for a real clearing.
- Landsat 2015 as long-term history. Carbon estimate: 708.3 tCO2e/ha (IPCC 2006 Tier 1, tropical rain forest).

Calibration notes and control parcels: [docs/CONTROL_PARCELS.md](docs/CONTROL_PARCELS.md). Terms used across the project: [docs/GLOSSARY.md](docs/GLOSSARY.md).

## Reference sites

| Parcel | Boundary | Expected |
|---|---|---|
| Can Gio mangroves, Vietnam | OSM biosphere reserve, trimmed to dry-season forest (6,384 ha) | Forest intact |
| U Minh Thuong peat forest, Vietnam | OSM national park, melaleuca forest on peat ringed by canals and rice fields (7,995 ha) | Forest intact |
| Leuweung Sancang, Indonesia | OSM nature reserve, lowland coastal forest in West Java, sea part removed (2,161 ha) | Forest intact |
| Altamira clearing, Brazil | INPE DETER alert 26215 polygon buffered 450 m and smoothed (889 ha) | Forest loss flagged from mid-2026 |

Users can also draw their own parcel (up to 12,000 ha) and analyze any period since 2018.

## Impact page

`/#impact` reads `GET /api/stats` and shows the ledger as a report: the median time from the Evidence Bundle anchored on CKB to the release over Fiber, area and forest monitored, payout periods released and refunded, the sensor behind each decision, a parcel × month result matrix (click a cell to open the payout period), forest loss per month, the L1 escrow tranches, and the latest anchors with explorer links. Every chart has a table view.

## Architecture

```
React + MapLibre + CCC (Cloudflare)
        |  HTTPS
Go API :8790 (chi, SQLite, ckb-sdk-go/v2) ---- CKB testnet (anchor cells)
        |                     \
Python worker :8791            fnn funder :8227 -- fnn hub :8237 -- fnn steward :8247
(FastAPI, rasterio)                     Fiber channels in CKB and SUSD
        |
Microsoft Planetary Computer STAC (Sentinel-2, Sentinel-1, Landsat)
```

The browser verifies on its own: it hashes the downloaded bundle and reads the anchor transaction from a public CKB node with CCC, without trusting the Keepwood API. You can also verify from the command line (stdlib Python 3, no dependencies):

```bash
python3 scripts/verify_bundle.py keepwood-bundle-an_xxx.json 0x<anchor_tx_hash>
# or fetch directly from the API and check against public CKB testnet RPC:
python3 scripts/verify_bundle.py --api https://api.example.com --analysis an_xxx
```

## Repository

```
backend/    Go API: parcels, analyses, payout periods, CKB anchoring, Fiber client
  internal/fiber     fnn JSON-RPC client, assets (CKB, SUSD, RUSD)
  internal/ckb       anchor and verify on CKB testnet, 2-of-2 multisig budget escrow
  cmd/ckbtool        wallet helper: addr, send, keygen, broadcast a pre-signed tx
  internal/service   job queue and the payout state machine
  internal/presets   control parcels (GeoJSON)
worker/     Python satellite worker (/analyze), tools/forest_outline.py, samples/
frontend/   React app (Vite), deployed to Cloudflare Workers static assets
infra/      systemd units, nginx proxy, fnn config template
scripts/    deploy.sh, seed_periods.sh, reset_demo.py, verify_bundle.py, fiber/ (node setup, channels, hold-invoice tests)
docs/       API.md, DEPLOY.md, CONTROL_PARCELS.md, THRESHOLD_REVIEW.md, GLOSSARY.md, PLAN.md
```

## Run

Requirements: Go 1.26+ with CGO (secp256k1), Python 3.10+, Node 20+, fnn v0.10.1.

```bash
# worker
cd worker && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8791

# Fiber nodes (keys, configs, channels)
bash scripts/fiber/setup.sh && bash scripts/fiber/nodes.sh start
python3 scripts/fiber/fiber.py connect && python3 scripts/fiber/fiber.py open 500

# API (KW_* environment variables, see .env.api.example)
cd backend && go build -o ../bin/keepwood-api ./cmd/api && (set -a; . ../.env.api; set +a; ../bin/keepwood-api)

# frontend
cd frontend && npm install && VITE_API_URL=http://localhost:8790 npm run dev
```

Server setup with systemd, the LAN proxy and Cloudflare: [docs/DEPLOY.md](docs/DEPLOY.md). Stablecoin channels: see "Kênh stablecoin (SUSD, RUSD)" in the same file. API reference: [docs/API.md](docs/API.md).

## Limits

- Demo nodes (funder, Keepwood hub, steward, steward-run node) run on one server. The steward-run node shows that flow but is not yet operated by a real steward.
- Testnet CKB and testnet SUSD only (SUSD is a community test token with no mainnet value).
- The budget escrow holds CKB; an SUSD escrow needs xUDT handling in the multisig txs. In the demo both escrow keys sit on the server; in production the funder signs from its own wallet.
- Thresholds were tuned on the control parcels only; the review pack for practitioners is [docs/THRESHOLD_REVIEW.md](docs/THRESHOLD_REVIEW.md). Boundaries are approximate.

## Next

1. Stablecoin (xUDT) escrow and funder signing from a browser wallet (JoyID via CCC).
2. Method changes from the practitioner review: a mangrove-specific index, a tide filter, and composites over 2–3 months in the wet season.
3. Steward wallets without a full node: a hosted Fiber LSP (v0.11) for stewards on a phone.
4. Independent review of the forest method and field checks.

## License

[UPDATE: add a LICENSE file, e.g. MIT]
