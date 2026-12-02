---
name: system-design
description: Thiết kế kiến trúc hệ thống từ spec (thành phần, tech stack, cấu trúc thư mục, luồng dữ liệu, bảo mật, phi chức năng). Dùng khi Leader viết system-design.md.
---

# Skill: Thiết kế hệ thống

Mục tiêu: từ `spec.md`, tạo `system-design.md` đủ rõ để Backend và Frontend code độc lập mà vẫn ghép được với nhau.

## Quy trình
1. **Đọc spec và codebase**: liệt kê FR, AC, yêu cầu phi chức năng; xem dự án đã có stack, cấu trúc, quy ước gì.
   Nếu đã có thì **giữ nguyên** stack và quy ước.
   Backend Laravel hoặc Rust: thiết kế theo quy ước trong skill `laravel-backend` / `rust-backend` (Backend sẽ dùng các skill này).
   Chỉ chọn stack mà máy có công cụ (Windows: `where php`; macOS/Linux: `command -v php`, tương tự composer, cargo), hoặc ghi rõ phần mềm cần cài.
2. **Chọn kiến trúc phù hợp quy mô** (đừng over-engineer): mặc định là monolith tách lớp
   (controller → service → repository) + SPA. Chỉ tách service hoặc dùng queue/cache khi spec thật sự cần.
3. **Xác định thành phần và trách nhiệm**, cùng luồng dữ liệu cho các use case chính.
4. **Thiết kế các mối quan tâm xuyên suốt**: xác thực/phân quyền, validate, xử lý lỗi, logging, cấu hình (.env), bảo mật.
5. **Kiểm tra lại**: mỗi FR/AC đều có thành phần đảm nhận; không có thành phần thừa.

## Mẫu system-design.md
```
# System Design: <tính năng>
## 1. Tóm tắt & phạm vi (liên kết FR trong spec)
## 2. Kiến trúc tổng quan
   - Sơ đồ (mermaid flowchart): Browser → Frontend → Backend API → Database (+ dịch vụ ngoài nếu có)
   - Lý do chọn kiến trúc (1–3 câu)
## 3. Tech stack (ngôn ngữ, framework, thư viện chính + phiên bản; lý do nếu chọn mới)
## 4. Cấu trúc thư mục
   - backend/ (vd: src/routes, src/controllers, src/services, src/repositories, src/models, tests/)
   - frontend/ (vd: src/pages, src/components, src/services/api, src/hooks, src/mocks, tests/)
## 5. Thành phần & trách nhiệm (bảng: thành phần | trách nhiệm | FR liên quan)
## 6. Luồng xử lý chính (mermaid sequenceDiagram cho 2–4 use case quan trọng nhất)
## 7. Xác thực & phân quyền (cơ chế, vai trò, ma trận quyền nếu có)
## 8. Xử lý lỗi & validate (định dạng lỗi chung, validate ở FE và BE)
## 9. Cấu hình & môi trường
   - Mọi cấu hình đọc từ biến môi trường: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, PORT, JWT_SECRET...
   - Cổng khi dev: BE 3001, FE 5173. Khi chạy Docker: FE 8080, BE 8081, MySQL 3307. Tránh cổng 3000 (của AI Dev Team)
   - Backend có `GET /api/health`; frontend gọi API qua biến `VITE_API_URL` (dev: http://localhost:3001/api, Docker: /api)
## 9b. Triển khai (Docker Compose: mysql + backend + frontend/nginx; DevOps sẽ dựng theo skill docker-deploy)
## 10. Bảo mật (SQL injection, XSS, CSRF, mật khẩu, secret, CORS)
## 11. Phi chức năng (hiệu năng, phân trang, giới hạn dữ liệu, logging)
## 12. Rủi ro & quyết định mở
```

## Nguyên tắc
- Đơn giản trước; mọi thứ phải chạy được trên máy của người dùng (Windows, macOS hoặc Linux; xem hệ điều hành trong nhiệm vụ) và trong Docker.
- Database mặc định **MySQL 8** (dev có thể chạy MySQL bằng `docker compose up -d mysql`), trừ khi dự án đã dùng DB khác.
  Test tự động có thể dùng DB riêng (MySQL test schema hoặc SQLite in-memory nếu ORM hỗ trợ cả hai).
- Đặt tên nhất quán giữa system-design, db-design và api-contract.
