# Khu kiểm chứng và hiệu chỉnh thuật toán

Bốn khu được seed vào DB mỗi lần API khởi động (`backend/internal/presets`). Người dùng có thể vẽ thêm khu trên giao diện (`POST /api/parcels`, tối đa 12.000 ha) và phân tích kỳ bất kỳ từ 2018.

| ID | Vị trí | Diện tích | Ranh giới gốc | Kỳ vọng |
|---|---|---|---|---|
| `can-gio-mangrove` | Khu dự trữ sinh quyển rừng ngập mặn Cần Giờ, TP.HCM | 6.384 ha | OSM relation 15678007 (7.972 ha) | Còn rừng |
| `u-minh-thuong-peat` | Vườn quốc gia U Minh Thượng, rừng tràm trên đất than bùn, bao quanh bởi kênh và ruộng lúa (đồng bằng sông Cửu Long) | 7.995 ha | OSM relation 7138178 (7.987 ha) | Còn rừng |
| `leuweung-sancang` | Khu bảo tồn Leuweung Sancang, rừng vùng thấp ven biển, Garut, Tây Java, Indonesia | 2.161 ha | OSM relation 21862705 (3.654 ha, gồm cả phần biển) | Còn rừng |
| `altamira-loss` | Altamira, Pará, Brazil | 889 ha | Polygon cảnh báo INPE DETER 26215 nới 450 m, làm mượt (`DESMATAMENTO_CR`, 3,28 km², 05/08/2026) | Cần xem lại từ giữa 2026 |

Chọn khu (11/12/2026): ưu tiên Việt Nam và Indonesia, ranh giới tách biệt rõ trên bản đồ, nhỏ hơn 12.000 ha.
- U Minh Thượng: khối rừng tách biệt giữa ruộng lúa, rừng trên than bùn có nguy cơ cháy. Thử v6: tháng 1/2026 sạch 100%, xác minh còn rừng; tháng 3 và 9 xác minh bằng radar. Điểm yếu: rừng tràm có NDVI thấp, chỉ khoảng 1.000–2.000 ha vượt ngưỡng 0,75 nên phần lớn khu chưa được kiểm.
- Leuweung Sancang: rừng vùng thấp, ít bị ảnh hưởng địa hình. Thử v6: tháng 7/2026 sạch 100%, tháng 1 xác minh bằng radar.
- Không chọn Gunung Merbabu (núi lửa, 5.687 ha): tháng 1/2026 không có ảnh quang học, radar trên sườn dốc báo nhầm 253 ha.
- Không chọn Sebangau, Keo Seima, Tesso Nilo: rộng hơn 12.000 ha, phải cắt bằng khung vuông.
- Xuân Thủy (dải rừng hẹp, khó nhìn) đã bỏ; ranh giới vẫn lưu ở `worker/samples/xuan-thuy-preset.geojson`.

Cách vẽ ranh giới (`worker/tools/forest_outline.py`):
1. Lấy ranh giới khu bảo tồn từ OpenStreetMap qua Nominatim.
2. Ghép ảnh Sentinel‑2 mùa khô (Cần Giờ: 12–3, Xuân Thủy: 10–12, hai năm; Altamira: 6–9/2025, trước đợt chặt).
3. Giữ pixel có NDVI ≥ 0,70, đóng các khe hẹp dưới khoảng 60 m, bỏ mảnh rừng dưới 20 ha, giữ lỗ lớn từ 20 ha (ao, mặt nước).
4. Cắt với ranh giới gốc rồi đơn giản hoá khoảng 20 m.

Đây là ranh giới gần đúng, nên chỉnh lại theo bản đồ chính thức. Cắt theo rừng thật quan trọng với vùng ven biển: bãi bồi và ao nuôi làm tín hiệu radar thay đổi theo mực nước. Với ranh giới vườn quốc gia nguyên bản, Xuân Thủy tháng 6/2026 bị radar báo nhầm 70 ha mất rừng. Với ranh giới đã cắt, kỳ này có 94% pixel quang học sạch và được xác nhận còn rừng.

### Kết quả 2026 (keepwood-v5, 09/12/2026)

