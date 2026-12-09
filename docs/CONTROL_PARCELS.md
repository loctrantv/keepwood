# Khu kiểm chứng và hiệu chỉnh thuật toán

Ba khu được seed vào DB mỗi lần API khởi động (`backend/internal/presets`). Người dùng có thể vẽ thêm khu trên giao diện (`POST /api/parcels`, tối đa 12.000 ha) và phân tích kỳ bất kỳ từ 2018.

| ID | Vị trí | Diện tích | Ranh giới gốc | Kỳ vọng |
|---|---|---|---|---|
| `can-gio-mangrove` | Khu dự trữ sinh quyển rừng ngập mặn Cần Giờ, TP.HCM | 6.384 ha | OSM relation 15678007 (7.972 ha) | Còn rừng |
| `xuan-thuy-mangrove` | Vườn quốc gia Xuân Thủy (khu Ramsar), đồng bằng sông Hồng | 1.191 ha | OSM relation 7128004 (6.974 ha) | Còn rừng |
| `altamira-loss` | Altamira, Pará, Brazil | 1.172 ha | Khung quanh cảnh báo INPE DETER 26204 (`DESMATAMENTO_CR`, 3,28 km², 05/08/2026) | Cần xem lại từ giữa 2026 |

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
- Cần Giờ bị gắn cờ 4/12 kỳ, đều vào mùa mưa và mùa triều cường (tháng 9–12):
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

## Thuật toán hiện tại: `keepwood-v5` (09/12/2026)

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

Các trường hợp dùng để hiệu chỉnh (bảng diện tích theo từng cấu hình nằm trong script calibration):
- Tapajós: tháng 1, 3, 4, 6/2026, các tháng mùa mưa và mây;
- Altamira: tháng 1, 2, 3, 5, 11/2026, và 15/08–30/09/2026 (có DETER đối chiếu).

Giới hạn:
- **Ít dữ liệu hiệu chỉnh:** ngưỡng chỉ được hiệu chỉnh trên 2 khu, chưa có chuyên gia hay số liệu thực địa xác nhận.
- **Bỏ sót suy thoái rừng:** thay đổi rải rác dưới 5 ha và dưới 2% được coi là nhiễu. Ví dụ Altamira tháng 5 có 10,6 ha thay đổi rải rác. Cách này có thể bỏ sót suy thoái hoặc khai thác chọn lọc trước khi rừng bị chặt trắng.
