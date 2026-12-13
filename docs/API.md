# Keepwood API (Go, cổng 8790)

Base: `http://<server>:8790`. CORS theo `KW_CORS_ORIGINS`. Các lệnh POST giới hạn 6 lần / 10 phút / IP.

| Method | Path | Mô tả |
|---|---|---|
| GET | `/health` | Kiểm tra sống |
| GET | `/api/status` | 3 node Fiber, kênh và số dư theo tài sản (`asset`, `local`, `remote`), `assets` (CKB/SUSD/RUSD, `route_ready` khi cả tuyến funder → hub → steward có kênh sẵn sàng), ví anchor, worker |
| GET | `/api/jobs` | Danh sách tiến trình phân tích / kỳ thanh toán đang chạy, chờ chạy và vừa hoàn thành (trong 15 phút), gồm `pct`, `stage`, `message`, `elapsed_s` và mảng `steps` từng bước đọc ảnh vệ tinh |
| GET | `/api/admin/verify` | Kiểm tra `X-Admin-Token` (dùng bởi trang quản trị ẩn `/#manage`) |
| GET | `/api/parcels` | Danh sách khu (preset trước, kèm `geometry`, số lượt kiểm/kỳ và kết quả mới nhất) |
| POST | `/api/parcels` | `{name, note?, source?, geometry}` GeoJSON Polygon/MultiPolygon/Feature, 1–12.000 ha |
| GET | `/api/parcels/{id}` | Một khu |
| PATCH | `/api/parcels/{id}` | Cần `X-Admin-Token`. Cập nhật `{name?, note?, geometry?}` |
| DELETE | `/api/parcels/{id}` | Cần `X-Admin-Token`. Xoá khu cùng lịch sử kiểm/kỳ (từ chối nếu còn escrow đang hoạt động hoặc kỳ đang chạy) |
| POST | `/api/parcels/{id}/reset` | Cần `X-Admin-Token`. Xoá toàn bộ kết quả kiểm, kỳ thanh toán và `data/loss` của khu để phân tích lại từ đầu |
| GET/POST | `/api/parcels/{id}/analyses` | Danh sách / chạy phân tích `{start, end, anchor}` (≤ 120 ngày). Trả 202, job chạy nền |
| GET | `/api/analyses/{id}` | Kết quả + `bundle` + `overlay` (PNG NDVI và vùng mất rừng, `bounds` [w,s,e,n]) + `progress` (tiến trình xử lý trực tiếp theo từng cảnh vệ tinh khi đang chạy hoặc vừa xong) |
| GET | `/api/analyses/{id}/bundle` | Đúng các byte đã hash: `sha256(body) == bundle_sha256` |
| POST | `/api/analyses/{id}/anchor` | Ghi hash lên CKB testnet nếu chưa ghi |
| GET | `/api/analyses/{id}/verify` | Server đọc tx trên chain và so hash (frontend sẽ tự làm lại bằng CCC) |
| GET/POST | `/api/parcels/{id}/periods` | Danh sách / chạy kỳ thanh toán `{start, end, asset, amount, steward, steward_pubkey}`: `asset` là `CKB` (mặc định, ≤ 50) `SUSD` hoặc `RUSD` (≤ 5). `steward` là `keepwood` (mặc định) hoặc `own_node`, khi đó `steward_pubkey` là pubkey nén (66 hex) của node Fiber của steward. `amount_ckb` cũ vẫn nhận |
| GET | `/api/periods/{id}` | Trạng thái, nhật ký sự kiện, phân tích và `progress` (tiến trình xử lý trực tiếp). `preimage` hiện khi đã `settled`, hoặc khi `own_node` và `released` |
| POST | `/api/periods/{id}/invoice` | `{invoice}`: node của steward (chế độ `own_node`) nộp hold invoice nó tạo cho `payment_hash` của kỳ. Keepwood kiểm payee = `steward_pubkey`, số tiền, tài sản, currency `Fibt`, hash sha256, rồi funder trả |
| GET | `/api/parcels/{id}/escrows`, `/api/escrows` | Danh sách escrow ngân sách nhiều tháng |
| POST | `/api/parcels/{id}/escrows` | Cần `X-Admin-Token`. `{months, tranche_ckb, deadline, payout_to?}`: khoá `months × (tranche + 0,001) + 0,001` CKB từ ví funder vào multisig 2-of-2, `deadline` RFC3339 |
| GET | `/api/escrows/{id}` | Trạng thái, số dư, số phần đã nhả, sự kiện |
| GET | `/api/escrows/{id}/refund-tx` | Giao dịch hoàn tiền đã ký đủ 2 chữ ký (JSON CKB), có `since` là số block tuyệt đối (`deadline_block`). Funder giữ file này và tự gửi được: `ckbtool broadcast -tx file.json` |
| POST | `/api/escrows/{id}/refund` | Gửi giao dịch hoàn tiền; bị từ chối trước block `deadline_block` (block ước tính tại `deadline`; chain cũng từ chối: `Immature`) |

Thống kê: `GET /api/stats` trả một bản tổng hợp cho trang Impact (`/#impact`), cache 10 giây: số khu, diện tích và rừng nền; số kỳ theo kết quả; tiền đã trả và hoàn theo tài sản; nguồn bằng chứng (Sentinel-2, radar Sentinel-1, không có dữ liệu); số bundle đã anchor; carbon ước tính; thời gian từ lúc anchor đến lúc trả và từ lúc khoá tiền đến lúc đóng kỳ (trung vị, p90, lấy từ nhật ký sự kiện); escrow; bảng theo tháng; ma trận khu × tháng; 8 anchor mới nhất.

Phân trang: `GET /api/parcels/{id}/periods`, `GET /api/parcels/{id}/analyses` và `GET /api/periods` nhận `?limit=1..100&offset=0`, trả `{items, total, limit, offset}`, mới nhất trước (theo ngày bắt đầu kỳ). Không có `limit` thì trả mảng đầy đủ, cũ nhất trước, như trước đây (`/api/periods` giới hạn 200 dòng).

Trạng thái kỳ: `created → invoice_created → funds_held → analyzing → analyzed → anchored → settled | refunded` (hoặc `failed`).
Chế độ `own_node`: `created → awaiting_invoice → invoice_created → funds_held → … → anchored → released → settled` hoặc `→ withheld → refunded`.

Trạng thái escrow: `funding → active → empty | refunded` (hoặc `failed`). Mỗi kỳ `settled` của khu nhả một phần (`tranche`) tới `payout_to` (mặc định ví L1 của node funder), phần còn lại sang một cell multisig mới kèm giao dịch hoàn tiền ký lại.

Anchor: 1 output cell của ví anchor, data = `"KWD1"` (4 byte) + SHA‑256 bundle (32 byte).
