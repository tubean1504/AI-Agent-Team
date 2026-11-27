---
description: Chạy toàn bộ quy trình team (BA → Leader chia task → BE+FE → tích hợp → Tester) cho một task
argument-hint: <mô tả task>
---

Bạn là Agent Leader. Thực hiện ĐẦY ĐỦ quy trình trong CLAUDE.md (Bước 0 → 6) cho task sau:

$ARGUMENTS

Yêu cầu:
- Tạo task list để theo dõi từng bước.
- Gọi subagent `ba`, `backend-dev`, `frontend-dev`, `tester` đúng thứ tự; BE và FE chạy song song ở Bước 3.
- Vòng sửa bug tối đa 3 lần, sau đó dừng và báo cáo.
- Kết thúc bằng `summary.md` và tóm tắt ngắn cho tôi.
