---
name: docker-deploy
description: Đóng gói dự án (MySQL + Backend API + Frontend) bằng Docker Compose, chạy được bằng một lệnh, có healthcheck, migrate/seed tự động, nginx proxy /api. Dùng khi DevOps dựng hoặc cập nhật môi trường Docker.
---

# Skill: Docker deploy đầy đủ môi trường

## Quy ước chung
| Service | Image gốc | Cổng trong container | Cổng ra máy (mặc định, đổi trong .env) |
|---|---|---|---|
| mysql | `mysql:8.4` | 3306 | `MYSQL_PORT=3307` (tránh trùng MySQL cài sẵn) |
| backend | theo stack (node:20-alpine, php:8.3-fpm/apache cho Laravel, rust:1-slim → debian:bookworm-slim cho Rust, eclipse-temurin:21...); chi tiết Laravel/Rust xem mục Docker trong skill `laravel-backend` / `rust-backend` | `PORT` (vd 3001) | `BACKEND_PORT=8081` |
| frontend | build: node:20-alpine → chạy: `nginx:1.27-alpine` | 80 | `FRONTEND_PORT=8080` |

- Không dùng cổng **3000**: cổng này của AI Dev Team.
- Người dùng mở app tại `http://localhost:${FRONTEND_PORT}`. Frontend gọi API qua `/api` (nginx proxy), nên **không cần cấu hình CORS**.
- Mật khẩu và secret chỉ nằm trong `.env`, không hardcode trong compose hay Dockerfile.

## Mẫu docker-compose.yml
```yaml
name: ${COMPOSE_PROJECT_NAME:-app}
services:
  mysql:
    image: mysql:8.4
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD}
      MYSQL_DATABASE: ${DB_NAME}
      MYSQL_USER: ${DB_USER}
      MYSQL_PASSWORD: ${DB_PASSWORD}
      TZ: Asia/Ho_Chi_Minh
    command: ["--character-set-server=utf8mb4", "--collation-server=utf8mb4_unicode_ci"]
    ports: ["${MYSQL_PORT:-3307}:3306"]
    volumes: ["mysql_data:/var/lib/mysql"]
    healthcheck:
      test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -u root -p$$MYSQL_ROOT_PASSWORD --silent"]
      interval: 5s
      timeout: 5s
      retries: 30
      start_period: 20s

  backend:
    build: ./backend
    restart: unless-stopped
    env_file: .env
    environment:
      DB_HOST: mysql
      DB_PORT: 3306
      PORT: 3001
      NODE_ENV: production
    depends_on:
      mysql: { condition: service_healthy }
    ports: ["${BACKEND_PORT:-8081}:3001"]
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3001/api/health || exit 1"]
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 30s

  frontend:
    build: ./frontend
    restart: unless-stopped
    depends_on:
      backend: { condition: service_healthy }
    ports: ["${FRONTEND_PORT:-8080}:80"]

volumes:
  mysql_data:
```

## Mẫu backend/Dockerfile (Node.js, multi-stage)
```dockerfile
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN chmod +x ./docker-entrypoint.sh
USER node
EXPOSE 3001
ENTRYPOINT ["./docker-entrypoint.sh"]
```
`backend/docker-entrypoint.sh` (lưu **LF**, không phải CRLF):
```sh
#!/bin/sh
set -e
echo "Running migrations..."
npm run migrate --if-present
echo "Seeding (bỏ qua nếu đã có dữ liệu)..."
npm run seed --if-present || true
exec node src/server.js
```
- PHP/Laravel: `php:8.3-apache` + composer install, entrypoint chạy `php artisan migrate --force`, `php artisan db:seed --force`.
- Java/Spring Boot: build bằng `maven:3.9-eclipse-temurin-21`, chạy bằng `eclipse-temurin:21-jre`; migration bằng Flyway/Liquibase khi khởi động.
- Healthcheck: image không có `wget` hoặc `curl` thì cài thêm, hoặc dùng `node -e "fetch(...)"`.
- Seed phải **chạy lại nhiều lần không lỗi** (kiểm tra đã có dữ liệu chưa, hoặc dùng upsert).

## Mẫu frontend/Dockerfile + nginx.conf
```dockerfile
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ENV VITE_API_URL=/api
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
```
```nginx
server {
  listen 80;
  root /usr/share/nginx/html;
  index index.html;
  client_max_body_size 20m;
  location /api/ {
    proxy_pass http://backend:3001;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
  location / {
    try_files $uri $uri/ /index.html;   # SPA: F5 ở trang con không bị 404
  }
}
```
Nếu backend đã có tiền tố `/api` trong route thì `proxy_pass http://backend:3001;` (không có dấu `/` ở cuối) để giữ nguyên `/api`.

## .dockerignore (backend & frontend)
```
node_modules
dist
build
.env
*.log
coverage
.git
```

## .env.example
```
COMPOSE_PROJECT_NAME=myapp
FRONTEND_PORT=8080
BACKEND_PORT=8081
MYSQL_PORT=3307
MYSQL_ROOT_PASSWORD=change_me_root
DB_NAME=app
DB_USER=app
DB_PASSWORD=change_me
JWT_SECRET=change_me_long_random
```

## Lỗi hay gặp
| Triệu chứng | Nguyên nhân |
|---|---|
| `exec ./docker-entrypoint.sh: no such file or directory` | File .sh có CRLF → `.gitattributes` + chuyển LF |
| Backend `ECONNREFUSED mysql:3306` | Thiếu `depends_on: condition: service_healthy`, hoặc dùng `localhost` thay vì `mysql` |
| `port is already allocated` | Đổi cổng trong `.env` |
| F5 trang con 404 | Thiếu `try_files ... /index.html` |
| Đổi `.env` DB mà không có tác dụng | Volume cũ còn dữ liệu cũ → `docker compose down -v` (xoá dữ liệu!) |
| Build chậm/lớn | Thiếu `.dockerignore`, không tách bước copy package.json |

## DEPLOY.md cho người dùng (bắt buộc có)
1. Cài **Docker Desktop** (https://www.docker.com/products/docker-desktop/), mở lên chờ báo "Engine running".
2. Mở Terminal tại thư mục dự án: `copy .env.example .env` (lần đầu), rồi `docker compose up -d --build`.
3. Mở `http://localhost:8080`. Tài khoản mẫu (nếu có seed).
4. Dừng: `docker compose down`. Xem log: `docker compose logs -f backend`. Xoá sạch dữ liệu: `docker compose down -v`.
5. Deploy lên server Linux: cài Docker + Compose plugin, copy dự án, sửa `.env` (mật khẩu mạnh), `docker compose up -d --build`;
   đặt sau reverse proxy có HTTPS (Nginx/Caddy) nếu public.
