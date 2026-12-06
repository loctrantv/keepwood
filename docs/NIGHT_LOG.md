# Nhật ký chạy tự động (đêm 06/12/2026)

Mỗi lần chạy theo lịch sẽ làm bước đầu tiên chưa xong, rồi ghi kết quả vào đây.

## Trạng thái server (192.168.1.201, thư mục /www/wwwroot/keepwood)

- 3 node `fnn` v0.10.1 trên CKB testnet: funder (RPC 8227 / P2P 8228), hub (8237/8238), steward (8247/8248). RPC chỉ nghe trên 127.0.0.1.
- Chạy bằng `scripts/fiber/nodes.sh start|stop|status`. Kiểm tra bằng `python3 scripts/fiber/fiber.py info|channels`.
- Khoá ví nằm trong `fiber/<node>/ckb/key`, mật khẩu mã hoá khoá nằm trong `.env.fiber`. Cả hai đều chỉ ở trên server và không đưa vào git.
- Cổng 8000, 8001, 8080 đã có dịch vụ khác dùng. Go API và worker của Keepwood sẽ dùng cổng khác.

| Node | Địa chỉ CKB testnet |
|---|---|
| funder | ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqt9rrnsdhk0hmm47erju08g759rdxzpnesgglc9x |
| hub | ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqv9zfy9ju64hzzzgu844p7k36cpmcp7rpqu3x8t5 |
| steward | ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfqu5yuu0xtu5fasf83vcaafaxqwe233xs3llyh2 |

## Các bước

- [x] 1. Cài `fnn`, tạo khoá, chạy 3 node (02:51)
- [x] 2. Kết nối P2P: funder ↔ hub ↔ steward (02:58)
- [x] 3. Gửi yêu cầu faucet, mỗi ví 10.000 CKB (claim 708457–708459, 03:15)
- [x] 4. Chờ tiền về ví, rồi mở kênh funder→hub và hub→steward (mỗi kênh 1.000 CKB) (03:16)
- [x] 5. Chờ cả 2 kênh `ChannelReady` (03:38)
- [x] 6. Thử hold invoice: settle (giải phóng tiền) và cancel (hoàn tiền). Ghi lại có huỷ được khi invoice ở trạng thái `Received` hay không
- [x] 7. Viết báo cáo Ngày 1 vào mục Kết quả bên dưới (04:38)
- [x] 8. Dựng khung worker Python (FastAPI, `/health`, `/analyze`), viết hàm tìm ảnh Sentinel‑2, Landsat và Sentinel‑1 trên Planetary Computer cho một khu thử. Chỉ chạy thử ở local, chưa chốt khu kiểm chứng

## Kết quả

### Báo cáo Ngày 1 (04:38): đã đạt mục tiêu

**Mục tiêu Ngày 1 trong PLAN.md:** "Thanh toán chạy được giữa 2 node, có log 1 lần settle và 1 lần huỷ hoặc hoàn tiền." → **Đã đạt**, và làm được trên 3 node, có định tuyến qua hub.

| Hạng mục | Kết quả |
|---|---|
| 3 node `fnn` v0.10.1 trên CKB testnet | Chạy liên tục từ 02:51, chưa phải khởi động lại |
| Kênh funder→hub, hub→steward | Cả 2 `ChannelReady`, mỗi kênh 1.000 CKB |
| Hold invoice → settle | Steward nhận 5 CKB, hub thu phí 0,005 CKB |
| Hold invoice → cancel khi đang `Received` | Huỷ được, 3 CKB về lại funder ngay |
| Tài nguyên server | Dữ liệu node chiếm 230 MB đĩa. RAM còn trống khoảng 2,6 GB, giống lúc trước khi chạy |

Số dư on-chain lúc 04:38 (ngoài kênh): funder 9.000, hub 8.900, steward 9.900 CKB.

**Những điều học được, áp dụng cho backend Go:**
1. Không mở nhiều kênh song song từ cùng một ví. Phải chờ giao dịch trước được xác nhận (xem bước 4).
2. `cancel_invoice` dùng được cho hoàn tiền tức thì. Không cần dựa vào hết hạn TLC.
3. `node_info.addresses` trả về rỗng khi không công bố địa chỉ public. Kết nối nội bộ phải lấy peer ID từ log (đã xử lý trong `fiber.py`).
4. RPC CKB testnet `testnet.ckbapp.dev` chặn User-Agent mặc định của Python (lỗi 403). Client nào gọi tới nó cũng phải đặt User-Agent riêng.
5. Mỗi kênh 1.000 CKB thì khoảng 100 CKB bị giữ làm dự trữ. Số dư khả dụng chỉ khoảng 900 CKB.

