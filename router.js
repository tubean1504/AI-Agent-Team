// Phân loại yêu cầu trước khi chạy cả đội (rẻ, chạy tức thì, không tốn token).
//   question → câu hỏi / hỏi trạng thái          → Trợ lý trả lời (không chạy quy trình)
//   ops      → chạy / dừng / cài / mở dự án        → Trợ lý làm (không chạy quy trình)
//   bug      → báo lỗi / fix bug / test lại       → ĐỘI SỬA LỖI: Tester tái hiện → Leader → Dev sửa → Tester kiểm lại
//              (mọi tin có dấu hiệu lỗi đều qua đội để không lọt bug; "/nhanh ..." = chỉ để Trợ lý làm)
//   small    → sửa nhỏ không phải lỗi: đổi chữ, đổi màu → Trợ lý làm (không chạy quy trình)
//   feature  → tính năng / màn hình / module mới   → chạy cả đội BA → … → Tester
// Người dùng luôn có thể ép chạy cả đội: bắt đầu tin nhắn bằng "/team" (hoặc bấm nút "Vẫn chạy cả đội").
'use strict';

const plain = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

const FEATURE_VERB = /\b(lam|xay( dung)?|tao|them|phat trien|viet|code|build|implement|develop|create|add|thiet ke|bo sung|nang cap)\b/;
const FEATURE_NOUN = /\b(tinh nang|chuc nang|man hinh|trang|module|he thong|website|web ?app|ung dung|app|api|crud|dashboard|feature|page|screen|quan ly|dang nhap|dang ky|thanh toan|gio hang|bao cao|phan quyen|luong|flow|form|du an moi|project moi)\b/;
const QUESTION_START = /^(tai sao|vi sao|sao|lam sao|lam the nao|the nao|bao gio|khi nao|o dau|cai gi|gi |co nen|nen|giai thich|cho (minh|toi|tao|t|em|anh) (hoi|biet)|hoi|what|why|how|when|where|which|who|is|are|does|do|can|could|should|explain)\b/;
const QUESTION_END = /(\?|\b(chua|khong|ko|k|hong|a|ha|nhi|nhe|sao|gi|the nao|o dau|bao nhieu|duoc khong|dc khong|phai khong|vay|the|nao|chu))\s*[?.!]*$/;
const OPS = /\b(chay|chay lai|start|restart|khoi dong|dung|stop|tat|run|deploy|cai( dat)?|install|mo|open|kiem tra|check|xem|xoa cache|seed|migrate|build lai|rebuild|commit|backup)\b/;
// Dấu hiệu báo lỗi (đã bỏ dấu): có một trong các từ này → giao đội sửa lỗi
// "loi"/"hong" đứng một mình KHÔNG tính: bỏ dấu thì "lời" (lời chào, trả lời) = "lỗi", "hồng"/"hông" = "hỏng".
// Chỉ tính khi có ngữ cảnh lỗi (bên dưới), hoặc tin gốc có dấu đúng "lỗi"/"hỏng" (BUG_RAW).
const BUG = /\b(fix|fixbug|bug|bugs|(bi|bao|gap|dang|van|con|sua|het|xu ly|khac phuc|thong bao|hay|nhieu|cac|mot so) loi|loi (khi|o|roi|nay|do|gi|ve|hien|xay ra|tai|lien quan)|(bi|da|lai|nut|trang|app|web) hong|hong (roi|het|mat|nang)|crash|error|errors|exception|exceptions|treo|xoc xech|vo layout|vo giao dien|lech|tran ra|bi tran|khong (chay|hoat dong|hien|hien thi|load|tai|luu|gui|mo|vao|nhan|bam|click|dang nhap|dang ky|duoc|work|ket noi|ra)|bi (vo|treo|trang|mat|sai|lech|tran|loi|hong|dung|crash)|hien thi sai|tinh sai|sai (du lieu|so lieu|ket qua|gia|tong|logic)|status (4|5)\d\d|(loi|error) ?(4|5)\d\d|test lai|kiem tra lai|retest|regression|khong on dinh)\b/;
// Tin có dấu: "lỗi", "hỏng" là báo lỗi rõ ràng (không lẫn với "lời", "hồng")
const BUG_RAW = /(^|[^\p{L}])(lỗi|hỏng)(?![\p{L}])/iu;
// Từ có dấu dễ lẫn sau khi bỏ dấu: "lời" (sửa lời chào ≠ sửa lỗi), "hồng" (màu hồng ≠ hỏng) → đổi thành từ trung tính trước
const NOT_BUG_WORDS = s => s.normalize('NFC').replace(/(?<![\p{L}])lời(?![\p{L}])/giu, 'lzi').replace(/(?<![\p{L}])hồng(?![\p{L}])/giu, 'hzng');
const FIX_VERB = /\b(sua|fix|khac phuc|xu ly)\b/;
const EXPLAIN_START = /^(tai sao|vi sao|giai thich|lam sao|lam the nao|why|how|explain)\b/;
const ASSISTANT_PREFIX = /^\/(nhanh|tl|tro-ly|troly|assistant)\b\s*/i;
// Luồng gọn cho tính năng nhỏ: một tài liệu brief.md thay cho spec + thiết kế, Tester chỉ test main case, bỏ bước Docker
const LITE_PREFIX = /^\/(gon|lite)\b\s*/i;

