// Test phân loại yêu cầu (router.js). Chạy: npm test  (hoặc node --test test/)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify, stripForce } = require('../router');

const kind = m => classify(m).kind;

test('báo lỗi rõ ràng → bug', () => {
  for (const m of [
    'trang đăng nhập bị lỗi',
    'lỗi không lưu được sản phẩm',
    'nút thanh toán hỏng rồi',
    'fix bug giỏ hàng',
    'sửa lỗi hiển thị giá',
    'gọi API trả về lỗi 500',
    'trang chủ không hiển thị ảnh',
    'bi loi khi bam luu',           // gõ không dấu, có ngữ cảnh lỗi
    'form gap loi o buoc 2',
    'test lại màn hình đơn hàng',
  ]) assert.equal(kind(m), 'bug', m);
});

test('"lời", "hồng" không bị nhầm là lỗi', () => {
  for (const m of [
    'đổi nút sang màu hồng',
    'sửa lời chào trên trang chủ',
    'thêm câu trả lời mẫu cho FAQ',
    'đổi lời nhắn chào mừng',
  ]) assert.notEqual(kind(m), 'bug', m);
});

test('"không"/"hông" vẫn hoạt động như trước', () => {
  assert.equal(kind('nút lưu không hoạt động'), 'bug');
  assert.equal(kind('chạy được hông'), 'question');
});

test('câu hỏi giải thích lỗi (không nhờ sửa) → không chạy đội sửa lỗi', () => {
  assert.notEqual(kind('tại sao bị lỗi 500 vậy'), 'bug');
});

test('tính năng / câu hỏi / vận hành / sửa nhỏ', () => {
  assert.equal(kind('làm trang đăng nhập'), 'feature');
  assert.equal(kind('làm sao để chạy dự án?'), 'question');
  assert.equal(kind('chạy lại server'), 'ops');
  assert.equal(kind('đổi màu nút sang xanh'), 'small');
});

test('lệnh ép: /team, /nhanh, /gon', () => {
  assert.deepEqual([kind('/team đổi màu'), classify('/team đổi màu').forced], ['feature', true]);
  const n = classify('/nhanh trang bị lỗi');
  assert.equal(n.kind, 'small');
  assert.equal(n.forcedAssistant, true);
  const g = classify('/gon thêm cột ghi chú vào đơn hàng');
  assert.equal(g.kind, 'feature');
  assert.equal(g.flow, 'lite');
  assert.equal(stripForce('/gon thêm cột ghi chú'), 'thêm cột ghi chú');
  assert.equal(stripForce('/team làm trang'), 'làm trang');
});
