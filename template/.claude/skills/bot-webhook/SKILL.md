---
name: bot-webhook
description: Xây và kiểm thử bot chat nhận webhook (LINE Messaging API, Slack Events API, webhook chung) - xác thực chữ ký, trả 200 nhanh, xử lý sự kiện, idempotency, gửi reply/push, test bằng sự kiện giả lập.
---

# Bot chat qua webhook (LINE / Slack / chung)

## Nguyên tắc chung
- Endpoint webhook **xác thực chữ ký trước mọi xử lý**; chữ ký sai → 401/403, không xử lý tiếp. So sánh chữ ký bằng hàm so sánh an toàn thời gian (timing-safe).
- Đọc **raw body** (bytes gốc) để tính chữ ký, trước khi parse JSON (nhiều framework parse sẵn làm sai chữ ký).
- **Trả 200 nhanh** (nền tảng sẽ gửi lại nếu chậm); việc nặng đưa vào hàng đợi/xử lý nền.
- **Idempotency**: lưu id sự kiện đã xử lý (LINE `webhookEventId`, Slack `event_id`), sự kiện gửi lại thì bỏ qua.
- Secret/token để trong biến môi trường (`.env`, có `.env.example`), không hardcode, không log ra.
- Ghi log có cấu trúc: loại sự kiện, user id (đã rút gọn), kết quả, thời gian xử lý.

## LINE Messaging API
- Header `x-line-signature` = Base64(HMAC-SHA256(channel secret, raw body)).
- Body: `{ "destination": "...", "events": [ ... ] }`; `events` có thể rỗng (LINE gửi khi bấm Verify) → vẫn trả 200.
- Sự kiện thường gặp: `message` (text, image, sticker...), `follow`, `unfollow`, `postback`, `join`, `leave`, `memberJoined`.
- Trả lời: `POST https://api.line.me/v2/bot/message/reply` với `replyToken` (dùng một lần, hết hạn nhanh); gửi chủ động: `/v2/bot/message/push`.
  Header `Authorization: Bearer <channel access token>`. Tối đa 5 message mỗi lần gọi.
- Rich menu, Flex Message: giữ JSON mẫu trong thư mục riêng (vd `backend/line/templates/`), validate trước khi gửi.
- Kiểm tra số liệu và hạn mức gửi trong tài liệu chính thức: https://developers.line.biz/en/reference/messaging-api/

## Slack Events API
- Lần đầu Slack gửi `{"type":"url_verification","challenge":"..."}` → trả lại `challenge`.
- Header `X-Slack-Signature` = `v0=` + hex(HMAC-SHA256(signing secret, "v0:" + X-Slack-Request-Timestamp + ":" + raw body));
  từ chối request có timestamp lệch quá 5 phút (chống replay).
- Trả 200 trong 3 giây; Slack gửi lại với header `X-Slack-Retry-Num` → dùng idempotency.
- Tài liệu: https://api.slack.com/apis/events-api

## Kiểm thử (cho Backend tự test và Tester)
- Viết helper tạo **sự kiện giả lập có chữ ký hợp lệ** bằng secret test, gửi vào webhook đang chạy ở localhost.
- TC tối thiểu: chữ ký đúng → 200 và xử lý đúng; chữ ký sai/thiếu → 401/403 và không xử lý; body `events: []` → 200;
  gửi lặp cùng event id → chỉ xử lý một lần; loại sự kiện chưa hỗ trợ → 200, bỏ qua, có log; lỗi khi gọi API nền tảng → không crash, có log.
- Gọi API nền tảng (reply/push) qua một lớp client có thể **mock** trong test; không gửi tin thật bằng token thật trong test tự động.