✓ trả tiền, ✗ hoàn tiền (cần xem lại). R = quyết định bằng radar Sentinel‑1. Số trong ngoặc = diện tích thay đổi (ha).

| Khu | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 (1–8) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Cần Giờ | ✓ | ✓R | ✓ | ✓ | ✓ | ✓ | ✓R | ✓R | ✗R (73) | ✗ (46) | ✓ | ✗ (29) |
| Xuân Thủy | ✓ | ✓ | ✓R | ✓R | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ (10) | ✓R |
| Altamira | ✓ | ✓R | ✓R | ✓R | ✓ | ✗ (20) | ✗ (55) | ✗ (146) | ✗ (511) | ✗ (534) | ✗R (215) | ✓R |

Nhận xét:
- Altamira đúng như kỳ vọng. Từ tháng 6, diện tích mất tăng dần, khớp với cảnh báo DETER ngày 05/08. Tháng 12 không còn mảng mới, vì rừng đã bị chặt từ trước so với baseline.
- Cần Giờ bị gắn cờ 3/12 kỳ, đều vào mùa mưa và mùa triều cường (tháng 9–12):
  - Tháng 9: kỳ gốc không có ảnh quang học, nên radar so cả khu.
  - Tháng 10: cả hai kỳ chỉ có cảnh sạch 20–69%; có 48 mảng nhỏ, giống viền mây sót.
  - Tháng 12: mảng lớn nhất 5,04 ha, sát ngưỡng.

  Nhiều khả năng đây là báo nhầm, do ngập triều làm NDVI và VH của rừng ngập mặn giảm. Chưa kiểm tra bằng ảnh độ phân giải cao.
- Xuân Thủy tháng 11: ảnh sạch 98%, có một mảng 7,2 ha. Có thể là thay đổi thật ở rìa rừng; cần xem ảnh.

Hướng cải thiện cho rừng ngập mặn (chưa làm):
- Chỉ chọn cảnh lúc triều thấp.
- Dùng chỉ số ít nhạy với nước, ví dụ MVI hoặc NDVI kết hợp SWIR.
- Chỉ gắn cờ khi cùng một mảng xuất hiện ở 2 kỳ liên tiếp.

Khu `tapajos-intact` (ô vuông trong FLONA Tapajós) dùng để hiệu chỉnh v1–v5 và đã được thay bằng hai khu rừng ngập mặn. Mẫu vẫn còn ở `worker/samples/intact_tapajos.geojson`.

Kết quả chỉ để tham khảo, chưa được xác thực bằng dữ liệu thực địa tại khu vực khảo sát.

## Thay đổi trong `keepwood-v8` (12/12/2026)

Câu hỏi xuất phát: một chỗ bị báo mất rừng mà kỳ sau đã xanh lại thì sao? Cây lâu năm không thể mọc lại tán kín sau một tháng, nên đó gần như chắc chắn là báo nhầm.

Kiểm trên dữ liệu thật (trung vị NDVI của các pixel bị báo):

| Khu | Baseline | T9 | T10 (bị báo) | T11 | 1–10/12 |
|---|---|---|---|---|---|
| Leuweung (v6 báo 58,9 ha) | 0,83 | 0,69 | 0,59 | 0,60 | 0,82 |

| Khu | Baseline | T6 (bị báo) | T7 | T8 | T10 |
|---|---|---|---|---|---|
| Altamira (chặt thật, 18,9 ha) | 0,88 | 0,62 | 0,64 | 0,63 | 0,33 |

Leuweung thấp suốt cuối mùa khô rồi về đúng mức baseline khi vào mùa mưa: rụng lá hoặc khô hạn, so với một năm gốc ẩm hơn. Altamira thấp liên tục: chặt thật.

