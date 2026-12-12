# Keepwood

Pay for forests that stay standing.

Keepwood is a results-based forest payment prototype on CKB and Fiber Network. A funder commits a payment for a forest parcel each period. Free satellite data checks whether the forest is still there. The payment goes to the forest steward only if it is; otherwise the funder gets it back. The hash of every evidence file is written to CKB before money moves, so anyone can check the decision.

Built for the CKBoost "Show Me the Use Case: Fiber Network" hackathon. Everything runs on CKB testnet. Results are for reference only and have not been validated against field data. Carbon figures are IPCC Tier 1 estimates, not carbon credits.

Live demo: [UPDATE: URL]

## How a payout period works

1. Keepwood makes a secret and gives the steward its hash.
2. The steward node issues a Fiber hold invoice locked to that hash, in CKB or a testnet stablecoin (SUSD; RUSD is also supported).
3. The funder pays through the hub (funder -> hub -> steward). The money is now locked in the channels; the steward cannot claim it yet.
4. The worker analyzes the parcel for the period and returns an Evidence Bundle (canonical JSON).
5. Keepwood writes `KWD1 + sha256(bundle)` into a CKB testnet cell.
6. Verified intact: Keepwood releases the secret and the steward settles the invoice.
   Needs review or no usable data: the invoice is cancelled and the funder is refunded.

Keepwood never holds the money. It only decides whether to release the secret, and that decision is public on CKB.

### Steward on its own node

A cooperative or NGO can run its own Fiber node instead of using Keepwood's. The period is created with the steward node's public key; the steward node issues the hold invoice for Keepwood's hash and posts it to the API. Keepwood checks that the invoice is signed by that node and matches the amount, asset and hash, then pays it. If the forest is verified Keepwood publishes the secret and the steward node settles the invoice itself; if not, the secret is withheld and the funder's payment returns. Keepwood never touches the steward's keys or funds. Daemon: `scripts/fiber/coop_steward.py`.

### Multi-month budget escrow (CKB L1)

A Fiber hold lasts at most 14 days, so a funder who commits for many months locks the budget on CKB L1 instead:

- The budget sits in a 2-of-2 multisig cell (funder + Keepwood, standard `secp256k1_blake160_multisig_all` script, no custom contract).
- Each time a month is verified and paid, both keys sign a release of one tranche to the funder's Fiber wallet to fund the next payout; the rest goes back into a new multisig cell.
- For every escrow cell both keys pre-sign a refund to the funder whose input carries an absolute block-number `since` (the block expected at the deadline). The chain rejects it before that block and accepts it after, so the funder can recover unused budget without Keepwood, and cannot pull it back early. (The standard multisig lock only accepts a block-number `since` here; a timestamp `since` fails with script error -23.)
- Months that fail verification release nothing; their tranche returns to the funder at the deadline.

## Forest check (keepwood-v7)

- Sentinel-2 L2A median NDVI on a 10 m grid, against the same dates one year earlier. Cloud and shadow masked by SCL with a 3 px buffer, thin haze masked by blue reflectance.
- Tiles from the same day count as one observation; a pixel needs 2 clean dates when 2 or more exist, so a single cloudy or flooded scene cannot fake a loss.
- Loss pixel: baseline NDVI >= 0.75 and a drop >= 0.20. Needs review if one patch >= 5 ha or loss >= 2% of baseline forest.
- If Sentinel-2 is under 60% clean: Sentinel-1 RTC, per-pixel VH drop >= 3 dB, same patch rule. Radar is compared only inside known forest: the baseline Sentinel-2 forest, or if the baseline was cloudy, the forest seen in the previous 365 days.
- Loss memory (v7): pixels confirmed lost in earlier periods (a refunded period, or flagged in two periods at most 100 days apart) stay out of the forest for every later period. One clearing is refunded once, and greening after it (pasture, crops) is never counted back as forest. Each bundle lists the earlier periods used and a hash of that mask; the map shows it as the LOST layer.
- Landsat 2015 as long-term history. Carbon estimate: 708.3 tCO2e/ha (IPCC 2006 Tier 1, tropical rain forest).

Calibration notes and control parcels: [docs/CONTROL_PARCELS.md](docs/CONTROL_PARCELS.md).

## Control parcels

| Parcel | Boundary | Expected |
|---|---|---|
| Can Gio mangroves, Vietnam | OSM biosphere reserve, trimmed to dry-season forest (6,384 ha) | Verified intact |
| U Minh Thuong peat forest, Vietnam | OSM national park, melaleuca forest on peat ringed by canals and rice fields (7,995 ha) | Verified intact |
| Leuweung Sancang, Indonesia | OSM nature reserve, lowland coastal forest in West Java, sea part removed (2,161 ha) | Verified intact |
| Altamira clearing, Brazil | INPE DETER alert 26215 polygon buffered 450 m and smoothed (889 ha) | Needs review from mid 2026 |

Users can also draw their own parcel (up to 12,000 ha) and analyze any period from 2018.

## Impact page

`/#impact` reads `GET /api/stats` and shows the ledger as a report: the median time from evidence anchored on CKB to the steward being paid over Fiber, area and forest under watch, periods paid and refunded, which sensor carried each decision, a parcel × month outcome matrix (click a cell to open the period), forest loss per month, the L1 escrow tranches, and the latest anchors with explorer links. Every chart has a table view.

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

The browser verifies on its own: it hashes the downloaded bundle and reads the anchor transaction from a public CKB node with CCC, without trusting the Keepwood API.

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
scripts/    deploy.sh, seed_periods.sh, reset_demo.py, fiber/ (node setup, channels, hold-invoice tests)
docs/       API.md, DEPLOY.md, CONTROL_PARCELS.md, PLAN.md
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

- Demo nodes (funder, hub, steward, co-op) run on one server. The co-op node shows the own-node flow but is not yet run by a real cooperative.
- Testnet CKB and testnet SUSD only (SUSD is a community test token with no mainnet value).
- The escrow holds CKB; an SUSD escrow needs xUDT handling in the multisig txs. In the demo both escrow keys sit on the server; in production the funder signs from its own wallet.
- Thresholds were tuned on the control parcels only; the review pack for practitioners is [docs/THRESHOLD_REVIEW.md](docs/THRESHOLD_REVIEW.md). Boundaries are approximate.

## Next

1. Stablecoin (xUDT) escrow and funder signing from a browser wallet (JoyID via CCC).
2. Threshold changes from the practitioner review, mangrove-specific index and tide filter.
3. Co-op wallets without a full node: Fiber hosted LSP (v0.11) for stewards on a phone.
4. Independent review of the forest method and field checks.

## License

[UPDATE: add a LICENSE file, e.g. MIT]
