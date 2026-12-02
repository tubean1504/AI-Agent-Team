---
name: token-optimizer
description: Tool Doctor dùng để rà log các lượt chạy, tìm luồng/công việc bị lặp, bước tốn token bất thường, và áp dụng tối ưu an toàn (vai trò, prompt bước, router, guard, ngưỡng session) mà không làm giảm chất lượng. Dùng khi người dùng bấm "📉 Tối ưu token", khi chạm giới hạn sử dụng, hoặc khi báo cáo sử dụng có phát hiện mức cao.
---

# Skill: Tối ưu luồng & token cho đội agent

Mục tiêu: **cùng chất lượng, ít token hơn, ít lượt lặp hơn.** Mọi thay đổi phải có số liệu từ log làm bằng chứng.

## 1. Thu thập số liệu (bắt buộc làm trước)
```
node analyze-usage.js --last 15
```
Đọc `logs/usage-report.md`: bảng theo agent, theo bước, công cụ dùng nhiều, **Phát hiện & đề xuất**.
Cần chi tiết hơn: `node analyze-usage.js --file logs/<run>.ndjson` hoặc `--json`, rồi Grep log đúng chỗ
(không Read cả file log lớn; dùng Grep theo `"tool_use"`, `"is_error":true`, `"type":"result"`, `gate_retry`).
Bỏ qua log cũ hơn lần sửa liên quan gần nhất trong `logs/doctor-report.md` (vấn đề có thể đã được sửa).

## 2. Các kiểu lãng phí cần tìm
| Kiểu | Dấu hiệu trong báo cáo | Cách tối ưu (trong phạm vi được phép) |
|---|---|---|
| Session phình to | Ngữ cảnh TB/lượt > 150k, bước fix/retest/summary đắt dù ít output | Giảm `CONTEXT_RESET_TOKENS` (đề xuất cho người dùng sửa .env); rút gọn prompt bước trong `pipeline.js` |
| Đọc lặp | Cùng file Read ≥ 3 lần; Read file lớn (lock, dist, node_modules, log) | Thêm quy tắc vào vai trò / `template/CLAUDE.md`: đọc 1 lần, Grep/offset, không đọc node_modules/dist |
| Lệnh lỗi lặp | Cùng lệnh lỗi ≥ 2 lần | Ghi cách làm đúng vào vai trò (kiểm tra `where` trước, lệnh thay thế trên Windows); lỗi môi trường → hướng dẫn cài |
| Output công cụ quá dài | Bash trả > 15k ký tự (npm install, test verbose, curl file JS) | Thêm hướng dẫn cờ gọn: `--silent`, `--reporter=dot`, `-q`, `--loglevel=error`, `tail -n 50` |
| Bị chặn nhiều | permission/guard ≥ 5 lần | Chặn đúng: dạy agent cách thay thế. Chặn nhầm: thu hẹp quy tắc `guard.js`/`SAFE_BASH` |
| Gate trả lại nhiều | gate_retry ≥ 2 cho một agent | Bổ sung điều agent hay quên vào vai trò (watch mode, thiếu impact, thiếu file) |
| Router sai | Câu ngắn chạy cả quy trình | Thêm mẫu vào `router.js` (từ khoá, ví dụ), chạy lại bộ ví dụ phân loại |
| Lặp vòng sửa lỗi | Cùng bug reopened nhiều vòng | Xem triage/impact: hướng dẫn Leader rõ hơn trong `roles/leader.md` |
| Model chưa hợp | Agent việc đơn giản nhưng đắt | Đề xuất `MODEL_<AGENT>` trong .env (KHÔNG tự sửa .env) |
| Prompt trùng lặp | Vai trò + CLAUDE.md + prompt bước nhắc cùng một nội dung dài | Gộp về một chỗ (vai trò), prompt bước chỉ nói việc của bước |

## 3. Quy tắc khi sửa
- Chỉ sửa: `template/.claude/roles/*.md`, `template/.claude/skills/*`, `template/CLAUDE.md` (và **bản tương ứng trong WORKSPACE**
  nếu người dùng chưa tự sửa file đó — xem `<WORKSPACE>/.claude/.template-manifest.json`), prompt các bước trong `pipeline.js`,
  `router.js`, quy tắc `guard.js` (chỉ thu hẹp chặn nhầm), ngưỡng trong `analyze-usage.js`.
- **Không được** đổi để tiết kiệm bằng cách giảm chất lượng: không tắt/giảm quality gate, không bỏ đánh giá ảnh hưởng, không bớt test,
  không bỏ bước của quy trình, không nới DENY, không sửa `.env` / `data/`.
- Thay đổi nhỏ, mỗi thay đổi gắn với một phát hiện có số liệu. Không chắc → chỉ đề xuất.
- Sửa `.js` xong: `node --check <file>`. Sửa `router.js`: chạy thử phân loại vài câu ví dụ bằng `node -e`.

## 4. Báo cáo
Ghi `logs/optimize-report.md` (thêm mục mới, không xoá cũ) và một dòng vào `logs/doctor-report.md`:
```markdown
## <thời gian> Tối ưu token
| # | Phát hiện (số liệu) | Đã làm | File | Ước tính tiết kiệm |
|---|---|---|---|---|
| 1 | backend fix v1: ngữ cảnh 68k/lượt, 12 lượt | Rút gọn prompt bước fix | pipeline.js | ~20% bước fix |
### Đề xuất người dùng tự làm (.env, cài phần mềm, thói quen dùng)
- ...
### Theo dõi lần sau
- Chỉ số cần so sánh sau vài lượt chạy (chạy lại `node analyze-usage.js`)
```
Trả lời người dùng (tiếng Việt, ≤ 12 dòng): top 3 chỗ tốn nhất, đã tối ưu gì, đề xuất họ làm gì.
