# Bộ case đánh giá đội agent

Mục đích: đo xem đội agent **tốt lên hay tệ đi** sau mỗi lần sửa vai trò, prompt, quy trình hoặc đổi model.

## Cách dùng
1. Chọn một case trong `cases/` (ví dụ `todo-crud.json`).
2. Trong khung chat của AI Dev Team, nhắn: `/team [eval:todo-crud] <dán nội dung "task" của case>`
   (nên dùng một WORKSPACE trống/riêng cho việc đánh giá để kết quả so sánh được).
3. Khi quy trình xong, Leader ghi thêm `eval-result.json`: từng tiêu chí trong `acceptance` đạt hay không, kèm bằng chứng.
4. Xem báo cáo: chạy `node eval.js` (hoặc mở `/api/eval`) → `logs/eval-report.md`, gom theo **phiên bản** đội agent
   (phiên bản tự đổi khi `pipeline.js`, vai trò, `CLAUDE.md` hoặc `review-rubric.md` thay đổi).

## Thêm case mới
Tạo `cases/<id>.json` với `id`, `title`, `task`, `acceptance` (danh sách tiêu chí kiểm chứng được). `id` chỉ gồm chữ, số, `-`, `_`.

## Lưu ý
- Kết quả AC do Leader tự chấm dựa trên bằng chứng chạy thật của Tester. Các chỉ số khách quan (vòng sửa, bug mở lại,
  gate trả lại, chi phí) nên được xem cùng lúc.
- Mô hình ngôn ngữ có độ ngẫu nhiên: so sánh trên ít nhất 2–3 lượt chạy mỗi phiên bản trước khi kết luận.
