# Keepwood API (Go, cổng 8790)

Base: `http://<server>:8790`. CORS theo `KW_CORS_ORIGINS`. Các lệnh POST giới hạn 6 lần / 10 phút / IP.

| Method | Path | Mô tả |
|---|---|---|
| GET | `/health` | Kiểm tra sống |
| GET | `/api/status` | 3 node Fiber, kênh và số dư theo tài sản (`asset`, `local`, `remote`), `assets` (CKB/SUSD/RUSD, `route_ready` khi cả tuyến funder → hub → steward có kênh sẵn sàng), ví anchor, worker |
| GET | `/api/parcels` | Danh sách khu (preset trước, kèm `geometry`) |
| POST | `/api/parcels` | `{name, geometry}` GeoJSON Polygon/MultiPolygon/Feature, 1–12.000 ha |
| GET | `/api/parcels/{id}` | Một khu |
| GET/POST | `/api/parcels/{id}/analyses` | Danh sách / chạy phân tích `{start, end, anchor}` (≤ 120 ngày). Trả 202, job chạy nền |
| GET | `/api/analyses/{id}` | Kết quả + `bundle` + `overlay` (PNG NDVI và vùng mất rừng, `bounds` [w,s,e,n]) |
| GET | `/api/analyses/{id}/bundle` | Đúng các byte đã hash: `sha256(body) == bundle_sha256` |
| POST | `/api/analyses/{id}/anchor` | Ghi hash lên CKB testnet nếu chưa ghi |
| GET | `/api/analyses/{id}/verify` | Server đọc tx trên chain và so hash (frontend sẽ tự làm lại bằng CCC) |
| GET/POST | `/api/parcels/{id}/periods` | Danh sách / chạy kỳ thanh toán `{start, end, asset, amount}`: `asset` là `CKB` (mặc định, ≤ 50) `SUSD` hoặc `RUSD` (≤ 5). `amount_ckb` cũ vẫn nhận |
| GET | `/api/periods/{id}` | Trạng thái, nhật ký sự kiện, phân tích. `preimage` chỉ hiện khi đã `settled` |

Trạng thái kỳ: `created → invoice_created → funds_held → analyzing → analyzed → anchored → settled | refunded` (hoặc `failed`).

Anchor: 1 output cell của ví anchor, data = `"KWD1"` (4 byte) + SHA‑256 bundle (32 byte).
