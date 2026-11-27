# AI Dev Team

Ứng dụng chat chạy trên máy bạn. Bạn nhập yêu cầu, đội agent (BA → Leader → Backend + Frontend → Tester)
tự phân tích, viết code, ghép, kiểm thử và báo tiến độ trực tiếp. Nếu chính công cụ gặp lỗi,
**Tool Doctor** tự điều tra và sửa. Có màn hình đăng nhập (mật khẩu hoặc passkey) và quản lý người dùng.

## Cần có
- Node.js 18 trở lên (https://nodejs.org)
- Claude Code đã cài, `claude --version` chạy được
- Token lấy bằng `claude setup-token`

## Chạy lần đầu (Windows)
1. Giải nén, ví dụ vào `D:\ai-dev-team-app`.
2. Nhấp đúp **start.cmd**. Lần đầu nó tạo file `.env` và mở Notepad.
3. Dán token vào `CLAUDE_CODE_OAUTH_TOKEN=` (tuỳ chọn: `WORKSPACE=` là thư mục project của bạn). Lưu lại.
4. Nhấp đúp **start.cmd** lần nữa. Cửa sổ đen in ra **tài khoản super admin mặc định**:
   ```
   ★ Đã tạo SUPER ADMIN mặc định
     Tên đăng nhập: admin
     Mật khẩu:      xxxxxxxxxx
   ```
   Mật khẩu này cũng được lưu ở `data\admin-initial-password.txt` (file tự xoá sau khi bạn đổi mật khẩu).
5. Trình duyệt mở **http://localhost:3000**. Đăng nhập bằng `admin` và mật khẩu trên, rồi đổi mật khẩu theo yêu cầu.

## Tự khởi động cùng Windows
- **Bật:** nhấp đúp `autostart-on.cmd`. Từ lần đăng nhập Windows sau, app tự chạy (cửa sổ thu nhỏ ở Taskbar,
  không tự mở trình duyệt). Muốn dùng thì mở `http://localhost:3000`.
- **Tắt:** nhấp đúp `autostart-off.cmd`.
- Nếu app đang chạy mà bạn mở thêm `start.cmd`, cửa sổ mới chỉ báo "đã đang chạy" rồi thoát, không chạy trùng.
- Làm thủ công: nhấn `Win + R`, gõ `shell:startup`, Enter. Tạo shortcut tới `start.cmd` trong thư mục vừa mở,
  điền thêm `/autostart` vào ô Target, và đặt Run = Minimized.

## Đăng nhập & người dùng
| Chức năng | Ai dùng được | Ở đâu |
|---|---|---|
| Đăng nhập bằng mật khẩu | Mọi người | Màn hình đăng nhập |
| Đăng nhập bằng **Passkey** (vân tay / khuôn mặt / PIN) | Ai đã thêm passkey | Màn hình đăng nhập → "Đăng nhập bằng Passkey" |
| Thêm/xoá passkey, đổi mật khẩu | Mọi người | Menu tên mình → 🔐 Tài khoản & Passkey |
| Tạo user, đặt lại mật khẩu, xoá user | **Chỉ Super Admin** | Menu tên mình → 👥 Quản lý người dùng |

- User mới và user vừa được đặt lại mật khẩu đều phải đổi mật khẩu ở lần đăng nhập đầu.
- Đăng nhập sai 5 lần sẽ bị khoá 5 phút. Phiên đăng nhập kéo dài 7 ngày; đổi mật khẩu sẽ đăng xuất các phiên cũ.
- Passkey chỉ hoạt động khi mở bằng **http://localhost:3000** (không dùng 127.0.0.1).
- Hệ thống luôn phải còn ít nhất 1 Super Admin.
- **Quên mật khẩu admin:** tắt server, đổi tên file `data\users.json`, rồi chạy lại `start.cmd`.
  Một admin mới sẽ được tạo (danh sách user cũ nằm trong file đã đổi tên).

## Quy trình đội agent
Mỗi thành viên chạy trong **một session Claude riêng**. Họ không nói chuyện trực tiếp với nhau mà
**bàn giao bằng tài liệu** trong `<WORKSPACE>\docs\features\<ngày-tên-tính-năng>\`:

| Bước | Ai | Đọc | Viết |
|---|---|---|---|
| 1. Phân tích | BA | task.md | spec.md |
| 2. Thiết kế | Leader (skill *system-design*, *database-design*) | spec.md | system-design.md, db-design.md, api-contract.md, plan.md |
| 3. Xây dựng (song song) | Backend ‖ Frontend | thiết kế + plan | code, handoff-backend.md / handoff-frontend.md |
| 4. Ghép UI + API | Frontend | handoff-backend.md | bugs.md (nếu lỗi) |
| 5. Kiểm thử | Tester | spec, contract, handoff | testcases.md, test-report.md, bugs.md |
| 6. Vòng sửa lỗi (tối đa `MAX_FIX_ROUNDS`) | Leader → Backend/Frontend → Tester | bugs.md | Leader: root cause + assign (triage-round-N.md) · Dev: sửa (Fixed) · Tester: Verified/Reopened |
| 7. Docker | DevOps | thiết kế, handoff, code | docker-compose.yml, Dockerfile, DEPLOY.md, deploy-report.md |
| 8. Tổng kết | Leader | tất cả | summary.md |

- Mỗi người **giữ session của mình** suốt quy trình. Ví dụ Leader nhớ thiết kế của mình khi phân tích bug.
- Trạng thái lưu trong `pipeline.json`. Nếu bị dừng hoặc lỗi giữa chừng, bấm **▶ Tiếp tục quy trình**:
  quy trình chạy tiếp từ bước dở và bỏ qua các bước đã xong.
- Vai trò của từng người nằm ở `<WORKSPACE>\.claude\roles\*.md`, skill của Leader ở `<WORKSPACE>\.claude\skills\`.
  Bạn có thể sửa các file này để điều chỉnh cách làm việc.
- Model riêng cho từng người: điền `MODEL_LEADER=opus`, `MODEL_BACKEND=sonnet`... trong `.env`.

## Nhiều Claude token (tự chuyển khi hỏng)
- Super Admin: menu tên mình → **🔑 Claude token**. Thêm nhiều token (mỗi tài khoản Claude: `claude setup-token`).
- Khi token đang dùng bị lỗi (hết hạn, bị thu hồi, hết hạn mức), app **tự đánh dấu "Hỏng", chuyển sang token kế tiếp
  và chạy lại bước đang làm**, giữ nguyên session của agent. Token trong `.env` là token dự phòng cuối cùng.
- Hết token dùng được thì quy trình dừng. Thêm hoặc kiểm tra lại token, rồi bấm **▶ Tiếp tục quy trình**.
- Token được mã hoá AES-256-GCM trong `data\tokens.json`, không bao giờ hiển thị đầy đủ.

## Sơ đồ để review
- **BA** viết `spec-diagram.md`: tổng quan chức năng, luồng nghiệp vụ, màn hình & điều hướng, vòng đời trạng thái, tuần tự.
- **Leader** viết `db-diagram.md`: ERD đầy đủ các bảng và quan hệ, kèm bảng giải thích; kiến trúc nằm trong `system-design.md`.
- Bấm vào file (hoặc nút 📊 xuất hiện sau mỗi bước) để xem **sơ đồ vẽ sẵn** ngay trong app.
  Sơ đồ sai cú pháp được báo rõ và hiển thị dạng chữ.

## Công cụ test giao diện
- **Playwright MCP** (của Microsoft) được tự cấu hình trong `<WORKSPACE>\.mcp.json`. Tester và Frontend tự mở trình duyệt,
  xem và chụp màn hình ở 3 kích thước (mobile/tablet/desktop), kiểm tra bàn phím và lỗi console.
- Skill **ui-testing**: Playwright Test (E2E + so sánh ảnh `toHaveScreenshot`), **axe-core** (WCAG 2.1 AA),
  checklist UI chuẩn. Ảnh chụp lưu ở `docs\features\<tên>\screenshots\`.
- Frontend viết unit test bằng Vitest + Testing Library + MSW (mock API theo contract).
- Tắt Playwright MCP: `PLAYWRIGHT_MCP=off` trong `.env`.

## 🐳 Docker: chạy dự án đầy đủ (MySQL + Backend + Frontend)
- Cuối mỗi quy trình, **DevOps** tự đóng gói dự án: `docker-compose.yml` (MySQL 8.4, Backend API, Frontend chạy bằng nginx
  và proxy `/api`), Dockerfile, `.env`, `DEPLOY.md`. Nếu máy có Docker, DevOps chạy thử luôn và để app chạy sẵn.
- Nút **🐳 Docker** trên thanh trên cùng:
  - Xem trạng thái từng service và nút **🚀 Mở ứng dụng đang chạy** (mặc định http://localhost:8080)
  - **🤖 Dựng Docker bằng AI**: DevOps tạo hoặc cập nhật cấu hình cho toàn dự án (có thể ghi thêm yêu cầu, ví dụ "thêm phpMyAdmin")
  - **▶ Build & chạy** (`docker compose up -d --build`), **⏹ Dừng** (`docker compose down`, vẫn giữ dữ liệu MySQL), **📜 Xem log**
- Cổng mặc định: Frontend 8080, Backend 8081, MySQL 3307 (đổi trong `<WORKSPACE>\.env`).
- Cần cài **Docker Desktop** (https://www.docker.com/products/docker-desktop/) và mở nó lên trước. Chưa có Docker thì AI vẫn tạo sẵn file.
- Deploy lên server Linux: làm theo `DEPLOY.md` mà DevOps viết trong dự án.
- Tắt bước Docker trong quy trình: `DOCKER_DEPLOY=off`.

## Cách dùng
- **🧩 Làm tính năng mới:** cả đội chạy đủ quy trình; tiến độ hiện ở cột trái.
- **💬 Hỏi nhanh / sửa nhỏ:** không chạy cả quy trình, agent vẫn nhớ cuộc trò chuyện.
- **🛠 Báo lỗi công cụ:** mô tả lỗi để Tool Doctor tự sửa.
- **Dừng**, **+ Trò chuyện mới**, **Tài liệu & code** (bấm file để xem).

## Tool Doctor
- Tự chạy khi phát hiện lỗi công cụ (lệnh bị chặn, Claude Code lỗi, thiếu phần mềm...), tối đa 3 lần/giờ. Tắt bằng `AUTO_FIX=off`.
- Có sao lưu vào `backups\` trước mỗi lần sửa. Nếu bản sửa làm hỏng cú pháp `server.js`/`auth.js` thì tự hoàn tác.
- Sửa xong server sẽ tự khởi động lại (`launcher.js`) và trang web tự tải lại.
- Không đụng `.env`, `data\` và code sản phẩm của bạn; không tự cài phần mềm (chỉ hướng dẫn).
- Nhật ký các lần sửa: `logs\doctor-report.md`.

## Cấu trúc
```
start.cmd              khởi động (node launcher.js)
autostart-on/off.cmd   bật/tắt tự khởi động cùng Windows
launcher.js            giữ server luôn chạy, khởi động lại sau khi sửa
server.js              máy chủ, chạy các session Claude, Tool Doctor
pipeline.js            điều phối quy trình đội agent (session riêng, vòng sửa lỗi)
auth.js                đăng nhập, phiên, passkey, quản lý user
tokens.js              nhiều Claude token, mã hoá, tự chuyển khi hỏng
public/                index.html (chat), login.html, passkey.js, vendor/ (Tailwind)
template/              bộ agent, tự chép vào WORKSPACE nếu chưa có
CLAUDE.md, .claude/    hướng dẫn và agent tool-doctor
.env                   token + cấu hình (không chia sẻ)
data/                  users.json, secret.key (không chia sẻ, nên sao lưu)
logs/, backups/        nhật ký và bản sao lưu
```

## Lưu ý
- Server chỉ nghe ở `127.0.0.1`, máy khác trong mạng không truy cập được.
- Nhiều user dùng chung một WORKSPACE và một token; mỗi lúc chỉ chạy được một yêu cầu.
- Token `setup-token` gắn với gói Claude cá nhân của bạn. Muốn cho người khác dùng chung lâu dài,
  nên chuyển sang `ANTHROPIC_API_KEY` (điền vào `.env` thay cho token).
