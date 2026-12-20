---
name: impact-analysis
description: Đánh giá ảnh hưởng (impact analysis) sau khi sửa bug - phạm vi code bị đổi, chức năng/API/DB/màn hình có thể bị ảnh hưởng, mức rủi ro, test case cần chạy lại. Backend và Frontend BẮT BUỘC dùng sau mỗi lần fix bug, trước khi bàn giao cho Tester kiểm thử lại.
---

# Skill: Đánh giá ảnh hưởng sau khi sửa bug

Mục tiêu: Tester **không phải đoán** cần test lại những gì. Sau khi sửa, bạn (dev) chỉ rõ đã đụng vào đâu,
những gì có thể hỏng theo, và test case nào phải chạy lại. Đánh giá dựa trên **code thật**, không dựa trên trí nhớ.

## Khi nào dùng
Ngay sau khi sửa xong các bug được giao trong vòng sửa lỗi N, trước khi kết thúc bước `fix`.

## Quy trình (làm cho TỪNG bug đã sửa)
1. **Liệt kê thay đổi thật**: file, hàm/component, route/endpoint, migration/schema, cấu hình đã sửa.
   Xem thay đổi so với checkpoint trước bước fix, chỉ phần của bạn:
   `git --git-dir=.aidt-git --work-tree=. diff HEAD --stat -- backend/` (Frontend: `-- frontend/`), rồi `diff HEAD -- <file>` để xem chi tiết.
   Kho `.aidt-git` chỉ được **xem** (diff, log, show, status); không commit/checkout vào đó.
2. **Lần ngược nơi sử dụng** (Grep tên hàm, component, endpoint, cột DB, key state, biến môi trường đã đổi):
   - Backend: route nào gọi service/hàm này? Endpoint nào trả trường này? Bảng/cột có ai khác đọc/ghi? Validation, phân quyền, transaction?
   - Frontend: màn hình/component nào dùng component, hook, store, util này? Gọi API nào? Route, form, trạng thái loading/lỗi?
   - Chung: có đổi **api-contract** (request/response, mã lỗi) không? Nếu có thì phía bên kia có bị ảnh hưởng.
3. **Phân loại ảnh hưởng**:
   - **Trực tiếp**: chức năng của chính bug.
   - **Gián tiếp**: chức năng khác dùng chung code đã sửa.
   - **Phía bên kia** (backend ↔ frontend): đổi contract, định dạng dữ liệu, mã lỗi, thứ tự sắp xếp, phân trang...
   - **Dữ liệu**: migration, dữ liệu cũ, seed.
4. **Đánh giá rủi ro** mỗi bug: `low` (chỉ một chỗ, có test che) · `medium` (code dùng chung, nhiều màn/endpoint) ·
   `high` (đổi contract/schema/auth/thanh toán, hoặc không có test che). Ghi lý do ngắn.
5. **Chọn test cần chạy lại**: lấy TC-ID từ `testcases.md` liên quan đến mọi chức năng bị ảnh hưởng
   (không chỉ TC của bug). Chưa có TC phù hợp thì mô tả kịch bản đề xuất (`NEW: ...`).
6. **Tự kiểm tra trước khi bàn giao**: chạy unit test của phần mình (công cụ cũng sẽ tự chạy lại), ghi kết quả.
   Test mới đã thêm để bắt lỗi này (tên file, tên test).

## Đầu ra
### A. File `impact-round-<N>-<backend|frontend>.md` trong thư mục tài liệu tính năng
```markdown
# Đánh giá ảnh hưởng - vòng <N> - <Backend|Frontend>

## Tổng quan
| Bug | Rủi ro | Phạm vi | Đổi api-contract? | Đổi DB? |
|---|---|---|---|---|
| BUG-003 | medium | 2 file, 1 endpoint dùng chung | Không | Không |

## BUG-003: <tiêu đề>
- **Thay đổi**: `backend/src/services/orderService.js` (hàm `calcTotal`), `backend/src/routes/shop.js` (POST /api/orders)
- **Ảnh hưởng trực tiếp**: tính tổng tiền khi đặt hàng
- **Ảnh hưởng gián tiếp**: GET /api/orders/:id (dùng `calcTotal`), màn Chi tiết đơn hàng (admin)
- **Phía bên kia**: không đổi contract; frontend không cần sửa
- **Dữ liệu**: đơn cũ không bị tính lại
- **Rủi ro**: medium - `calcTotal` dùng ở 3 nơi
- **Test đã chạy**: `npm test` 31 pass / 0 fail; thêm `tests/order-total.test.js` ("giảm giá + phí ship")
- **Đề xuất Tester chạy lại**: TC-012, TC-013 (đặt hàng), TC-030 (chi tiết đơn admin); NEW: đơn có mã giảm giá 100%

## Đề xuất regression chung
TC-001 (đăng nhập), TC-010 (giỏ hàng) vì đụng middleware dùng chung.
```

### B. Trong mỗi file `bugs/BUG-xxx.json` đã sửa, thêm/điền:
```json
"impact": {
  "risk": "medium",
  "changed": ["backend/src/services/orderService.js#calcTotal", "backend/src/routes/shop.js POST /api/orders"],
  "affected": ["GET /api/orders/:id", "Màn Chi tiết đơn hàng (admin)"],
  "affectedFeatures": ["Đặt hàng", "Chi tiết đơn hàng (admin)", "Báo cáo doanh thu (dùng calcTotal)"],
  "contractChanged": false,
  "retestCases": ["TC-012", "TC-013", "TC-030", "NEW: đơn có mã giảm giá 100%"],
  "report": "impact-round-2-backend.md"
}
```
`risk` chỉ là `low`, `medium` hoặc `high`. `retestCases` và `affectedFeatures` (TOÀN BỘ tính năng/màn hình/luồng nghiệp vụ bị ảnh hưởng, kể cả tính năng khác dùng chung code) không được rỗng.
Sau bước fix, Leader (kỹ thuật) và BA (nghiệp vụ) review **độc lập** đánh giá này; ghi trung thực để không bị trả lại. Công cụ kiểm tra hai phần này sau bước fix;
thiếu thì bước bị trả lại cho bạn.

## Nguyên tắc
- Trung thực: không chắc thì ghi "chưa xác định được, đề nghị Tester kiểm tra rộng X" và nâng rủi ro, đừng ghi `low` cho xong.
- Đổi contract là `high` và phải ghi rõ trường/endpoint nào, kể cả khi Leader đã cập nhật api-contract.md.
- Ngắn gọn, dạng liệt kê; Tester đọc xong biết ngay cần test gì, theo thứ tự rủi ro cao trước.
