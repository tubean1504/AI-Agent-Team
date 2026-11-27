---
name: ui-testing
description: Kiểm thử giao diện chuẩn bằng Playwright: E2E, so sánh ảnh chụp (visual regression), responsive, accessibility (axe-core), kiểm tra trực quan bằng Playwright MCP. Dùng khi Tester kiểm thử/kiểm lại UI hoặc Frontend viết test UI.
---

# Skill: Kiểm thử UI chuẩn

Bộ công cụ:
| Công cụ | Dùng để |
|---|---|
| **Playwright MCP** (tool `mcp__playwright__*`, đã cấu hình sẵn) | Tự mở trình duyệt, bấm, nhập, chụp màn hình để **xem tận mắt** giao diện |
| **@playwright/test** | Test E2E tự động, chạy lại được |
| `expect(page).toHaveScreenshot()` | So sánh ảnh chụp với ảnh chuẩn (visual regression) |
| **@axe-core/playwright** | Quét lỗi accessibility theo WCAG 2.1 AA |
| Vitest + Testing Library + MSW | Unit test component (Frontend), mock API theo contract |

## 1. Cài đặt (một lần cho dự án, trong thư mục frontend hoặc thư mục e2e riêng)
Mỗi lệnh chạy riêng:
```
npm i -D @playwright/test @axe-core/playwright
npx playwright install chromium
```
Tạo `playwright.config.ts`: `baseURL` = địa chỉ frontend, `webServer` tự chạy backend + frontend nếu được,
`projects` gồm 3 kích thước: **mobile 390×844**, **tablet 768×1024**, **desktop 1280×800**.
Đặt `expect.toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled' }`.

## 2. Kiểm tra trực quan bằng Playwright MCP (làm trước khi viết test)
Với **mỗi màn hình** trong spec (mục 5, UI/UX):
1. `browser_navigate` tới màn hình, rồi `browser_snapshot` để đọc cấu trúc (accessibility tree).
2. `browser_resize` lần lượt 390, 768, 1280 px, rồi `browser_take_screenshot`. Lưu ảnh vào
   `docs/features/<slug>/screenshots/<màn-hình>-<kích-thước>.png`.
3. Đi hết các trạng thái: đang tải, trống, lỗi (tắt backend hoặc dữ liệu sai), thành công, form lỗi validate.
4. Bấm thử bằng bàn phím (Tab/Enter/Esc): thứ tự focus hợp lý, có viền focus, modal đóng được bằng Esc.
5. Xem `browser_console_messages`: **không được có lỗi đỏ** (error) trong console.
6. Đối chiếu với **checklist UI** bên dưới. Mỗi điểm sai thì ghi bug kèm ảnh chụp.

## 3. Checklist UI chuẩn
- [ ] Bố cục không vỡ ở cả 3 kích thước: không tràn ngang, không chữ đè chữ, không cắt mất nút.
- [ ] Căn lề và khoảng cách đều, dùng hệ khoảng cách nhất quán (Tailwind 4/8px); cùng loại phần tử thì cùng kiểu.
- [ ] Cỡ chữ nội dung ≥ 16px; tiêu đề rõ thứ bậc (h1 > h2 > h3).
- [ ] Độ tương phản đạt WCAG AA (axe báo `color-contrast` = 0 lỗi).
- [ ] Vùng bấm ≥ 44×44px trên mobile.
- [ ] Mọi ô nhập có label; lỗi validate hiện cạnh ô, bằng lời dễ hiểu; nút gửi bị khoá khi đang gửi.
- [ ] Có đủ trạng thái loading / trống (có hướng dẫn) / lỗi / thành công (toast).
- [ ] Xoá hoặc thao tác không hoàn tác được thì hỏi xác nhận.
- [ ] Ảnh có `alt`; icon-only button có `aria-label`.
- [ ] Văn bản tiếng Việt hiển thị đúng dấu, không lỗi font; số tiền và ngày theo định dạng Việt Nam.
- [ ] Đúng nội dung và luồng như spec-diagram.md (màn hình & điều hướng).

## 4. Test tự động (bắt buộc cho main case)
```ts
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('MC-01 Thêm sản phẩm thành công', async ({ page }) => {
  await page.goto('/products');
  await page.getByRole('button', { name: 'Tạo mới' }).click();
  await page.getByLabel('Tên sản phẩm').fill('Áo thun');
  await page.getByRole('button', { name: 'Lưu' }).click();
  await expect(page.getByText('Đã lưu')).toBeVisible();
  await expect(page).toHaveScreenshot('products-after-create.png', { mask: [page.getByTestId('created-at')] });
});

test('Trang sản phẩm đạt WCAG 2.1 AA', async ({ page }) => {
  await page.goto('/products');
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations).toEqual([]);
});
```
Quy tắc:
- Tìm phần tử theo thứ tự ưu tiên **getByRole > getByLabel > getByText > getByTestId**. Không dùng CSS/XPath dễ gãy.
- Không dùng `waitForTimeout`; dùng auto-wait và `expect(...).toBeVisible()`.
- Ảnh chuẩn: lần đầu chạy `npx playwright test --update-snapshots` để tạo, **xem lại ảnh bằng mắt** rồi mới coi là chuẩn.
  Dùng `mask` che phần thay đổi theo thời gian (ngày giờ, ID ngẫu nhiên).
- Mỗi test độc lập, tự tạo dữ liệu cần dùng (qua API/seed), không phụ thuộc thứ tự.

## 5. Báo cáo
Trong `test-report.md` thêm các mục:
- Bảng kết quả E2E (pass/fail), kết quả axe (số lỗi theo mức độ), kết quả visual (ảnh khác biệt).
- Bảng checklist UI (đạt/không đạt) cho từng màn hình × kích thước.
- Link ảnh chụp trong `screenshots/`. Bug UI phải có ảnh chụp và ghi kích thước màn hình bị lỗi.
- Lệnh chạy lại: `npx playwright test`, xem báo cáo: `npx playwright show-report`.
