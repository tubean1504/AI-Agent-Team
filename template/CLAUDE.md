# Quy tắc chung của AI Dev Team

Dự án này được làm bởi một đội agent. **Mỗi thành viên chạy trong một session Claude riêng**
(BA, Leader, Backend, Frontend, Tester). Vai trò cụ thể của bạn được ghi ở đầu nhiệm vụ.
Các thành viên **không nói chuyện trực tiếp với nhau**, mà chỉ giao tiếp qua **tài liệu** trong
`docs/features/<slug>/`. Công cụ điều phối sẽ giao từng bước cho đúng người.

## Quy trình (do công cụ điều phối)
```
BA: spec.md, spec-diagram.md
 → Leader: system-design.md, db-design.md, db-diagram.md, api-contract.md, plan.md
 → Backend (build) ‖ Frontend (build, dùng mock)            [song song]
 → Frontend: tích hợp API thật (lỗi → bugs.md)
 → Tester: testcases.md, test-report.md (lỗi → bugs.md)
 → Vòng sửa lỗi (tối đa 3):
     Leader: tìm root cause, assign backend|frontend → Dev: sửa → Tester: retest
 → DevOps: Docker (mysql + backend + frontend), chạy thử → deploy-report.md
 → Leader: summary.md
```

## Tài liệu trong docs/features/<slug>/
| File | Người viết | Người đọc |
|---|---|---|
| task.md | Công cụ (yêu cầu gốc) | BA, Leader |
| spec.md | BA | Tất cả |
| spec-diagram.md | BA (sơ đồ spec: chức năng, luồng, màn hình, trạng thái) | Tất cả, người dùng review |
| system-design.md | Leader | Backend, Frontend, Tester |
| db-design.md | Leader | Backend |
| db-diagram.md | Leader (ERD + giải thích quan hệ) | Backend, người dùng review |
| api-contract.md | Leader (**chỉ Leader được sửa**) | Backend, Frontend, Tester |
| plan.md | Leader | Backend, Frontend |
| handoff-backend.md / handoff-frontend.md | Backend / Frontend | Frontend, Tester, Leader |
| testcases.md, test-report.md | Tester | Leader |
| bugs.md | Tester/Frontend báo; Leader phân tích & assign; Dev sửa; Tester xác nhận | Tất cả |
| triage-round-N.md | Leader | Dev, người dùng |
| deploy-report.md | DevOps (Docker: đã làm gì, kết quả chạy thử, URL) | Leader, người dùng |
| summary.md | Leader | Người dùng |
| pipeline.json | Công cụ: **không sửa** | |

## Mẫu bug trong bugs.md (bắt buộc đúng định dạng, công cụ đọc tự động)
```
## BUG-001: <tiêu đề ngắn>
- Status: Open
- Severity: High
- Reporter: tester
- Related: AC-02, MC-03, POST /api/products
- Steps: <các bước tái hiện>
- Actual: <kết quả thực tế, kèm request/response hoặc log>
- Expected: <kết quả mong đợi theo spec/api-contract>
- Root cause: <Leader điền>
- Assignee: <Leader điền: backend hoặc frontend>
- Fix guidance: <Leader điền>
- Fix note: <Dev điền: đã sửa gì, file nào, test nào>
- Retest: <Tester điền: kết quả, bằng chứng>
```
- Vòng đời `Status`: **Open → Assigned → Fixed → Verified**. Chưa đạt thì Tester đổi thành **Reopened**.
- Mỗi người chỉ đổi Status trong phần việc của mình: Leader đổi Open/Reopened → Assigned;
  Dev đổi Assigned → Fixed; Tester đổi Fixed → Verified/Reopened và thêm bug mới với Status Open.
- Đánh số tăng dần (BUG-001, BUG-002...), không xoá bug cũ.
- **Backend và Frontend có thể sửa `bugs.md` cùng lúc.** Vì vậy chỉ dùng công cụ Edit để sửa đúng các dòng
  trong mục bug của mình. **Không ghi đè cả file**, vì sẽ làm mất thay đổi của đồng đội.

## Cấu trúc thư mục khi dự án còn trống
```
backend/    ← API (mặc định Node.js + Express + MySQL 8, trừ khi task/thiết kế yêu cầu khác)
frontend/   ← UI (mặc định React + Vite + Tailwind CSS)
docker-compose.yml, DEPLOY.md   ← DevOps dựng: mysql + backend + frontend (nginx)
docs/       ← tài liệu
```
Mỗi phần có README.md ghi cách cài và chạy (lệnh cụ thể, cổng mặc định).

## Sẵn sàng để chạy bằng Docker (mọi thành viên tuân thủ)
- Cấu hình chỉ đọc từ **biến môi trường** (không hardcode localhost, mật khẩu, cổng). Có `.env.example`.
- Backend có `GET /api/health` (200 khi kết nối DB được); migration và seed chạy được bằng lệnh (vd `npm run migrate`, `npm run seed`), seed chạy lại nhiều lần không lỗi.
- Frontend gọi API qua `VITE_API_URL` (hoặc biến tương đương), production dùng đường dẫn tương đối `/api`.
- File `.sh` dùng xuống dòng LF.

## Quy tắc chung
- Viết tài liệu bằng tiếng Việt, comment code bằng tiếng Anh.
- Tôn trọng tech stack đang có trong repo.
- Không commit/push nếu người dùng chưa yêu cầu.
- Không gọi subagent; chỉ làm phần việc của vai trò mình.
- Chạy ở chế độ tự động, không có ai duyệt lệnh. Mỗi lệnh Bash chạy riêng, đơn giản, tránh gộp lệnh bằng `&&`, `;`, `|`.
  Nếu một lệnh bị từ chối thì dùng cách khác, không thử lại đúng lệnh đó.
- Không để tiến trình chạy mãi (server dev): nếu cần chạy server để test, chạy nền và tắt khi xong.
- Kết thúc mỗi lượt bằng tóm tắt ngắn: đã làm gì, file nào, vấn đề còn lại.
