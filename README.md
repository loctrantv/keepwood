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

## Forest check (keepwood-v5)

- Sentinel-2 L2A median NDVI on a 10 m grid, against the same dates one year earlier. Cloud and shadow masked by SCL with a 3 px buffer, thin haze masked by blue reflectance.
- Loss pixel: baseline NDVI >= 0.75 and a drop >= 0.20. Needs review if one patch >= 5 ha or loss >= 2% of baseline forest.
- If Sentinel-2 is under 60% clean: Sentinel-1 RTC, per-pixel VH drop >= 3 dB, same patch rule.
- Landsat 2015 as long-term history. Carbon estimate: 708.3 tCO2e/ha (IPCC 2006 Tier 1, tropical rain forest).

Calibration notes and control parcels: [docs/CONTROL_PARCELS.md](docs/CONTROL_PARCELS.md).

## Control parcels

| Parcel | Boundary | Expected |
|---|---|---|
| Can Gio mangroves, Vietnam | OSM biosphere reserve, trimmed to dry-season forest (6,384 ha) | Verified intact |
| Xuan Thuy mangroves, Vietnam | OSM national park (Ramsar), trimmed to the mangrove belt (1,191 ha) | Verified intact |
| Altamira clearing, Brazil | Forest around INPE DETER alert 26204, 2025 forest cover (1,172 ha) | Needs review from mid 2026 |

Users can also draw their own parcel (up to 12,000 ha) and analyze any period from 2018.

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
  internal/ckb       anchor and verify on CKB testnet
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

- All three Fiber nodes run on one server (custodial demo setup).
- Testnet CKB and testnet SUSD only (SUSD is a community test token with no mainnet value). A Fiber hold lasts at most 14 days, so each period is paid when it starts; multi-month budgets would need an L1 escrow.
- Thresholds were tuned on the control parcels only and have not been reviewed by remote-sensing practitioners. Boundaries are approximate.

## Next

1. CKB L1 escrow for multi-month budgets.
2. Radar and optical threshold review with remote-sensing practitioners.
3. Wallets controlled by cooperatives and NGOs.
4. Independent review of the forest method and field checks.

## License

[UPDATE: add a LICENSE file, e.g. MIT]