const SMALL = /\b(sua|fix|doi|thay|chinh|update|cap nhat|bug|loi|typo|chinh ta|mau|font|can le|padding|margin|text|chu|icon|logo|rename|doi ten)\b/;

function words(s) { return s.trim().split(/\s+/).filter(Boolean).length; }

function classify(message) {
  const raw = String(message || '').trim();
  if (/^\/(team|feature|doi|ca-doi)\b/i.test(raw)) return { kind: 'feature', forced: true, reason: 'Bạn yêu cầu chạy cả đội (/team).' };
  if (LITE_PREFIX.test(raw)) return { kind: 'feature', forced: true, flow: 'lite', reason: 'Bạn chọn luồng gọn (/gon): Leader viết brief.md → Backend ‖ Frontend → Tester test main case.' };
  if (ASSISTANT_PREFIX.test(raw)) return { kind: 'small', forcedAssistant: true, reason: 'Bạn yêu cầu chỉ để Trợ lý làm (/nhanh).' };
  const p = plain(NOT_BUG_WORDS(raw));
  const n = words(p);
  // Báo lỗi: luôn giao đội (trừ câu hỏi giải thích thuần tuý như "tại sao bị lỗi..." mà không nhờ sửa)
  if ((BUG.test(p) || BUG_RAW.test(raw.normalize('NFC'))) && !(EXPLAIN_START.test(p) && !FIX_VERB.test(p))) {
    return { kind: 'bug', reason: 'Đây là báo lỗi / sửa bug: giao đội sửa lỗi (Tester tái hiện → Leader tìm nguyên nhân → Dev sửa → Tester kiểm lại) để không lọt bug.' };
  }
  const feature = FEATURE_VERB.test(p) && FEATURE_NOUN.test(p);

  const asQuestion = { kind: 'question', reason: 'Đây giống một câu hỏi, Trợ lý trả lời nhanh là đủ.' };
  if (n <= 40 && (/\?\s*$/.test(raw) || /^(tai sao|vi sao|lam sao|lam the nao|giai thich|what|why|how|explain)\b/.test(p))) return asQuestion;
  if (feature) return { kind: 'feature', reason: 'Yêu cầu làm tính năng / màn hình / module mới.' };
  if (n <= 40 && (QUESTION_END.test(p) || QUESTION_START.test(p))) return asQuestion;
  if (n <= 25 && OPS.test(p)) return { kind: 'ops', reason: 'Đây là việc vận hành (chạy, dừng, cài, kiểm tra dự án), Trợ lý làm trực tiếp được.' };
  if (n <= 30 && SMALL.test(p)) return { kind: 'small', reason: 'Đây là sửa nhỏ, Trợ lý sửa trực tiếp nhanh và rẻ hơn chạy cả đội.' };
  if (n >= 15) return { kind: 'feature', reason: 'Yêu cầu khá dài và có thể nhiều phần, chạy cả đội.' };
  return { kind: 'small', reason: 'Yêu cầu ngắn, Trợ lý xử lý trực tiếp.' };
}

const stripForce = message => String(message || '').replace(/^\/(team|feature|doi|ca-doi)\b\s*/i, '').replace(ASSISTANT_PREFIX, '').replace(LITE_PREFIX, '').trim();

module.exports = { classify, stripForce };