v8 thay đổi:
- Baseline quang học = trung vị cùng mùa của 3 năm trước (`BASELINE_YEARS`), lấy ảnh lần lượt từ từng năm. Leuweung tháng 10: baseline 1 năm báo 58,92 ha, baseline 3 năm báo 0 ha. Altamira tháng 6 vẫn bị báo (11,9 ha khi thử, 16,6 ha khi chạy thật).
- Luật quang học chỉ quyết định khi ít nhất 60% khu so được với baseline (`compared_share`), không chỉ 60% ảnh kỳ này sạch. Altamira tháng 10: baseline 3 năm so được 62% (baseline 1 năm chỉ 9–13%).
- Lịch sử mất rừng: pixel bị báo bằng quang học ở trạng thái chờ. Xác nhận khi 2 lần quan sát sau vẫn chưa phục hồi (hoặc sau 180 ngày). Xếp lại là báo nhầm nếu trong 180 ngày quay về trong khoảng 0,10 NDVI so với baseline. Radar chỉ xác nhận ngay khi chính nó dẫn tới Needs Review. Mất rừng đã xác nhận không bao giờ được tính lại.
- Đã thử và bỏ: dùng radar để xác nhận mất rừng quang học. Thay đổi VH trên các mảng chặt ở Altamira: tháng 6 từ −0,33 đến +0,25 dB, tháng 8–9 khoảng −1,1 dB; rừng nguyên vẹn cùng tháng −0,2 đến −0,6 dB. Cây đổ còn nằm tại chỗ nên VH chưa giảm; dùng radar làm điều kiện sẽ trả tiền cho tháng 6 ở Altamira.

Kết quả chạy lại (Altamira, Leuweung, Cần Giờ; U Minh giữ nguyên vì gắn với budget escrow):

| Khu | v7 | v8 |
|---|---|---|
| Altamira | Trả T1–T5, T11, T12; hoàn T6–T10 (T10: 6,88 ha rải rác, baseline nhiều mây) | Trả T1–T5, T11, T12; hoàn T6–T10. T10: 43,42 ha mất mới, mảng 7,72 ha, baseline so được 62% |
| Leuweung | (v6) hoàn T10, 58,92 ha | Trả cả 12 tháng. Đốm radar tháng 1–2 (5,68 ha, 2,59 ha) được xếp lại là báo nhầm ở tháng 4 |
| Cần Giờ | Trả cả 12 tháng | Trả cả 12 tháng |

Altamira chi tiết (ha mất mới / mảng lớn nhất): T6 16,64 / 7,16; T7 44,81 / 12,35; T8 101,0 / 34,48; T9 256,25 / 218,84; T10 43,42 / 7,72. Đến tháng 12: 461 ha bị loại khỏi phần rừng (75 ha đã xác nhận, 386 ha đang chờ vì các tháng 11–12 nhiều mây chưa có lần quan sát thứ hai).

Toàn hệ thống: 48 kỳ, 43 trả, 5 hoàn vì mất rừng, 0 lỗi. Quang học quyết định 24 kỳ, radar 24 kỳ.

Còn yếu:
- Kỳ bị radar quyết định không ghi nhận "chưa phục hồi" cho pixel đang chờ (mặt nạ radar loại phần đã báo), nên mùa mưa xác nhận chậm.
- Các kỳ trả cho node của steward được xử lý theo thứ tự ngược; một kỳ chạy trước các kỳ trước nó chỉ thấy lịch sử đang có lúc đó.

## Thay đổi trong `keepwood-v7` (12/12/2026)

v7 giữ nguyên mọi ngưỡng của v6, thêm bộ nhớ mất rừng theo từng khu (`worker/app/loss_history.py`):
- Mỗi kỳ lưu mặt nạ mất rừng mới của kỳ đó (`data/loss/<khu>-<hash ranh giới>/`).
- Pixel được xác nhận mất khi kỳ đó bị `needs_review` (đã hoàn tiền), hoặc khi bị phát hiện ở 2 kỳ cách nhau tối đa 100 ngày (`CONFIRM_GAP_DAYS`).
- Pixel đã mất bị loại khỏi rừng gốc và khỏi mặt nạ radar ở mọi kỳ sau. Cỏ, cây vụ mọc xanh lại không được tính là rừng.
- Phần đã mất được dựng lại từ các kỳ kết thúc trước ngày bắt đầu kỳ đang xét. Bundle ghi `prior_loss` (ha, các kỳ đã dùng, hash mặt nạ).

