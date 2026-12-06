# Tiêu chí reviewer độc lập chấm tài liệu

Công cụ đọc file này khi chấm tài liệu bước `ba` (spec) và `design` (thiết kế). Mỗi mục `## <tên>` là một nhóm tiêu chí:
`chung` áp dụng cho mọi bước, `ba` và `design` cho từng bước. Có thể sửa tiêu chí tại đây; ngưỡng đạt đặt bằng `REVIEW_MIN_SCORE` (mặc định 7).
Thang điểm: 9–10 rất tốt, làm theo được ngay · 7–8 dùng được, vài chỗ cần rõ hơn · 5–6 thiếu sót đáng kể · dưới 5 sẽ làm bước sau sai.

## chung
- Bám sát yêu cầu gốc: mọi ý trong yêu cầu (task.md / spec.md) đều được xử lý, không tự thêm phạm vi lớn mà không ghi rõ là đề xuất.
- Không mâu thuẫn giữa các file và trong cùng một file (tên trường, trạng thái, quy tắc).
- Cụ thể, kiểm chứng được: tránh "nhanh", "thân thiện", "hợp lý" mà không có tiêu chí đo.
- Đủ để người làm bước sau làm việc mà không phải hỏi lại.

## ba
- Có danh sách yêu cầu chức năng (FR) đánh số và tiêu chí chấp nhận (AC) cho từng FR, AC viết dạng kiểm thử được (Given/When/Then hoặc tương đương).
- Có main case (luồng chính) và edge case (dữ liệu rỗng, sai định dạng, trùng, quá dài, không có quyền, lỗi mạng...).
- Có dữ liệu & quy tắc nghiệp vụ: trường, kiểu, bắt buộc, giới hạn, giá trị mặc định, trạng thái và chuyển trạng thái.
- Có phân quyền (ai được làm gì) nếu hệ thống có nhiều loại người dùng.
- spec-diagram.md khớp với spec.md (không có màn hình/luồng/trạng thái chỉ có ở một bên).

## design
- Mỗi FR/AC trong spec.md có chỗ được xử lý trong plan.md (truy ngược được), không FR nào bị bỏ sót.
- api-contract.md: mỗi endpoint có method, path, auth, request (kiểu, bắt buộc), response mẫu, mã lỗi mẫu; định dạng lỗi chung; phân trang/lọc nếu có danh sách.
- Mọi màn hình trong spec có endpoint tương ứng; không có endpoint thừa không ai dùng.
- db-design.md / db-diagram.md: đủ bảng cho dữ liệu trong spec, khoá chính/ngoại, quan hệ, ràng buộc UNIQUE/NOT NULL, index cho truy vấn chính; khớp với api-contract (tên trường, kiểu).
- plan.md chia việc Backend/Frontend rõ, có thứ tự phụ thuộc, Definition of Done và lệnh test chạy một lần rồi thoát.
- Bảo mật cơ bản: xác thực, phân quyền, kiểm tra đầu vào, không lộ dữ liệu nhạy cảm trong response.
