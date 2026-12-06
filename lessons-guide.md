# Hướng dẫn: Bài học sau khi sửa bug

> File này do công cụ AI Dev Team tạo và cập nhật. Đừng sửa: bản gốc là `lessons-guide.md` trong thư mục công cụ.
> Backend và Frontend BẮT BUỘC làm theo ở mỗi bước sửa bug.

Mục tiêu: **một loại lỗi chỉ được phép làm khổ đội một lần.** Lỗi đã gặp thì lần sau nhận ra ngay, sửa đúng cách đã biết,
và quét luôn những chỗ khác đang mắc cùng lỗi trước khi Tester tìm ra.

Bài học nằm ở `docs/lessons/` (thư mục gốc dự án, dùng chung mọi tính năng):
- Backend: `docs/lessons/BE-001.json`, `BE-002.json`... · Frontend: `docs/lessons/FE-001.json`...
- Chỉ tạo/sửa file có tiền tố của mình. Đọc bài học của bên kia thì được (lỗi contract hay xảy ra ở cả hai phía).
- `docs/lessons/lessons.md` và file hướng dẫn này do công cụ tự sinh, **không sửa**.

## Bước 1: TRƯỚC khi sửa (cho từng bug được giao)
1. **Đối chiếu với bài học đã có.** Công cụ đưa bản tóm tắt vào nhiệm vụ (lỗi lặp nhiều ở trên). So `actual`, `rootCause`
   của bug với "Dấu hiệu" và "Từ khoá" của từng bài học. Nghi giống thì mở file `docs/lessons/<id>.json` đọc đầy đủ.
   - Giống: áp dụng "Cách sửa đúng" đã ghi, đừng mò lại từ đầu. Bug này là **lỗi lặp lại**.
   - Không giống bài nào: sửa bình thường.
2. **Rà code tìm chỗ bị lỗi tương tự** (bắt buộc, kể cả khi không giống bài học nào):
   - Từ nguyên nhân gốc, rút ra "mẫu lỗi" có thể tìm được: tên hàm/biến, cách gọi API, đoạn code giống nhau, thiếu bước nào (thiếu validate, thiếu `await`, thiếu xử lý lỗi, quên phân quyền, sai múi giờ...).
   - Dùng Grep trong **code của bạn** (`backend/` hoặc `frontend/`) theo mẫu đó.
   - Chỗ nào cùng lỗi: sửa luôn, thêm test nếu được, ghi vào `fixNote` và đánh giá ảnh hưởng (`impact.changed`).
   - Không sửa code của bên kia: thấy bên kia cũng mắc thì ghi rõ trong `sameIssueElsewhere` để Leader biết.

## Bước 2: SAU khi sửa
### A. Tạo hoặc cập nhật bài học
- **Lỗi lặp lại** (giống bài học đã có): cập nhật file bài học đó: tăng `occurrences`, thêm `"<tính năng>/BUG-xxx"` vào `bugs`,
  bổ sung dấu hiệu, từ khoá, file mới gặp; viết lại `prevention` chặt hơn vì cách phòng cũ chưa đủ.
- **Lỗi mới có thể lặp lại** (sai cách dùng thư viện, quên một bước, hiểu sai contract, lỗi dữ liệu biên...): tạo bài học mới, id tiếp theo theo số đã có.
- **Không rút được gì** (gõ nhầm một chữ, lỗi chỉ có một lần do môi trường...): không tạo, ghi lý do ở `note`.

Mẫu file `docs/lessons/BE-003.json`:
```json
{
  "id": "BE-003",
  "owner": "backend",
  "title": "Không validate kiểu số ở query phân trang",
  "pattern": "Gọi ?page=abc hoặc ?page=-1 trả 500 thay vì 400; lỗi SQL 'OFFSET must not be negative'",
  "rootCause": "Lấy req.query.page dùng thẳng, không parse và kiểm tra trước khi đưa vào SQL",
  "fix": "Dùng hàm parsePaging() chung trong backend/src/lib/validate.js: parse số nguyên, giới hạn 1..1000, sai thì trả 400 VALIDATION_ERROR",
  "prevention": "Mọi tham số query/body dạng số đi qua validate chung; mỗi endpoint danh sách có test page=abc và page=-1",
  "keywords": ["req.query.page", "limit", "offset", "parseInt", "500"],
  "files": ["backend/src/routes/products.js", "backend/src/routes/orders.js"],
  "bugs": ["2026-11-27-shop/BUG-002", "2026-12-01-order/BUG-005"],
  "occurrences": 2,
  "createdAt": "2026-11-27",
  "updatedAt": "2026-12-01"
}
```
Viết để **người khác đọc hiểu không cần ngữ cảnh**: dấu hiệu cụ thể (thông báo lỗi, mã HTTP), cách sửa cụ thể (file, hàm), cách phòng làm được ngay.
Một bài học là một **loại** lỗi, không phải một bug: đừng tạo bài học trùng ý với bài đã có, hãy cập nhật bài cũ.

### B. Điền `lessonCheck` vào từng file `bugs/BUG-xxx.json` đã sửa
```json
"lessonCheck": {
  "similar": ["BE-003"],
  "action": "updated",
  "lesson": "BE-003",
  "sameIssueElsewhere": "Grep 'req.query.page' và 'req.query.limit' trong backend/src/routes: sửa thêm orders.js và users.js (dùng parsePaging), thêm test; không còn chỗ nào khác",
  "note": ""
}
```
- `similar`: id các bài học giống bug này (không có thì `[]`).
- `action`: `updated` (cập nhật bài cũ) · `created` (tạo bài mới) · `none` (không rút bài học, **bắt buộc** ghi `note`).
  Có `similar` thì không được `none`: lỗi lặp lại phải cập nhật bài học.
- `lesson`: id bài học đã tạo/cập nhật; file bài học đó phải có `"<tính năng>/BUG-xxx"` trong `bugs`.
- `sameIssueElsewhere`: đã tìm gì, ở đâu, sửa thêm chỗ nào, hoặc "không còn chỗ nào khác". Không được bỏ trống.

Công cụ kiểm tra phần này sau bước fix; thiếu hoặc sai thì bước bị trả lại cho bạn.

## Nguyên tắc
- Trung thực: không chắc là lỗi lặp lại thì vẫn ghi id vào `similar` và giải thích ở `note`; đừng giấu để khỏi cập nhật.
- Ngắn, cụ thể, có thể làm theo. Không chép lại cả bug vào bài học.
- Bài học lặp từ 2 lần được công cụ nhắc lại cho bạn ngay ở bước **xây dựng** tính năng sau: viết `prevention` sao cho đọc là làm đúng được.