Altamira chạy lại toàn năm 2026 (889 ha):

| Tháng | v6 | v7: mất mới | v7: đã mất trước đó | v7 kết quả |
|---|---|---|---|---|
| 1–4 | Trả (radar) | 0 | 0 | Trả (radar) |
| 5 | Trả, 6,04 ha rải rác | 6,04 | 0 | Trả |
| 6 | Hoàn, 18,89 ha | 18,89 | 0 | Hoàn |
| 7 | Hoàn, 54,49 ha | 44,5 | 18,89 | Hoàn |
| 8 | Hoàn, 146,54 ha | 102,34 | 63,39 | Hoàn |
| 9 | Hoàn, 347,19 ha | 225,76 | 165,73 | Hoàn |
| 10 | Hoàn, 17,9 ha | 6,88 | 391,49 | Hoàn (xem dưới) |
| 11 | Hoàn, 46,35 ha (radar) | 2,16 (radar) | 398,37 | Trả (radar) |
| 1–10/12 | Trả (radar) | 2,38 (radar) | 398,37 | Trả (radar) |

Tổng mất rừng xác nhận 398 ha (cảnh báo DETER 26215: 328 ha). Ở v6 cùng vụ chặt bị tính lại mỗi tháng, tổng cộng dồn trong bảng là 631 ha.

Còn yếu: tháng 10 ảnh kỳ này sạch 63% nhưng kỳ gốc (10/2025) chỉ sạch 13%, nên chỉ so được 79 ha; 6,88 ha thay đổi rải rác (mảng lớn nhất 0,99 ha) thành 14% và vượt ngưỡng 2%. Luật quang học mới chỉ kiểm độ sạch của kỳ hiện tại, chưa kiểm phần so được của kỳ gốc.

## Thay đổi trong `keepwood-v6` (11/12/2026)

v6 giữ nguyên mọi ngưỡng của v5, chỉ đổi cách ghép ảnh và vùng so radar:
- Các tile cùng một ngày chụp được gộp thành một lần quan sát (trước đây mỗi tile tính là một cảnh). Ghép tối đa 6 ngày (`MAX_S2_DATES`), đọc tối đa 12 item.
- Khi kỳ có từ 2 ngày ảnh trở lên, mỗi pixel cần ít nhất 2 ngày sạch (`MIN_OBS`). Một cảnh ngập triều hoặc mây mỏng sót không tự tạo ra mất rừng được.
- Radar chỉ so trong vùng rừng đã biết (`s1.forest_mask` trong bundle): rừng Sentinel‑2 của kỳ gốc nếu kỳ gốc sạch ≥ 60%; nếu không, rừng thấy được trong 365 ngày trước kỳ (`FOREST_MASK_DAYS`); nếu vẫn không có thì cả khu.

Thử trên các kỳ bị gắn cờ ở v5:
- Cần Giờ tháng 9, 10 và 12: chuyển sang `verified_intact_radar`.
- Xuân Thủy tháng 11: vẫn `needs_review` (mảng 6,88 ha).
- Altamira tháng 6: vẫn `needs_review` (mảng 6,97 ha). Tháng 11: `needs_review` bằng radar (67,5 ha).

Bộ tài liệu cho người làm viễn thám rà soát ngưỡng: [THRESHOLD_REVIEW.md](THRESHOLD_REVIEW.md).

## Thuật toán `keepwood-v5` (09/12/2026, nền của v6)

Mỗi kỳ được so với cùng khoảng ngày năm trước, trên lưới 10 m.

1. Sentinel‑2:
   - mỗi cảnh chỉ giữ pixel SCL 4/5/6;
   - nới rộng mask mây và bóng mây thêm 3 pixel;
   - bỏ cảnh có ít hơn 30% pixel sạch;
   - bỏ pixel có B02 ≥ 0,07, tức pixel có mây mỏng mà SCL bỏ sót;
   - ghép tối đa 6 cảnh bằng median.
