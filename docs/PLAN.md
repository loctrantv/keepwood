# Keepwood: kế hoạch thực hiện

Cập nhật lần cuối: 2026-12-06. Yêu cầu của cuộc thi xem ở [HACKATHON.md](HACKATHON.md).

## 1. Quyết định đã chốt

| # | Quyết định | Ghi chú |
|---|---|---|
| D1 | **CKB testnet công khai (Pudge)** thay cho devnet nội bộ | Giám khảo mở được giao dịch anchor trên explorer, không cần tự deploy contract Fiber |
| D2 | **Go** (API + điều phối CKB/Fiber), **Python** (worker vệ tinh), **React** (frontend) | Bỏ Vue như trong bản nháp cũ |
| D3 | Ưu tiên SDK chính thức của CKB | Go: `ckb-sdk-go/v2`. React: CCC (`@ckb-ccc/core`) |
| D4 | Chạy trên **VPS riêng** | `fnn`, API và worker trên VPS. Frontend public |
| D5 | Giảm phạm vi | Không PostGIS, không tạo carbon credit. Chỉ hiện carbon ước tính (IPCC Tier 1) và định vị net-zero là "đóng góp", không bù trừ (08/12). Kết quả vệ tinh tính sẵn rồi phát lại theo kỳ |
| D6 | **3 nguồn ảnh vệ tinh:** Sentinel‑2 (chính), Landsat (baseline nhiều năm), Sentinel‑1 (radar dự phòng khi có mây) | Dùng chung một kho là Planetary Computer. Làm Sentinel‑1 sau khi luồng chính chạy xong (xem mục 4a) |
| D7 | **SQLite** cho Go API | Chỉ 1 tiến trình ghi, dữ liệu nhỏ. Bật WAL, lưu file trên volume của VPS. Khi chạy nhiều instance thì chuyển sang Postgres |

## 2. Thông tin kỹ thuật đã kiểm tra (2026-12-06)

| Thành phần | Phiên bản | Ghi chú |
|---|---|---|
| Fiber `fnn` | **v0.10.1** (stable, 13/11/2026) | Đã có v0.11.0-rc2 nhưng là bản RC nên chưa dùng. Chốt v0.10.1 |
| `ckb-sdk-go` | v2.4.0 | SDK Go chính thức, dùng để tạo tx anchor |
| CCC | release 20/11/2026 | SDK JS/TS chính thức mà CKB DevRel đang giới thiệu |
| Fiber SDK cho Go | Chưa thấy bản chính thức | Tự viết client JSON-RPC mỏng, cố định theo RPC của v0.10.1 |

RPC Fiber v0.10.1 liên quan (theo `crates/fiber-lib/src/rpc/README.md`):

- `new_invoice`:
  - truyền `payment_hash` mà **không** truyền `payment_preimage` thì sẽ tạo **hold invoice**,
  - `final_expiry_delta` tối thiểu **16 giờ**, tối đa **14 ngày**,
  - có `udt_type_script` để nhận stablecoin UDT.
- `settle_invoice(payment_hash, payment_preimage)`
- `cancel_invoice(payment_hash)`: tài liệu ghi chỉ huỷ được khi `Open`, nhưng **thử thực tế ngày 06/12 trên v0.10.1 huỷ được cả khi `Received`** (TLC đang bị giữ), và tiền về lại funder ngay (xem [NIGHT_LOG.md](NIGHT_LOG.md), bước 6).
- `send_payment`: có `custom_records` (map u32 → bytes). Dùng để gắn hash của Evidence Bundle vào thanh toán.
- `open_channel`, `connect_peer`, `list_channels`, `get_payment`, `get_invoice`

## 3. Thiết kế luồng thanh toán (đề xuất, xác nhận sau test Ngày 1)

**Ý chính: Keepwood không giữ tiền, chỉ giữ "bí mật" (preimage) dùng để mở khoá thanh toán.**

```
Funder node ──► Keepwood hub node ──► Steward node
                (routing, thu phí)     (hold invoice, hash do Keepwood cấp)
```

1. Đến kỳ xác minh, Keepwood sinh `preimage`, tính `payment_hash = H(preimage)` và lưu preimage.
2. Steward node tạo **hold invoice** với `payment_hash` đó, số tiền bằng khoản chi của kỳ.
3. Funder node trả invoice. Tiền đi qua hub tới steward và bị **giữ lại** dưới dạng TLC, chưa ai lấy được.
4. Worker phân tích ảnh vệ tinh, tạo Evidence Bundle, rồi Go ghi SHA‑256 của bundle lên CKB testnet.
5. Kết quả:
   - `Verified Intact`: Keepwood đưa preimage cho steward node qua `settle_invoice`, steward nhận tiền.
   - `Needs Review` hoặc `Cloud Gap`: gọi `cancel_invoice`, nếu không được thì để TLC hết hạn. Tiền tự quay về funder.
