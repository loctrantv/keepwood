# Khu kiểm chứng đặt sẵn (06/12/2026)

Hai khu này được seed vào DB mỗi lần API khởi động (`backend/internal/presets`). Người dùng có thể vẽ thêm khu trên giao diện (`POST /api/parcels`, tối đa 6.000 ha) và chạy phân tích cho kỳ bất kỳ từ 2018.

| ID | Vị trí | Diện tích | Nguồn đối chiếu | Kết quả kỳ 15/08–30/09/2026 |
|---|---|---|---|---|
| `tapajos-intact` | FLONA Tapajós, Pará (-55.05..-55.02, -3.37..-3.34) | 1.113 ha | Rừng quốc gia được bảo vệ, xa đường và sông | `verified_intact`, mất 0,0 ha, 100% pixel sạch |
| `altamira-loss` | Altamira, Pará (khung bao cảnh báo, nới ~300 m) | 1.429 ha | INPE DETER 26204, `DESMATAMENTO_CR`, 3,28 km², ngày 05/08/2026 | `needs_review`, mất 297 ha (DETER ghi 328 ha) |

## Hiệu chỉnh ngưỡng (`keepwood-ndvi-2`)

Baseline là cùng khoảng ngày năm trước (15/08–30/09/2025). Composite median từ tối đa 6 ảnh Sentinel‑2 ít mây nhất, mask mây bằng SCL.

| Quy tắc thử | Altamira | Tapajós |
|---|---|---|
| NDVI hiện tại < 0,5 (bản 1) | 30 ha | 0 ha |
| Baseline ≥ 0,75 và NDVI giảm ≥ 0,15 | 436 ha | 0 ha |
| **Baseline ≥ 0,75 và NDVI giảm ≥ 0,20 (chốt)** | **297 ha** | **0 ha** |
| Baseline ≥ 0,75 và NDVI giảm ≥ 0,25 | 172 ha | 0 ha |

Bản 1 đo thiếu vì rừng mới chặt còn sinh khối khô, NDVI chưa xuống dưới 0,5. Ngưỡng giảm 0,20 cho kết quả gần với DETER nhất. Chỉ hiệu chỉnh trên 2 khu, nên ghi rõ là ngưỡng demo khi nộp bài.

Phân tích lặp lại 2 lần cho cùng hash `acb8eb01…c970` (Tapajós).
