# Deploy

## Đang chạy trên VPS (từ 06/12)

| Service | Cổng | Ghi chú |
|---|---|---|
| `keepwood-fnn@funder/hub/steward` | RPC 8227/8237/8247 (127.0.0.1), P2P 8228/8238/8248 | Không restart khi deploy |
| `keepwood-worker` | 127.0.0.1:8791 | Python FastAPI |
| `keepwood-api` | 0.0.0.0:8790, ufw chỉ cho `192.168.1.0/24` | Go, đọc `.env.api` (`KW_ADDR`) |

## Cập nhật code

```bash
cd /www/wwwroot/keepwood
bash scripts/deploy.sh        # git pull (nếu là repo git), build Go, pip, restart api + worker, kiểm tra
```

Chuyển thư mục server sang git một lần (các file bị .gitignore như `fiber/`, `data/`, `bin/`, `.env.*` giữ nguyên):

```bash
cd /www/wwwroot/keepwood
git init -b main && git remote add origin <repo-url>
git fetch origin && git reset --hard origin/main
```

## Domain cho API

Proxy nằm trên một máy khác trong LAN, trỏ tới `http://192.168.1.201:8790`.

1. Tạo site `api.<domain>`, bật SSL.
2. Dùng [infra/nginx/keepwood-api.conf](../infra/nginx/keepwood-api.conf), đổi `proxy_pass` thành `http://192.168.1.201:8790`. Proxy phải **ghi đè** `X-Real-IP` và `X-Forwarded-For` bằng IP client, vì giới hạn yêu cầu của API dựa vào hai header này.
3. Muốn chặt hơn: chỉ cho IP máy proxy, `sudo ufw allow from <ip-proxy> to any port 8790 proto tcp`, rồi xoá rule `192.168.1.0/24`.
4. Sửa `.env.api`: `KW_CORS_ORIGINS=https://<tên>.pages.dev,https://<domain frontend>` rồi `sudo systemctl restart keepwood-api`.
5. Kiểm tra: `curl https://api.<domain>/api/status`.

## Frontend (Cloudflare Workers & Pages)

Dùng Workers với static assets: [frontend/wrangler.jsonc](../frontend/wrangler.jsonc) phục vụ thư mục `dist` theo kiểu SPA. Header bảo mật và cache ở `frontend/public/_headers`.

Cách 1: dashboard (Workers & Pages → Create → Import a repository):

| Mục | Giá trị |
|---|---|
| Root directory | `frontend` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` (mặc định) |
| Build variables | `VITE_API_URL=https://api.<domain>`, `NODE_VERSION=20` |

Cách 2: từ máy local:

```bash
cd frontend
npx wrangler login
VITE_API_URL=https://api.<domain> npm run deploy
```

`VITE_API_URL` được nhúng lúc build, nên đổi thì phải build lại. Thiếu biến này thì build báo lỗi luôn. URL của Worker (`https://keepwood.<account>.workers.dev` hoặc custom domain) phải có trong `KW_CORS_ORIGINS` của API.

## Kênh stablecoin (SUSD, RUSD)

Mỗi kỳ có thể trả bằng CKB hoặc stablecoin testnet. Cả hai token dùng 8 chữ số thập phân.
- **SUSD** (Sapa USD): token cộng đồng, được dev log Fiber ngày 09/12 giới thiệu. Faucet: https://susd.truthixify.dev/. Mỗi địa chỉ nhận 500 SUSD, kèm CKB cho cell, tối đa 1 lần mỗi 12 giờ. Đây là token mặc định của demo.
- **RUSD** (Stable++): có sẵn trong whitelist mặc định của fnn, nhưng faucet hay lỗi.

1. Whitelist: `python3 scripts/fiber/add_susd.py` thêm SUSD vào `config.yml` của 3 node (giữ bản `.bak-susd`). Sau đó `bash scripts/fiber/nodes.sh restart`.
2. Lấy token cho **funder** và **hub**. Lấy địa chỉ bằng `python3 scripts/fiber/fiber.py info`. SUSD: dán địa chỉ vào faucet, hoặc gọi:
   ```bash
   curl -X POST https://susd.truthixify.dev/api/faucet/drip -H 'Content-Type: application/json' -d '{"address":"ckt1..."}'
   ```
3. Mở kênh: `python3 scripts/fiber/fiber.py open-udt SUSD 200`. Lệnh này mở 2 kênh funder → hub và hub → steward, mỗi kênh 200 SUSD. Mỗi bên kênh cần thêm khoảng 185 CKB.
4. Chờ `ChannelReady`: `python3 scripts/fiber/fiber.py channels`. Nếu một node đang mở 2 kênh cùng lúc, node có thể báo `capacity not enough` rồi tự thử lại.
5. Thử: `python3 scripts/fiber/fiber.py hold settle 1 SUSD`, rồi `hold cancel 1 SUSD`.
6. `/api/status` trả `assets[].route_ready = true` cho SUSD. Giao diện khi đó cho chọn SUSD khi chạy kỳ thanh toán.

Seed lịch sử bằng SUSD: `scripts/seed_periods.sh 2026 1 11 0.5 SUSD`.
