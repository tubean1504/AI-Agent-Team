---
name: database-design
description: Thiết kế database từ spec (thực thể, ERD, bảng, cột, kiểu, ràng buộc, index, migration, seed). Dùng khi Leader viết db-design.md.
---

# Skill: Thiết kế database

Mục tiêu: từ mục "Dữ liệu & rule nghiệp vụ" trong `spec.md`, tạo `db-design.md` để Backend dựng database đúng ngay lần đầu.

## Quy trình
1. **Trích thực thể và thuộc tính** từ spec (danh từ trong FR và rule nghiệp vụ). Dự án đã có DB thì đọc
   schema/migration hiện có và **mở rộng**, không phá vỡ.
2. **Xác định quan hệ** (1-1, 1-n, n-n → bảng trung gian) và **chuẩn hoá đến 3NF**. Chỉ phi chuẩn hoá khi
   có lý do hiệu năng rõ ràng, và phải ghi lý do.
3. **Chọn kiểu dữ liệu** chính xác (độ dài chuỗi, DECIMAL cho tiền, timestamp UTC, boolean).
4. **Ràng buộc**: PK, FK (ON DELETE/UPDATE), NOT NULL, UNIQUE, CHECK, giá trị mặc định.
5. **Index** theo truy vấn thực tế (lọc, sắp xếp, tìm kiếm, FK). Ghi truy vấn mà index phục vụ.
6. **Quy ước chung**: `id`, `created_at`, `updated_at`; xoá mềm (`deleted_at`) nếu spec cần khôi phục.
7. **Kiểm tra lại** với từng AC: dữ liệu cần cho AC có đủ không, ràng buộc có thực thi được rule không.
8. **Vẽ `db-diagram.md`** (sơ đồ quan hệ để review) theo skill `mermaid-diagrams`: ERD đầy đủ + bảng giải thích quan hệ.
   ERD trong db-diagram.md và bảng trong db-design.md phải khớp nhau 100% (tên bảng, cột, quan hệ).

## Mẫu db-design.md
```
# Database Design: <tính năng>
## 1. Hệ quản trị & lý do (theo dự án; mặc định MySQL 8, utf8mb4, chạy bằng Docker khi deploy)
## 2. ERD (mermaid erDiagram)
## 3. Danh sách bảng
### <tên_bảng> — <mô tả>
| Cột | Kiểu | Null | Mặc định | Ràng buộc | Mô tả |
|---|---|---|---|---|---|
Index: <tên_index>(<cột>) — phục vụ truy vấn ...
## 4. Quan hệ & hành vi xoá (bảng: quan hệ | kiểu | ON DELETE)
## 5. Rule nghiệp vụ ở tầng DB (UNIQUE, CHECK) ↔ rule ở tầng service
## 6. Truy vấn chính (SQL mẫu cho danh sách/tìm kiếm/phân trang)
## 7. Migration (thứ tự tạo bảng, tên file migration đề xuất)
## 8. Seed data mẫu (đủ để test main case)
## 9. Bảng ánh xạ field API ↔ cột DB (nếu khác tên)
```

## Nguyên tắc
- Tên bảng/cột: snake_case, tiếng Anh, bảng số nhiều (`products`, `order_items`).
- Không lưu mật khẩu thô (hash), không lưu dữ liệu nhạy cảm không cần thiết.
