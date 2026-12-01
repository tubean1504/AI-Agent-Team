---
description: Chạy quy trình đội agent cho một task khi KHÔNG dùng app AI Dev Team (chạy tay trong Claude Code)
argument-hint: <mô tả task>
---

Bình thường quy trình được app AI Dev Team điều phối (nút "🧩 Làm tính năng mới"), mỗi thành viên một session riêng.
Lệnh này dùng khi chạy tay trong Claude Code. Bạn đóng vai điều phối, làm theo đúng thứ tự trong `CLAUDE.md`:

$ARGUMENTS

1. Tạo `docs/features/<yyyy-mm-dd>-<slug>/task.md` chứa yêu cầu trên.
2. Gọi subagent theo thứ tự: `ba` → (bạn đóng vai Leader theo `.claude/roles/leader.md`, bước design) →
   `backend-dev` ‖ `frontend-dev` (build, song song) → `frontend-dev` (integrate) → `tester` (test).
3. Vòng sửa lỗi tối đa 3 lần: đọc `bugs/*.json` → Leader điền root cause + assignee → dev tương ứng sửa → `tester` retest.
4. Kết thúc bằng `summary.md` và tóm tắt ngắn cho tôi.
