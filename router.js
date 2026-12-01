// Phân loại yêu cầu trước khi chạy cả đội (rẻ, chạy tức thì, không tốn token).
//   question → câu hỏi / hỏi trạng thái          → Trợ lý trả lời (không chạy quy trình)
//   ops      → chạy / dừng / cài / mở dự án        → Trợ lý làm (không chạy quy trình)
//   small    → sửa nhỏ, đổi chữ, đổi màu, 1 lỗi    → Trợ lý làm (không chạy quy trình)
//   feature  → tính năng / màn hình / module mới   → chạy cả đội BA → … → Tester
// Người dùng luôn có thể ép chạy cả đội: bắt đầu tin nhắn bằng "/team" (hoặc bấm nút "Vẫn chạy cả đội").
'use strict';

const plain = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

const FEATURE_VERB = /\b(lam|xay( dung)?|tao|them|phat trien|viet|code|build|implement|develop|create|add|thiet ke|bo sung|nang cap)\b/;
const FEATURE_NOUN = /\b(tinh nang|chuc nang|man hinh|trang|module|he thong|website|web ?app|ung dung|app|api|crud|dashboard|feature|page|screen|quan ly|dang nhap|dang ky|thanh toan|gio hang|bao cao|phan quyen|luong|flow|form|du an moi|project moi)\b/;
const QUESTION_START = /^(tai sao|vi sao|sao|lam sao|lam the nao|the nao|bao gio|khi nao|o dau|cai gi|gi |co nen|nen|giai thich|cho (minh|toi|tao|t|em|anh) (hoi|biet)|hoi|what|why|how|when|where|which|who|is|are|does|do|can|could|should|explain)\b/;
const QUESTION_END = /(\?|\b(chua|khong|ko|k|hong|a|ha|nhi|nhe|sao|gi|the nao|o dau|bao nhieu|duoc khong|dc khong|phai khong|vay|the|nao|chu))\s*[?.!]*$/;
const OPS = /\b(chay|chay lai|start|restart|khoi dong|dung|stop|tat|run|deploy|cai( dat)?|install|mo|open|kiem tra|check|xem|xoa cache|seed|migrate|build lai|rebuild|commit|backup)\b/;
const SMALL = /\b(sua|fix|doi|thay|chinh|update|cap nhat|bug|loi|typo|chinh ta|mau|font|can le|padding|margin|text|chu|icon|logo|rename|doi ten)\b/;

function words(s) { return s.trim().split(/\s+/).filter(Boolean).length; }

function classify(message) {
  const raw = String(message || '').trim();
  if (/^\/(team|feature|doi|ca-doi)\b/i.test(raw)) return { kind: 'feature', forced: true, reason: 'Bạn yêu cầu chạy cả đội (/team).' };
  const p = plain(raw);
  const n = words(p);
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

const stripForce = message => String(message || '').replace(/^\/(team|feature|doi|ca-doi)\b\s*/i, '').trim();

module.exports = { classify, stripForce };
