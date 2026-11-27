---
name: mermaid-diagrams
description: Vẽ sơ đồ bằng Mermaid đúng cú pháp, dễ đọc để review (flowchart, sequence, state, ERD). Dùng khi BA viết spec-diagram.md hoặc Leader viết db-diagram.md, system-design.md.
---

# Skill: Sơ đồ Mermaid dễ review

App AI Dev Team hiển thị trực tiếp các khối ```mermaid trong file .md, nên sơ đồ phải **đúng cú pháp**.
Sai một ký tự là cả sơ đồ không hiện.

## Cấu trúc mỗi sơ đồ
```
## <Số>. <Tên sơ đồ>
<1–2 câu: sơ đồ này cho người review thấy điều gì>

```mermaid
...
```
**Liên kết spec:** FR-01, AC-02, ...
```

## Quy tắc cú pháp (bắt buộc)
- Mọi nhãn có tiếng Việt, dấu cách hoặc ký tự đặc biệt `( ) [ ] { } : ; , / # & < >` thì **đặt trong ngoặc kép**:
  `A["Đăng nhập (email)"]`, `A -->|"Hợp lệ"| B`.
- ID node chỉ dùng chữ không dấu, số, `_` (vd `dang_nhap`, `B2`). Không dùng `end`, `graph`, `subgraph` làm ID.
- Mỗi khối mermaid chỉ có **một** sơ đồ. Không để dòng trống ở đầu khối.
- `flowchart TD` (trên xuống) cho luồng, `flowchart LR` cho sơ đồ tổng quan rộng.
- `stateDiagram-v2`: trạng thái viết không dấu (`DaDuyet`), nhãn hiển thị đặt bằng `state "Đã duyệt" as DaDuyet`.
- `sequenceDiagram`: khai báo `participant FE as "Giao diện"` trước khi dùng.
- `erDiagram`: tên bảng và cột không dấu (snake_case). Cột theo dạng `kieu ten_cot PK/FK/UK "ghi chú"`.
  Quan hệ: `users ||--o{ orders : "đặt"`. Ký hiệu: `||` đúng 1, `|o` 0 hoặc 1, `}o` 0 hoặc nhiều, `}|` 1 hoặc nhiều.
- Không quá ~25 node mỗi sơ đồ. Lớn hơn thì tách thành nhiều sơ đồ nhỏ theo nhóm chức năng.
- Dùng `subgraph "Tên nhóm"` để gom các bước cùng màn hình hoặc cùng vai trò.

## Mẫu nhanh
```mermaid
flowchart TD
  start(["Bắt đầu"]) --> form["Nhập email + mật khẩu"]
  form --> check{"Thông tin hợp lệ?"}
  check -->|"Có"| home["Vào trang chủ"]
  check -->|"Không"| err["Báo lỗi cạnh ô nhập"] --> form
```

```mermaid
erDiagram
  users ||--o{ orders : "đặt"
  users {
    bigint id PK
    varchar email UK "duy nhất"
    varchar password_hash
  }
  orders {
    bigint id PK
    bigint user_id FK
    decimal total "VND"
  }
```

## Tự kiểm tra trước khi xong
- Mọi node được nối (không có node lạc). Mọi nhánh quyết định đều có lối ra.
- Tên trong sơ đồ khớp với spec, db-design và api-contract.
- Đọc lại từng dòng theo quy tắc ngoặc kép ở trên.