6. Phí nền tảng: phí định tuyến trên hub node, hoặc một thanh toán phí riêng.

Giới hạn cần ghi rõ:
- Hold invoice giữ tiền tối đa 14 ngày, nên funder chỉ trả **khi kỳ xác minh bắt đầu**, không khoá trước cả hợp đồng nhiều tháng.
- Bản production sẽ dùng escrow L1 bằng Cell Script.
- Trong demo, cả 3 node chạy trên VPS của Keepwood (custodial demo setup).

> Lưu ý: luồng này khác với mục 13 trong [../project.md](../project.md) (ở đó nền tảng giữ tiền). Khi nộp bản cuối phải cập nhật mục 13 và 14 cho khớp.

## 4. Kiến trúc

```
React (Vite, MapLibre, CCC) ──HTTPS──► Go API (chi, SQLite) ──► Python worker (FastAPI, nội bộ)
          │                              │                        └─► STAC Planetary Computer (S2, Landsat, S1)
          │                              ├─► CKB testnet RPC (ckb-sdk-go/v2): anchor hash
          │                              └─► fnn-funder / fnn-hub / fnn-steward (RPC 127.0.0.1:8227..)
          └─► CKB testnet RPC (CCC): trình duyệt tự đọc tx anchor để "Verify Independently"
```

- **Go**: `chi`, `ckb-sdk-go/v2`, SQLite (`modernc.org/sqlite`, viết bằng Go thuần, không cần CGO), client JSON-RPC Fiber tự viết.
- **Python**: `fastapi`, `pystac-client`, `rasterio`, `numpy`, `shapely`. Cố định tên collection STAC để kết quả lặp lại được.
- **Dữ liệu vệ tinh**: xem mục 4a.
- **React**: Vite + TypeScript, `maplibre-gl`, `@ckb-ccc/core`. Màn hình Verify đọc tx trực tiếp từ CKB testnet, **không phụ thuộc backend**, nên chứng minh được việc kiểm chứng độc lập.
- **Bảo mật**: RPC `fnn` chỉ bind `127.0.0.1`, chỉ mở cổng P2P 8228. Key và `.env` không commit.

## 4a. Nguồn ảnh vệ tinh (đã kiểm tra 2026-12-06)

Kho ảnh dùng chung: **Microsoft Planetary Computer** STAC `https://planetarycomputer.microsoft.com/api/stac/v1`. Asset phải ký URL qua package `planetary-computer` (miễn phí). Earth Search không phù hợp: Sentinel‑1 GRD ở đó là kho requester‑pays (người tải phải trả phí).

| Nguồn | Collection | Độ phân giải | Vai trò | Cách xử lý |
|---|---|---|---|---|
| Sentinel‑2 | `sentinel-2-l2a` | 10 m, 5 ngày | Nguồn chính mỗi kỳ | NDVI, mask mây bằng lớp SCL |
| Landsat 8/9 | `landsat-c2-l2` | 30 m, có dữ liệu từ 1982 | **Baseline nhiều năm** trước khi có Sentinel‑2 (trước 2017) | NDVI, mask mây bằng các bit của `qa_pixel` |
| Sentinel‑1 | `sentinel-1-rtc` (CC‑BY‑4.0) | 10 m, radar xuyên mây | **Dự phòng khi kỳ đó bị mây** | So backscatter VH (dB) với baseline. Giảm mạnh nghĩa là có dấu hiệu mất rừng |

Luật phân loại sau khi gộp các nguồn:
1. Sentinel‑2 đủ pixel sạch (ví dụ ≥ 60%): xét NDVI, ra `Verified Intact` hoặc `Needs Review`.
2. Sentinel‑2 không đủ pixel sạch nhưng có ảnh Sentinel‑1 trong kỳ: VH ổn định thì `Verified Intact (radar)`, VH giảm vượt ngưỡng thì `Needs Review`.
3. Không có nguồn nào đủ dữ liệu: `Cloud Gap`.

Evidence Bundle lưu `collection` cùng item ID của **từng** nguồn, không lưu URL đã ký vì token hết hạn và làm hash không lặp lại được.

Rủi ro: Sentinel‑1 đòi hỏi chọn ngưỡng và lọc nhiễu speckle (dùng median theo thời gian). Nếu đến 13/12 chưa ổn thì bỏ phần radar, quay lại luật "không đủ ảnh Sentinel‑2 thì `Cloud Gap`".

## 5. Cấu trúc repo (mục tiêu)