**Việc tiếp theo (Ngày 2 theo PLAN.md):** worker vệ tinh. Bước 8 trong danh sách trên sẽ dựng khung.

**Bạn cần xem khi dậy:**
- Các node đang chạy bằng `nohup`, nên **server khởi động lại thì node không tự chạy lại**. Nếu muốn tự chạy lại cần tạo service systemd, việc này cần `sudo` nên để bạn quyết định.
- Mật khẩu SSH nên đổi sau hackathon.

### 03:13–03:16, bước 4: mở kênh

- `fiber.py info`: tiền faucet đã về, mỗi ví 10.000 CKB.
- `fiber.py open 1000`: mở 2 kênh cùng lúc.
  - hub→steward thành công, channel `0x92bfed1a…0dbb`, `ChannelReady` lúc 03:14:36.
  - funder→hub thất bại, trạng thái `Closed / FUNDING_ABORTED`. Log của hub báo `Failed to fund channel: capacity not enough: need more capacity, value=100.0`.
  - Nguyên nhân: faucet gửi cho mỗi ví đúng 1 cell. Cell của hub đang bị giao dịch mở kênh hub→steward dùng, nên khi funder mở kênh, hub không còn cell nào để tự động góp phần của mình (khoảng 100 CKB).
  - Cách xử lý: chờ kênh hub→steward `ChannelReady` (có cell tiền thừa), rồi mở lại funder→hub. Thành công, channel `0xb0ddc982…6921`, đang ở `AwaitingTxSignatures` / `AwaitingChannelReady`.
- Bài học cho code backend: **không mở nhiều kênh song song từ cùng một ví**. Phải chờ giao dịch trước được xác nhận, hoặc chia ví thành nhiều cell trước.
- Số dư trong kênh 1.000 CKB hiển thị `local 900`: khoảng 100 CKB bị giữ làm dự trữ và phí của kênh.

### 03:38, bước 5: kênh sẵn sàng

- `nodes.sh status`: 3 node vẫn chạy, cùng các pid như lúc khởi động.
- `fiber.py channels`: cả 2 kênh đều `ChannelReady`.
  - funder→hub `0xb0ddc982…6921`: funder 900 CKB, hub 0.
  - hub→steward `0x92bfed1a…0dbb`: hub 900 CKB, steward 0.
- Tuyến funder→hub→steward đã có thanh khoản một chiều, đủ để thử hold invoice ở bước 6.

### 04:13, bước 6: thử hold invoice. Cả hai trường hợp đều chạy đúng

Steward tạo invoice với `payment_hash = sha256(preimage)`, `hash_algorithm: sha256`, `final_expiry_delta` 16 giờ. Funder trả qua hub.

**Settle (rừng còn, giải phóng tiền), `fiber.py hold settle 5`:**
- payment_hash `0xb14b05b0…18f3`.
- Sau khi funder trả, invoice ở trạng thái `Received`: tiền đã tới steward nhưng bị khoá.
- Gọi `settle_invoice` với preimage → invoice `Paid`, payment `Success`.
- Số dư: funder 900 → 894,995; steward 0 → 5; hub thu **0,005 CKB phí định tuyến** (0,1%).

**Cancel (mất rừng hoặc có mây, hoàn tiền), `fiber.py hold cancel 3`:**
- payment_hash `0xe6fb3978…fd1c`.
- Invoice `Received`, gọi `cancel_invoice` → **`Cancelled`**; payment phía funder `Failed`.
- Số dư không đổi: **3 CKB quay về funder ngay lập tức**.

**Kết luận cho thiết kế:**
- Tài liệu RPC ghi `cancel_invoice` "chỉ khi `Open`", nhưng **thực tế v0.10.1 huỷ được cả khi ở `Received`**, tức là đang giữ TLC. Không phải chờ hết hạn 16 giờ để hoàn tiền.
- Luồng "Keepwood chỉ giữ chìa khoá" chạy được end-to-end trên CKB testnet.
- Phí định tuyến của hub hoạt động. Đây có thể là một cách thu phí nền tảng như ghi ở mục 12 của bài nộp.
- Lưu ý (bước 6): hiện tại `cancel_invoice` được gọi trên node của steward. Trong demo mình chạy node này. Khi chạy thật, nếu steward không chịu huỷ thì tiền vẫn tự quay về khi TLC hết hạn.

### 05:13–05:25, bước 8: khung worker Python

