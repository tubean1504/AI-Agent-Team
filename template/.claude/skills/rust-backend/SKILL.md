---
name: rust-backend
description: Xây và sửa backend Rust (Axum + Tokio + SQLx + Serde) đúng api-contract - cấu trúc dự án, xử lý lỗi, migration, test không cần DB, chạy trên Windows và Docker. Dùng khi dự án có Cargo.toml hoặc thiết kế chọn Rust.
---

# Skill: Backend Rust

## 0. Kiểm tra môi trường trước (KHÔNG tự cài phần mềm, không chạy rustup / cargo install)
```
where cargo          # Windows   (macOS/Linux: command -v cargo)
cargo --version
rustc --version
```
- Thiếu Rust: ghi vào handoff, link cài chính thức https://www.rust-lang.org/tools/install. Dừng phần cần Rust.
- Linux báo `linker cc not found`: thiếu `build-essential` (Ubuntu: `sudo apt install build-essential pkg-config libssl-dev`). macOS: `xcode-select --install`.
- Windows báo `link.exe not found` / lỗi linker: thiếu **Visual Studio Build Tools (C++)**. Đây là lỗi môi trường, ghi hướng dẫn, không sửa code.
- Build lần đầu lâu (tải và biên dịch thư viện). Nếu kiểm tra tự động báo quá giờ, ghi chú để người dùng tăng `GATE_TIMEOUT_MIN`.

## 1. Dự án mới / dự án có sẵn
- Có sẵn: đọc `Cargo.toml` (edition, crate, feature), cấu trúc `src/`. **Giữ nguyên** framework và quy ước đang dùng (Actix, Rocket... cũng vậy).
- Mới (mặc định): `cargo new backend` (edition 2024). Crate: `axum`, `tokio` (features `full`), `serde` + `serde_json`,
  `sqlx` (features `runtime-tokio`, `mysql`, `macros`, `migrate`, `chrono`/`time`, `rust_decimal`), `tower-http` (`cors`, `trace`),
  `tracing` + `tracing-subscriber`, `thiserror`, `dotenvy`, `validator` (derive). Thêm bằng `cargo add <crate> --features ...`.
  Dùng phiên bản mới nhất `cargo add` chọn; đọc docs đúng phiên bản trên https://docs.rs.

## 2. Cấu trúc
```
backend/
  Cargo.toml
  migrations/            # SQL migration (sqlx), đặt tên <timestamp>_<tên>.sql
  src/
    main.rs              # đọc config, tạo pool, chạy migrate, dựng Router, listen
    config.rs            # struct Config từ biến môi trường (PORT, DATABASE_URL hoặc DB_HOST/DB_PORT/...)
    error.rs             # enum AppError (thiserror) + impl IntoResponse → JSON lỗi đúng contract
    routes.rs            # Router: .nest("/api", ...), CORS, trace layer
    handlers/            # mỗi nhóm endpoint một file; chỉ parse/validate + gọi service
    services/            # nghiệp vụ, không biết HTTP
    repo/                # truy vấn DB; khai báo trait để test thay bằng bản in-memory
    models/              # struct dữ liệu, #[derive(Serialize, Deserialize)]
    bin/seed.rs          # `cargo run --bin seed`: seed chạy lại nhiều lần không lỗi (INSERT ... ON DUPLICATE KEY UPDATE)
  tests/                 # test tích hợp gọi Router
```
- `AppState { pool, config }` truyền bằng `State<Arc<AppState>>` (hoặc trait object repo để test).
- JSON đúng contract: `#[serde(rename_all = "camelCase")]` (hoặc snake_case theo contract), `Option<T>` cho trường có thể null,
  `#[serde(skip_serializing_if = ...)]` chỉ khi contract cho phép bỏ trường.
- Validate: `validator` + extractor `Json<T>` tự viết hoặc kiểm tra trong handler; lỗi 422 theo contract.
  Lỗi parse JSON của Axum (`JsonRejection`) phải được map sang định dạng lỗi chung, không để Axum trả text mặc định.

## 3. Database (SQLx)
- Migration trong `migrations/`, chạy khi khởi động bằng `sqlx::migrate!().run(&pool).await` (không phụ thuộc sqlx-cli).
- Ưu tiên `sqlx::query_as::<_, T>(sql).bind(...)` (kiểm tra lúc chạy). Chỉ dùng macro `query!`/`query_as!` khi dự án đã có
  chế độ offline (`.sqlx/` + `SQLX_OFFLINE=true`), vì macro cần DB lúc biên dịch → hỏng build trong Docker/CI.
- Tiền: `rust_decimal::Decimal` ↔ `DECIMAL`. Thời gian: `chrono::DateTime<Utc>`. Không dùng `f64` cho tiền.
- Transaction: `let mut tx = pool.begin().await?; ... tx.commit().await?;`

## 4. Lỗi, log, cấu hình
- `AppError` gom: NotFound (404), Validation (422, kèm chi tiết trường), Unauthorized (401), Forbidden (403), Conflict (409), Internal (500).
  Internal chỉ log chi tiết bằng `tracing::error!`, trả thông báo chung. **Không `unwrap()`/`expect()` trong đường xử lý request.**
- Cấu hình chỉ từ biến môi trường (`dotenvy` cho dev), có `.env.example`. Mặc định nghe `127.0.0.1:PORT` khi dev, `0.0.0.0` trong Docker (biến `HOST`).
- `GET /api/health`: 200 khi `SELECT 1` chạy được, 503 nếu không.
- Auth (nếu có): JWT (`jsonwebtoken`) + extractor riêng; mật khẩu băm bằng `argon2`.

## 5. Test (công cụ tự chạy `cargo test` để kiểm tra)
- Unit test `#[cfg(test)] mod tests` trong services với repo **in-memory** (impl trait) → **không cần MySQL đang chạy**.
- Test API trong `tests/`: dựng `Router` với state giả, gọi bằng `tower::ServiceExt::oneshot`, kiểm tra status + JSON đúng contract cho main case và lỗi.
- Test cần MySQL thật: đánh dấu `#[ignore]`, ghi lệnh chạy riêng trong handoff (`cargo test -- --ignored` với `DATABASE_URL`).
- Trước khi bàn giao: `cargo fmt`, `cargo clippy --all-targets -- -D warnings` (sửa cảnh báo), `cargo test`.

## 6. Lệnh ghi vào handoff
`cargo build` · `cargo run` (server, cổng) · `cargo run --bin seed` · `cargo test` · biến môi trường cần có.

## 7. Docker (để DevOps dùng)
Multi-stage: `rust:1-slim` (build, cache dependency bằng cách build Cargo.toml trước) → `debian:bookworm-slim` (chỉ chứa binary,
cài `ca-certificates`). Không cần sqlx-cli vì migrate chạy lúc khởi động. Healthcheck gọi `/api/health`.

## 8. Khi đánh giá ảnh hưởng (skill impact-analysis)
`cargo build` báo mọi chỗ dùng hàm/struct đã đổi chữ ký; Grep tên handler trong `routes.rs` để biết endpoint nào bị ảnh hưởng;
đổi struct có `Serialize` = đổi JSON trả về = có thể đổi contract → rủi ro `high`.