2. Pixel mất rừng = pixel từng là rừng (NDVI baseline ≥ 0,75) và có NDVI giảm ≥ 0,20. Bỏ các cụm nhỏ hơn 0,25 ha.
3. `needs_review` nếu **có một mảng liền ≥ 5 ha** hoặc **tỷ lệ mất ≥ 2%** diện tích rừng baseline. Mốc 5 ha nằm giữa đơn vị bản đồ nhỏ nhất của DETER (3 ha) và PRODES (6,25 ha).
4. Nếu Sentinel‑2 có dưới 60% pixel sạch:
   - dùng Sentinel‑1, lấy median VH (dB) theo từng pixel trong kỳ;
   - pixel giảm ≥ 3 dB tính là mất rừng;
   - áp dụng cùng luật mảng và tỷ lệ như bước 3.
5. Carbon (tham khảo): diện tích × 708,3 tCO2e/ha, theo hệ số mặc định IPCC 2006 Tier 1 cho rừng mưa nhiệt đới Nam Mỹ (300 t sinh khối khô/ha, R 0,37, CF 0,47). Thay đổi dưới ngưỡng phát hiện được tính là 0.

## Lịch sử hiệu chỉnh

| Phiên bản | Thay đổi | Lý do |
|---|---|---|
| ndvi‑1 | NDVI hiện tại < 0,5 | Đo thiếu ở Altamira (30 ha so với 328 ha của DETER) |
| ndvi‑2 | NDVI giảm ≥ 0,20 so với baseline | Altamira 297 ha. Nhưng Tapajós tháng 1/2026 bị báo **217 ha mất rừng giả**, vì mây mỏng mùa mưa mà SCL không bắt |
| ndvi‑3 | Nới mask mây, ngưỡng mây mỏng B02, lọc đốm nhỏ | Tapajós tháng 1 còn 3,6 ha. Nhưng **Altamira tháng 11 (mây) vẫn được trả tiền**, vì radar so trung vị cả khu nên chỉ giảm 1,2 dB |
| v4 | Radar theo pixel. Luật mảng liền ≥ 3 ha | Altamira tháng 11 bị radar bắt 265 ha. Tapajós tháng 4 (6 ha rải rác, mảng lớn nhất 2,2 ha) được trả đúng. Nhưng Tapajós tháng 1 có một mảng 3,56 ha nên vẫn bị cờ |
| v5 | Ngưỡng mảng 5 ha | Tapajós tháng 1 được trả. Altamira tháng 6 (mảng 8 ha) vẫn bị cờ |
| v6 | Gộp tile cùng ngày, mỗi pixel cần 2 ngày sạch, radar chỉ so trong vùng rừng đã biết | Cần Giờ tháng 9, 10, 12 hết báo nhầm. Altamira và Xuân Thủy tháng 11 vẫn bị cờ |
| v7 | Bộ nhớ mất rừng: pixel đã mất bị loại khỏi rừng ở các kỳ sau, không tính hồi phục | Altamira: một vụ chặt chỉ hoàn tiền một lần (398 ha thay vì cộng dồn 631 ha); tháng 11 được trả vì không có mất mới |
| v8 | Baseline 3 năm, cần 60% so được với baseline, pixel bị báo chờ xác nhận và được xếp lại nếu về mức baseline | Leuweung tháng 10 hết báo nhầm (58,9 ha → 0). Altamira tháng 10 có baseline so được, 43,4 ha mất mới |

Các trường hợp dùng để hiệu chỉnh (bảng diện tích theo từng cấu hình nằm trong script calibration):
- Tapajós: tháng 1, 3, 4, 6/2026, các tháng mùa mưa và mây;
- Altamira: tháng 1, 2, 3, 5, 11/2026, và 15/08–30/09/2026 (có DETER đối chiếu).

Giới hạn:
- **Ít dữ liệu hiệu chỉnh:** ngưỡng chỉ được hiệu chỉnh trên 2 khu, chưa có chuyên gia hay số liệu thực địa xác nhận.
- **Bỏ sót suy thoái rừng:** thay đổi rải rác dưới 5 ha và dưới 2% được coi là nhiễu. Ví dụ Altamira tháng 5 có 10,6 ha thay đổi rải rác. Cách này có thể bỏ sót suy thoái hoặc khai thác chọn lọc trước khi rừng bị chặt trắng.
