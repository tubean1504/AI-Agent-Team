---
name: laravel-backend
description: Xây và sửa backend PHP Laravel (REST API, Eloquent, migration/seed, Sanctum, Form Request, API Resource, Pest/PHPUnit) đúng api-contract, chạy được trên Windows và Docker. Dùng khi dự án có composer.json + artisan, hoặc thiết kế chọn Laravel.
---

# Skill: Backend Laravel

## 0. Kiểm tra môi trường trước (KHÔNG tự cài phần mềm)
```
where php            # Windows   (macOS/Linux: command -v php)
where composer       # Windows   (macOS/Linux: command -v composer)
php -v                      # cần PHP >= 8.2
php -m                      # cần: pdo_mysql, mbstring, openssl, fileinfo, tokenizer, xml, ctype, curl; test cần pdo_sqlite
```
Thiếu PHP/Composer/extension: **dừng phần cần công cụ đó**, ghi rõ vào handoff (thiếu gì, link cài chính thức:
Windows: https://windows.php.net/download · macOS: `brew install php composer` · Ubuntu: `sudo apt install php-cli php-mbstring php-xml php-mysql php-sqlite3 php-curl unzip` + https://getcomposer.org/download/) để người dùng cài. Không đổi sang stack khác nếu Leader chưa đồng ý.

## 1. Dự án mới / dự án có sẵn
- Có sẵn: đọc `composer.json` (phiên bản Laravel, gói đã dùng), `routes/api.php`, `app/`, `database/`. **Theo đúng quy ước đang có.**
- Mới: `composer create-project laravel/laravel backend --no-interaction`, rồi trong `backend/`: `php artisan install:api`
  (tạo `routes/api.php` + Sanctum). Kiểm tra phiên bản bằng `php artisan --version`; đọc tài liệu đúng phiên bản (https://laravel.com/docs).
- Từ Laravel 11: cấu hình route, middleware, exception nằm ở `bootstrap/app.php` (không còn Kernel.php).

## 2. Cấu trúc & quy ước
| Thành phần | Vị trí | Quy tắc |
|---|---|---|
| Route | `routes/api.php` | Prefix `/api` tự có. Tên route và path khớp **chính xác** api-contract. |
| Controller | `app/Http/Controllers/Api/` | Mỏng: nhận request → gọi service → trả Resource. |
| Validate | `app/Http/Requests/*Request.php` (Form Request) | Mọi input. Message lỗi theo định dạng lỗi chung của contract. |
| Logic | `app/Services/` | Nghiệp vụ, transaction (`DB::transaction`). Unit test được. |
| Model | `app/Models/` | `$fillable` (không dùng `$guarded = []`), `casts()` cho bool/date/decimal/enum, quan hệ đầy đủ. |
| Response | `app/Http/Resources/` (API Resource) | Định dạng JSON **đúng contract** (tên trường, camelCase/snake_case theo contract, null). |
| Phân quyền | Policy / Gate, middleware `auth:sanctum` | Trả 401/403 đúng contract. |
| DB | `database/migrations`, `seeders`, `factories` | Theo `db-design.md`: kiểu, index, FK, `ON DELETE`. |

## 3. Lỗi trả về thống nhất
Trong `bootstrap/app.php` → `->withExceptions(function (Exceptions $e) { $e->render(...) })` cho request `api/*`:
- `ValidationException` → 422 + chi tiết từng trường theo contract
- `ModelNotFoundException` / `NotFoundHttpException` → 404 · `AuthenticationException` → 401 · `AuthorizationException` → 403
- Lỗi khác → 500 với thông báo chung; **không lộ stack trace** (`APP_DEBUG=false` khi chạy Docker).

## 4. Cấu hình & chạy
- `.env.example` đủ biến: `APP_KEY=` (tạo bằng `php artisan key:generate`), `APP_URL`, `DB_CONNECTION=mysql`, `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME`, `DB_PASSWORD`, `SANCTUM_STATEFUL_DOMAINS`, `FRONTEND_URL`. Không commit `.env`.
- CORS: `config/cors.php` (hoặc `php artisan config:publish cors`), cho phép origin frontend dev.
- Health: Laravel 11+ có sẵn `/up`; contract cần `GET /api/health` thì thêm route trả 200 khi `DB::select('select 1')` chạy được, 503 nếu không.
- Lệnh (ghi vào handoff): `composer install` · `php artisan migrate --force` · `php artisan db:seed --force` · `php artisan serve --host=127.0.0.1 --port=3001`.
- Seeder chạy lại nhiều lần không lỗi: dùng `updateOrCreate` / `firstOrCreate`, không `insert` trùng khoá.
- File upload: disk `public` + `php artisan storage:link`; trả URL đầy đủ theo contract.
- Kiểm tra route khớp contract: `php artisan route:list --path=api`.

## 5. Test (công cụ tự chạy `php artisan test` để kiểm tra)
- Dùng framework sẵn có (Pest hoặc PHPUnit). Feature test cho **mọi endpoint main case** + lỗi (422/401/403/404); unit test cho Service.
- `phpunit.xml`: `DB_CONNECTION=sqlite`, `DB_DATABASE=:memory:` để test **không cần MySQL đang chạy**; trait `RefreshDatabase`; dữ liệu bằng factory.
  Câu SQL riêng của MySQL (JSON, FULLTEXT...) thì đánh dấu test cần MySQL và ghi rõ trong handoff.
- `composer.json` có `"test": "php artisan test"`. Test chạy một lần rồi thoát, không phụ thuộc thứ tự.
- Kiểm tra JSON đúng contract: `->assertJsonStructure([...])`, `->assertJsonPath(...)`, đúng status code.

## 6. Lỗi hay gặp
- N+1: dùng `with()` / `load()`; danh sách có phân trang theo contract (`paginate()` rồi map sang meta của contract, đừng trả nguyên cấu trúc mặc định của Laravel nếu contract khác).
- Tiền: cột `decimal`, cast `decimal:2`, không dùng float. Giờ: lưu UTC, `APP_TIMEZONE` theo spec.
- Mass assignment, thiếu `authorize()` trong Form Request (mặc định trả false → 403).
- Windows: đường dẫn `storage`/`bootstrap/cache` cần ghi được; chạy `php artisan optimize:clear` khi config không ăn.
- Đổi tên cột/route = đổi contract: báo Leader, không tự đổi.

## 7. Docker (để DevOps dùng)
Backend Laravel: image `php:8.3-apache` (DocumentRoot `public/`, bật `mod_rewrite`) hoặc `php:8.3-fpm` + nginx; cài `pdo_mysql`;
`composer install --no-dev --optimize-autoloader`; entrypoint: `php artisan migrate --force` → `php artisan db:seed --force` → `php artisan config:cache` → chạy server.

## 8. Khi đánh giá ảnh hưởng (skill impact-analysis)
`php artisan route:list --path=api` để thấy route nào dùng controller đã sửa; Grep tên Model/Service/Resource; kiểm tra Observer, Event/Listener, Policy, Job dùng model đó; migration mới ảnh hưởng dữ liệu cũ thế nào.