```
keepwood/
├── docs/                 HACKATHON.md, PLAN.md
├── backend/              Go API (cmd/api, internal/{ckb,fiber,worker,store,http})
├── worker/               Python FastAPI (stac, analyze, bundle)
├── frontend/             React + Vite
├── infra/fiber/          config.yml cho funder/hub/steward (testnet)
├── scripts/              setup_fiber_testnet.sh, verify_bundle.py, seed_parcels.py
├── docker-compose.yml
└── README.md             README thật, viết lại, không dùng bản nháp trong readme.md
```

## 6. Kế hoạch theo ngày

| Ngày | Việc | Xong khi |
|---|---|---|
| **6–7/12** | Lấy CKB từ faucet cho 3 ví. Cài `fnn` v0.10.1 (testnet) trên VPS. Kết nối peer và mở kênh funder→hub→steward. Test thủ công hold invoice: tạo, trả, settle; tạo, trả, cancel (hoặc chờ hết hạn); thử `custom_records` | Có log 1 lần settle và 1 lần huỷ hoặc hoàn tiền |
| **7–8/12** | Worker: chọn 2 khu kiểm chứng (1 rừng nguyên vẹn, 1 khu mất rừng có ghi nhận). Viết `/analyze` (STAC Planetary Computer, Sentinel‑2 với mask SCL, baseline Landsat, NDVI, phân 3 trạng thái). Đóng gói bundle với JSON chuẩn hoá và SHA‑256. Tính sẵn khoảng 12 kỳ | Chạy lại ra đúng hash |
| **12–13/12** (làm song song với UI) | Thêm Sentinel‑1 RTC làm dự phòng khi có mây. Tính lại các kỳ bị mây. **Hạn chót 13/12**, chưa xong thì bỏ | Có ít nhất 1 kỳ mây được xử lý bằng radar |
| **9–10/12** | Go API: thỏa thuận, kỳ, gọi worker, anchor hash lên CKB testnet, điều phối Fiber (hold invoice, settle/cancel) | Toàn bộ luồng chạy được bằng curl, có tx hash thật trên explorer |
| **11–13/12** | React: Live Demo không cần đăng ký, bản đồ, timeline độ phủ tán, nhãn trạng thái, nhật ký thanh toán, Verify Independently bằng CCC | Click hết luồng của funder và steward |
| **14/12** | `scripts/verify_bundle.py`. Xử lý lỗi (mây, node mất kết nối, thanh toán thất bại) | Chạy verify trên máy khác vẫn khớp |
| **15–16/12** | Deploy lên VPS bằng docker compose và HTTPS. Viết README thật. Chạy thử từ bản clone sạch | Có URL công khai |
| **17/12** | Quay video 3–4 phút. Viết lại các mục nộp bằng giọng của mình. Cập nhật bảng Working / Mocked | Có video và text nộp |
| **18/12** | Nộp quest cuối **trước 12:00 UTC**. Claim hỗ trợ chi phí AI | Đã nộp |

**Mốc tạm dừng 16/12:** nếu Fiber trên VPS vẫn chưa ổn định thì chạy Fiber local và quay video. Giao diện công khai vẫn chạy chế độ replay và ghi rõ đó là mock.

## 7. Việc cần làm ngoài code

- [ ] Tìm thêm ít nhất 1 thành viên (đối tác hoặc lâm nghiệp). Liên quan giải Best Team và hỗ trợ sau hackathon.
- [ ] Kiểm tra lại số liệu có mốc 10–11/2026 trong project.md (GCF Mexico, TFFF, Mongabay).
- [ ] Mục §10 và §14 trong project.md đang ghi như đã làm xong. Phải làm cho đúng, hoặc viết lại cho mềm hơn ở bản nộp cuối.
- [ ] Viết lại toàn bộ text nộp bằng giọng của mình, bỏ các đoạn chat tiếng Việt trong project.md và readme.md.
- [ ] Chia sẻ repo private cho giám khảo.

## 8. Mock / giới hạn dự kiến khai báo

- Kết quả vệ tinh được **tính sẵn từ dữ liệu thật** cho 2 khu, phát lại theo kỳ nén thời gian.
- Cả 3 node Fiber chạy trên VPS của Keepwood (custodial demo setup). Chỉ dùng CKB testnet, không có tiền thật.
- Mỗi kỳ trả bằng CKB hoặc stablecoin testnet (SUSD, hoặc RUSD), qua kênh Fiber cùng loại tài sản.
- Ngưỡng radar Sentinel‑1 là ngưỡng đơn giản, chưa được chuyên gia hiệu chỉnh.
- Carbon (tCO2e) là ước tính bằng hệ số mặc định IPCC Tier 1 (300 t sinh khối/ha, R 0,37, CF 0,47, khoảng 708 tCO2e/ha), không đo tại chỗ, không phải tín chỉ.
