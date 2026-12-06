---
name: api-testing
description: Kiểm thử tự động cho API, webhook, thư viện và CLI (không có giao diện) - viết test case, chạy request thật, đối chiếu api-contract, ghi báo cáo và bug kèm bằng chứng.
---

# Kiểm thử API / webhook / thư viện / CLI

## 1. Chuẩn bị
- Đọc `api-contract.md` (endpoint, request, response, mã lỗi) và các `handoff-*.md` (cách chạy server, cổng, tài khoản mẫu, biến môi trường).
- Kiểm tra công cụ có trên máy trước khi dùng (Windows `where node`, macOS/Linux `command -v node`). Không tự cài phần mềm hệ thống.
- Chạy server ở chế độ nền, chờ `/health` (hoặc endpoint đơn giản nhất) trả 200, **tắt server khi xong**.

## 2. Chọn cách tự động hoá (ưu tiên framework dự án đang dùng)
| Stack | Cách test |
|---|---|
| Node | `node --test` + `fetch` có sẵn (Node 18+), hoặc `supertest` nếu dự án đã có |
| Python | `pytest` + `httpx`/`requests` |
| PHP/Laravel | Feature test (`php artisan test`) |
| Go | `net/http/httptest`, `go test` |
| Rust | test tích hợp với `reqwest` hoặc `axum::Router` + `tower::ServiceExt` |
| CLI | chạy lệnh thật bằng child process, kiểm tra stdout/stderr và **mã thoát** |
| Thư viện | gọi hàm công khai với dữ liệu mẫu và dữ liệu biên |
Đặt test tự động trong thư mục test của dự án (vd `tests/api/`), có script chạy một lần rồi thoát.

## 3. Mỗi endpoint cần kiểm
- Happy path: status, body đúng schema trong api-contract (kiểu, trường bắt buộc), header `Content-Type`.
- Validate: thiếu trường, sai kiểu, chuỗi rỗng, quá dài, số âm/0/rất lớn, định dạng sai (email, ngày).
- Xác thực/phân quyền: không token → 401, token sai/hết hạn → 401, sai quyền → 403, truy cập dữ liệu của người khác → 403/404.
- Không tồn tại → 404; trùng → 409 (nếu contract có); định dạng lỗi chung đúng contract.
- Danh sách: phân trang (trang đầu/cuối/vượt), sắp xếp, lọc, danh sách rỗng.
- Idempotency: gửi lặp cùng request (đặc biệt webhook, thanh toán) không tạo bản ghi trùng.
- Bảo mật cơ bản: không lộ stack trace, mật khẩu, token trong response; chống SQL injection/XSS ở trường text.

## 4. Báo cáo
`test-report.md`: bảng TC → kết quả (pass/fail/blocked), lệnh chạy lại toàn bộ, bằng chứng (request + response rút gọn) cho TC fail.
Mỗi TC fail → một `bugs/BUG-xxx.json` theo mẫu trong CLAUDE.md, trường bằng chứng ghi request/response hoặc lệnh + output.