File mới trong `worker/`:
- `app/main.py`: FastAPI với `GET /health`, `POST /search` (nhận AOI và khoảng ngày, trả danh sách ảnh của 3 nguồn), `POST /analyze` (hiện trả 501, chưa làm).
- `app/stac_search.py`: tìm ảnh trên Planetary Computer. Chỉ lấy metadata, chưa ký URL. Kết quả sắp xếp theo thời gian rồi theo ID để lần chạy nào cũng ra cùng thứ tự.
- `samples/test_aoi.geojson`: ô khoảng 2×2 km ở Pará, Brazil, **chỉ để thử tìm kiếm, chưa phải khu kiểm chứng**.
- `requirements.txt`, `pyproject.toml`. Venv local ở `worker/.venv`, đã có trong .gitignore.

Lệnh chạy thử ở local: `python -m app.stac_search samples/test_aoi.geojson 2026-09-01 2026-11-30`

| Nguồn | Số ảnh trong 3 tháng | Ghi chú |
|---|---|---|
| sentinel-2-l2a | 20 | Có cả S2A, S2B, S2C. Độ che phủ mây từ 5% đến 49% |
| landsat-c2-l2 | 9 | Landsat 8 và 9, path/row 227/065 |
| sentinel-1-rtc | 7 | Vệ tinh Sentinel-1D, chu kỳ khoảng 12 ngày, quỹ đạo descending |

Kết luận: cả 3 nguồn đều có dữ liệu cho vùng Amazon, gần nhất tới cuối tháng 11/2026. Sentinel‑1 chỉ có khoảng 2–3 ảnh mỗi tháng, đủ để làm dự phòng theo kỳ hàng tháng.

Vấn đề phát sinh:
- Cài editable (`pip install -e .`) lỗi vì `pyproject.toml` chưa khai báo build system. Đã chuyển sang cài bằng `requirements.txt`, vì worker chạy như service, không cần đóng gói.
- **Máy Windows của bạn có cấu hình pip trỏ tới thêm kho `pypi.ngc.nvidia.com`, nhưng kho này không phân giải được DNS**, làm pip thử lại nhiều lần và chậm hẳn (cả lệnh mất hơn 6 phút). Không ảnh hưởng tới kết quả. Nếu không còn dùng kho này thì bạn có thể bỏ nó khỏi cấu hình pip (`pip config list` để xem).
- Worker chưa được đưa lên server, theo đúng phạm vi của bước này.

**Tất cả 8 bước trong đêm đã xong.** Các lượt chạy theo lịch còn lại sẽ không làm gì thêm.

## Sáng 06/12: backend Go, worker /analyze, systemd

- **systemd** (đã được phép dùng sudo): `keepwood-fnn@{funder,hub,steward}`, `keepwood-worker` (127.0.0.1:8791), `keepwood-api` (:8790). Tất cả `enable`, tự chạy lại sau khi reboot. Cài bằng `sudo scripts/install-systemd.sh [fnn|api|worker|all]`. Kênh và dữ liệu node giữ nguyên khi chuyển từ nohup.
- **Worker `/analyze`**: Sentinel‑2 (NDVI, mask SCL) so với cùng kỳ năm trước, Sentinel‑1 VH làm dự phòng khi có mây, Landsat 2015 làm lịch sử. Phân tích khu bất kỳ ≤ 60 km². Ngưỡng và 2 khu đặt sẵn: [CONTROL_PARCELS.md](CONTROL_PARCELS.md).
- **Backend Go** (`backend/`): chi + SQLite + ckb-sdk-go/v2 + client Fiber. API: [API.md](API.md). Binary build trên server, vì ckb-sdk-go cần CGO.
- **Ví anchor** riêng (khoá ở `data/anchor.key` trên server): `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqd0t0zugcwtm7arz5n4ml0g4hks4zrpqucmwrzar`, 10.000 CKB từ faucet.

### Kiểm thử end-to-end qua API (kỳ 15/08–30/09/2026)

| Kỳ | Khu | Kết quả | Tx anchor | Tiền |
|---|---|---|---|---|
| `pd_cbf51d67cb81` | tapajos-intact | `verified_intact`, 0,0 ha | `0xc9052580…3515` | **settled**, steward +5 CKB |
| `pd_53f4aa0648bb` | altamira-loss | `needs_review`, 297 ha | `0x80f38040…30af` | **refunded**, 3 CKB về funder |

- Thời gian cả luồng: khoảng 1 phút mỗi kỳ (phân tích 20–60 giây, chờ tx anchor commit khoảng 20–30 giây).
- `/verify` đọc tx trên chain: `match: true`, `committed`. Output data là `0x4b574431` + hash.
- Phân tích cùng khu, cùng kỳ chạy 2 lần cho cùng hash.

Việc tiếp theo: frontend React (bản đồ, vẽ khu, timeline, nhật ký thanh toán, Verify bằng CCC), rồi tính sẵn khoảng 12 kỳ cho 2 khu.
