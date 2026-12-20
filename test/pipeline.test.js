// Test luồng của pipeline.js bằng agent giả (không gọi Claude): thứ tự bước, review spec / test case, điểm dừng duyệt, luồng gọn.
// Chạy: npm test
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const createPipeline = require('../pipeline');
const { verdictOf, FLOWS } = createPipeline;

const LONG = '\n' + 'Nội dung mẫu đủ dài để qua kiểm tra tài liệu không rỗng của công cụ. '.repeat(3) + '\n';
const REVIEW = verdict => `# Review\n\n| # | Loại | Mức | Mục | Nhận xét | Đề xuất |\n|---|---|---|---|---|---|\n| 1 | thiếu | high | AC-02 | thiếu case | thêm |\n| 2 | không hợp lý | medium | FR-01 | rule lạ | đổi |\n${LONG}\nKết luận: ${verdict}\n`;

function setup({ reviewGate = [], specVerdict = 'CẦN SỬA', tcVerdict = 'CẦN SỬA' } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'aidt-ws-'));
  const docs = path.join(ws, '_docs');
  fs.mkdirSync(path.join(ws, '.aidt'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.aidt', 'project.json'), JSON.stringify({ type: 'fullstack', deploy: false }));
  const p = createPipeline({ workspace: ws, templateDir: path.join(__dirname, '..', 'template'), docsDir: docs, deploy: false, reviewGate, docReview: 'off', gateRetries: 0 });
  const calls = [], events = [];
  let slug = null;
  const write = (f, t) => fs.writeFileSync(path.join(docs, 'features', slug, f), t);
  const FILES = {
    ba: () => { write('spec.md', '# Spec' + LONG); write('spec-diagram.md', '# Diagram' + LONG); },
    specreview: () => write('spec-review.md', REVIEW(specVerdict)),
    specfix: () => write('spec.md', '# Spec đã sửa' + LONG),
    brief: () => write('brief.md', '# Brief' + LONG),
    design: () => ['system-design.md', 'db-design.md', 'db-diagram.md', 'api-contract.md', 'plan.md'].forEach(f => write(f, '# ' + f + LONG)),
    build: agent => write(`handoff-${agent}.md`, '# Handoff' + LONG),
    integrate: () => write('handoff-frontend.md', '# Handoff tích hợp' + LONG),
    testplan: () => write('testcases.md', '# TC' + LONG),
    tcreview: () => write('tc-review.md', REVIEW(tcVerdict)),
    test: () => { write('testcases.md', '# TC đã sửa' + LONG); write('tc-review.md', REVIEW(tcVerdict) + '\n## Phản hồi của Tester\n'); write('test-report.md', '# Report' + LONG); },
    summary: () => write('summary.md', '# Summary' + LONG),
  };
  const ctx = {
    send: ev => events.push(ev),
    stopped: () => false,
    exec: async () => ({ code: 0, out: '' }),
    runAgent: async ({ agent, prompt }) => {
      const key = (prompt.match(/# NHIỆM VỤ: bước "([^"]+)"/) || [])[1];
      calls.push(`${key}/${agent}`);
      // ghi file sau 5ms để mtime > startedAt (kiểm tra "fresh")
      await new Promise(r => setTimeout(r, 5));
      FILES[key]?.(agent);
      return { ok: true, sessionId: `s-${agent}` };
    },
  };
  return { p, ctx, calls, events, ws, setSlug: s => { slug = s; }, cleanup: () => fs.rmSync(ws, { recursive: true, force: true }) };
}

test('verdictOf đọc dòng kết luận', () => {
  assert.equal(verdictOf('...\nKết luận: ĐẠT'), 'pass');
  assert.equal(verdictOf('**Kết luận:** CẦN SỬA'), 'fix');
  assert.equal(verdictOf('Ket luan: CAN SUA'), 'fix');
  assert.equal(verdictOf('không có kết luận'), null);
});

test('các luồng có bước review spec + review test case; luồng gọn thì không', () => {
  assert.deepEqual(FLOWS.feature, ['ba', 'specreview', 'design', 'build', 'integrate', 'testplan', 'tcreview', 'test', 'fixloop', 'deploy', 'summary']);
  assert.deepEqual(FLOWS.lite, ['brief', 'build', 'integrate', 'test', 'fixloop', 'summary']);
});

test('luồng đầy đủ: spec CẦN SỬA → BA sửa; test case review trước khi chạy', async () => {
  const t = setup();
  try {
    const st = t.p.create('Làm trang quản lý sản phẩm', { username: 'u' });
    t.setSlug(st.slug);
    await t.p.execute(t.ctx, st);
    const order = t.calls.filter(c => !c.startsWith('build/'));
    assert.deepEqual(order, ['ba/ba', 'specreview/leader', 'specfix/ba', 'design/leader', 'integrate/frontend', 'testplan/tester', 'tcreview/leader', 'test/tester', 'summary/leader']);
    assert.equal(t.calls.filter(c => c.startsWith('build/')).length, 2);
    assert.equal(t.p.load(st.slug).status, 'done');
    const notes = t.events.filter(e => e.type === 'note').map(e => e.text).join('\n');
    assert.match(notes, /review spec: CẦN SỬA \(1 thiếu, 1 không hợp lý · 1 mức high\)/);
    assert.match(notes, /review test case: CẦN SỬA/);
  } finally { t.cleanup(); }
});

test('spec ĐẠT → không chạy bước BA sửa spec', async () => {
  const t = setup({ specVerdict: 'ĐẠT', tcVerdict: 'ĐẠT' });
  try {
    const st = t.p.create('Làm form liên hệ', null);
    t.setSlug(st.slug);
    await t.p.execute(t.ctx, st);
    assert.ok(!t.calls.includes('specfix/ba'));
    assert.equal(t.p.load(st.slug).status, 'done');
  } finally { t.cleanup(); }
});

test('điểm dừng duyệt spec nằm SAU review của Leader; góp ý → BA làm lại + Leader review lại', async () => {
  const t = setup({ reviewGate: ['ba'], specVerdict: 'ĐẠT', tcVerdict: 'ĐẠT' });
  try {
    let st = t.p.create('Làm trang đăng nhập', null);
    t.setSlug(st.slug);
    await t.p.execute(t.ctx, st);
    assert.deepEqual(t.calls, ['ba/ba', 'specreview/leader']);
    const end = t.events.filter(e => e.type === 'pipeline_end').pop();
    assert.equal(end.reviewStage, 'ba');
    assert.ok(end.files.includes('spec-review.md'));
    // Người dùng góp ý → làm lại ba + specreview rồi dừng duyệt lại
    st = t.p.load(st.slug); st.resumed = true; st.reviseNote = 'Thêm đăng nhập bằng Google';
    t.calls.length = 0;
    await t.p.execute(t.ctx, st);
    assert.deepEqual(t.calls, ['ba/ba', 'specreview/leader']);
    assert.equal(t.p.load(st.slug).status, 'review');
    // Duyệt → chạy tiếp tới hết
    st = t.p.load(st.slug); st.resumed = true;
    t.calls.length = 0;
    await t.p.execute(t.ctx, st);
    assert.equal(t.calls[0], 'design/leader');
    assert.equal(t.p.load(st.slug).status, 'done');
  } finally { t.cleanup(); }
});

test('luồng gọn: brief → build → test → summary, prompt có ghi chú luồng gọn', async () => {
  const t = setup({ reviewGate: [] });
  const prompts = [];
  const orig = t.ctx.runAgent;
  t.ctx.runAgent = async a => { prompts.push(a.prompt); return orig(a); };
  try {
    const st = t.p.create('Thêm cột ghi chú vào đơn hàng', null, 'lite');
    t.setSlug(st.slug);
    await t.p.execute(t.ctx, st);
    assert.deepEqual(t.calls.filter(c => !c.startsWith('build/')), ['brief/leader', 'integrate/frontend', 'test/tester', 'summary/leader']);
    assert.ok(prompts.every(x => x.includes('LUỒNG GỌN')));
    assert.match(prompts.find(x => x.includes('bước "test"')), /chỉ các MAIN CASE/);
    assert.equal(t.p.load(st.slug).status, 'done');
  } finally { t.cleanup(); }
});

test('vòng sửa lỗi: triage → fix → Leader ‖ BA review ảnh hưởng độc lập → retest; lịch sử trạng thái bug', async () => {
  const t = setup({ specVerdict: 'ĐẠT', tcVerdict: 'ĐẠT' });
  const prompts = {};
  const orig = t.ctx.runAgent;
  let bugFile = null;
  const bug = () => JSON.parse(fs.readFileSync(bugFile, 'utf8'));
  const put = b => fs.writeFileSync(bugFile, JSON.stringify(b, null, 2));
  t.ctx.runAgent = async a => {
    const key = (a.prompt.match(/# NHIỆM VỤ: bước "([^"]+)"/) || [])[1];
    prompts[key] = a.prompt;
    const r = await orig(a);
    const dir = path.dirname(bugFile);
    if (key === 'test') {
      fs.mkdirSync(dir, { recursive: true });
      put({ id: 'BUG-001', title: 'Tổng tiền sai khi có giảm giá', status: 'open', severity: 'high', reporter: 'tester', steps: 'Thêm mã giảm giá rồi đặt hàng' });
    }
    if (key === 'triage') {
      fs.writeFileSync(path.join(dir, '..', 'triage-round-1.md'), '# Triage' + LONG);
      put({ ...bug(), status: 'assigned', assignee: 'backend', rootCause: 'calcTotal cộng phí ship trước khi trừ giảm giá', reproduce: 'Đơn 100k, mã 10%, phí ship 20k → ra 108k thay vì 110k', fixGuidance: 'Sửa thứ tự trong calcTotal, thêm test giảm giá + phí ship' });
    }
    if (key === 'fix') {
      fs.writeFileSync(path.join(dir, '..', 'impact-round-1-backend.md'), '# Impact' + LONG);
      put({ ...bug(), status: 'fixed', fixNote: 'Nguyên nhân: thứ tự tính. Tái hiện: test order-total. Cách sửa: đổi thứ tự trong calcTotal.',
        impact: { risk: 'medium', changed: ['backend/src/order.js#calcTotal'], affected: ['GET /api/orders/:id'], affectedFeatures: ['Đặt hàng', 'Báo cáo doanh thu'], contractChanged: false, retestCases: ['TC-01'] },
        lessonCheck: { similar: [], action: 'none', lesson: '', sameIssueElsewhere: 'Grep calcTotal/discount: không còn chỗ nào tính tương tự', note: 'lỗi thứ tự đơn lẻ' } });
    }
    if (key === 'impactreview') fs.writeFileSync(path.join(dir, '..', 'impact-review-round-1.md'), '# Review ảnh hưởng' + LONG + '\nKết luận: ĐẠT\n');
    if (key === 'coverage') fs.writeFileSync(path.join(dir, '..', 'coverage-round-1.md'), '# Coverage' + LONG);
    if (key === 'retest') { put({ ...bug(), status: 'verified', retest: 'TC-01 đạt' }); fs.writeFileSync(path.join(dir, '..', 'test-report.md'), '# Report vòng 1' + LONG); }
    return r;
  };
  try {
    const st = t.p.create('Làm giỏ hàng', null);
    t.setSlug(st.slug);
    bugFile = path.join(t.ws, '_docs', 'features', st.slug, 'bugs', 'BUG-001.json');
    await t.p.execute(t.ctx, st);
    const loop = t.calls.slice(t.calls.indexOf('test/tester') + 1);
    assert.deepEqual(loop.slice(0, 2), ['triage/leader', 'fix/backend']);
    assert.deepEqual(loop.slice(2, 4).sort(), ['coverage/ba', 'impactreview/leader']);
    assert.deepEqual(loop.slice(4), ['retest/tester', 'summary/leader']);
    assert.equal(t.p.load(st.slug).status, 'done');
    assert.match(prompts.fix, /"fixing"/);
    assert.match(prompts.fix, /SCAN NGANG/);
    assert.match(prompts.retest, /impact-review-round-1\.md/);
    assert.match(prompts.retest, /coverage-round-1\.md/);
    // công cụ ghi lịch sử trạng thái thay agent (agent giả không ghi history)
    assert.deepEqual(bug().history.map(h => h.status), ['open', 'assigned', 'fixed', 'verified']);
  } finally { t.cleanup(); }
});

test('trạng thái bug viết tiếng Việt được chuẩn hoá (đang fix, đang test lại, fix xong đợi test)', () => {
  const createBugs = require('../bugs');
  assert.equal(createBugs.normStatus('đang sửa'), 'fixing');
  assert.equal(createBugs.normStatus('đang test lại'), 'retesting');
  assert.equal(createBugs.normStatus('Fix xong, đợi test'), 'fixed');
});
