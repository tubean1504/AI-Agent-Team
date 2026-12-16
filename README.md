# AI Dev Team

Ứng dụng chat chạy trên máy bạn. Bạn nhập yêu cầu, đội agent (BA → Leader → Backend + Frontend → Tester)
tự phân tích, viết code, ghép, kiểm thử và báo tiến độ trực tiếp. Nếu chính công cụ gặp lỗi,
**Tool Doctor** tự điều tra và sửa. Có màn hình đăng nhập (mật khẩu hoặc passkey) và quản lý người dùng.

## Cần có (Windows, macOS, Linux/Ubuntu)
- Node.js 18 trở lên (https://nodejs.org · macOS: `brew install node` · Ubuntu: NodeSource hoặc `nvm`)
- Claude Code đã cài, `claude --version` chạy được (https://docs.claude.com/en/docs/claude-code/setup)
- Token lấy bằng `claude setup-token`
- Nên có: Git (checkpoint), Docker (chạy dự án bằng Docker)

## Chạy lần đầu
| | Windows | macOS | Linux / Ubuntu |
|---|---|---|---|
| Khởi động | Nhấp đúp **start.cmd** | Nhấp đúp **start.command** (hoặc `bash start.sh` trong Terminal) | `bash start.sh` |
| Máy không màn hình | | | `bash start.sh --no-browser` |

1. Chạy lệnh khởi động. Lần đầu nó tạo file `.env` và mở trình soạn thảo (Linux không màn hình: `nano .env`).
2. Dán token vào `CLAUDE_CODE_OAUTH_TOKEN=` (tuỳ chọn: `WORKSPACE=` là thư mục project của bạn). Lưu lại.
3. Chạy lệnh khởi động lần nữa. Cửa sổ dòng lệnh in ra **tài khoản super admin mặc định**:
   ```
   ★ Đã tạo SUPER ADMIN mặc định
     Tên đăng nhập: admin
     Mật khẩu:      xxxxxxxxxx
   ```
   Mật khẩu này cũng được lưu ở `data/admin-initial-password.txt` (file tự xoá sau khi bạn đổi mật khẩu).
4. Trình duyệt mở **http://localhost:3000**. Đăng nhập bằng `admin` và mật khẩu trên, rồi đổi mật khẩu theo yêu cầu.

- macOS lần đầu nhấp đúp `start.command` có thể bị chặn "không xác định nhà phát triển": chuột phải → **Open**,
  hoặc chạy `chmod +x start.command start.sh` rồi thử lại.
- **Máy chủ Ubuntu từ xa**: app chỉ nghe trên máy chủ (`127.0.0.1`). Trên máy bạn chạy
  `ssh -L 3000:localhost:3000 <user>@<máy-chủ>` rồi mở http://localhost:3000 (passkey vẫn dùng được).
  Có thể đặt `HOST=0.0.0.0` để mở ra mạng nhưng không khuyến khích (passkey không dùng được qua http).

## Tự khởi động cùng máy
| | Bật | Tắt | Cơ chế |
|---|---|---|---|
| Windows | nhấp đúp `autostart-on.cmd` | `autostart-off.cmd` | Shortcut trong thư mục Startup, cửa sổ thu nhỏ |
| macOS | `bash autostart-on.sh` | `bash autostart-off.sh` | LaunchAgent `~/Library/LaunchAgents/com.aidevteam.app.plist`, log ở `logs/autostart.log` |
| Linux | `bash autostart-on.sh` | `bash autostart-off.sh` | systemd user service `ai-dev-team` (log: `journalctl --user -u ai-dev-team -f`); không có systemd thì dùng Autostart của màn hình |

- Kiểm tra trạng thái: `node autostart.js status`.
- Ubuntu server chạy cả khi chưa ai đăng nhập: `sudo loginctl enable-linger $USER` (một lần).
- Khi tự khởi động, app không tự mở trình duyệt. Muốn dùng thì mở `http://localhost:3000`.
- Nếu app đang chạy mà bạn chạy thêm lệnh khởi động, lần chạy mới chỉ báo "đã đang chạy" rồi thoát, không chạy trùng.
- Đổi đường dẫn Node/Claude (vd cài lại bằng nvm): chạy lại `autostart-on` để cập nhật PATH đã lưu.

## Đăng nhập & người dùng
| Chức năng | Ai dùng được | Ở đâu |
|---|---|---|
| Đăng nhập bằng mật khẩu | Mọi người | Màn hình đăng nhập |
| Đăng nhập bằng **Passkey** (vân tay / khuôn mặt / PIN) | Ai đã thêm passkey | Màn hình đăng nhập → "Đăng nhập bằng Passkey" |
| Thêm/xoá passkey, đổi mật khẩu | Mọi người | Menu tên mình → 🔐 Tài khoản & Passkey |
| Tạo user, đặt lại mật khẩu, xoá user | **Chỉ Super Admin** | Menu tên mình → 👥 Quản lý người dùng |

- User mới và user vừa được đặt lại mật khẩu đều phải đổi mật khẩu ở lần đăng nhập đầu.
- Đăng nhập sai 5 lần sẽ bị khoá 5 phút. Phiên đăng nhập kéo dài 7 ngày; đổi mật khẩu sẽ đăng xuất các phiên cũ.
- Passkey chỉ hoạt động khi mở bằng **http://localhost:3000** (không dùng 127.0.0.1).
- Hệ thống luôn phải còn ít nhất 1 Super Admin.
- **Quên mật khẩu admin:** tắt server, đổi tên file `data/users.json`, rồi chạy lại lệnh khởi động.
  Một admin mới sẽ được tạo (danh sách user cũ nằm trong file đã đổi tên).

## 🐞 Báo lỗi → đội sửa lỗi (không để Trợ lý tự sửa)
- Tin nhắn có dấu hiệu lỗi (lỗi, bug, fix, không chạy / không hoạt động, bị lệch / vỡ / xộc xệch, sai số liệu, lỗi 500, test lại, kiểm tra lại…) ở **cả hai chế độ**
  đều chạy **luồng sửa lỗi** của đội: **Tester tái hiện** (mỗi lỗi thành `bugs/BUG-xxx.json`, chưa tái hiện được vẫn ghi để Leader điều tra)
  → **Leader** tìm nguyên nhân, giao việc → **Backend/Frontend** sửa + đánh giá ảnh hưởng + bài học → **Tester kiểm lại** (lặp đến khi hết bug) → **Leader** tổng kết.
  Bỏ qua BA và thiết kế nên nhanh hơn chạy cả quy trình. Tài liệu ở `docs/features/<ngày>-sua-loi-.../`.
- Gửi kèm ảnh chụp màn hình lỗi (📎 / Ctrl+V) để Tester tái hiện đúng.
- Chỉ muốn Trợ lý xem nhanh (không qua đội): gõ `/nhanh` ở đầu tin nhắn. Muốn chạy cả quy trình từ BA: gõ `/team`.
- Câu hỏi giải thích ("tại sao bị lỗi…", "giải thích lỗi…") mà không nhờ sửa thì Trợ lý trả lời.

## Quy trình đội agent
Mỗi thành viên chạy trong **một session Claude riêng**. Họ không nói chuyện trực tiếp với nhau mà
**bàn giao bằng tài liệu** trong `<WORKSPACE>\docs\features\<ngày-tên-tính-năng>\`:

| Bước | Ai | Đọc | Viết |
|---|---|---|---|
| 1. Phân tích | BA | task.md | spec.md |
| 2. Thiết kế | Leader (skill *system-design*, *database-design*) | spec.md | system-design.md, db-design.md, api-contract.md, plan.md |
| 3. Xây dựng (song song) | Backend ‖ Frontend | thiết kế + plan | code, handoff-backend.md / handoff-frontend.md (+ công cụ tự chạy test/build) |
| 4. Ghép UI + API | Frontend | handoff-backend.md | bugs/BUG-xxx.json (nếu lỗi) |
| 5. Kiểm thử | Tester | spec, contract, handoff | testcases.md, test-report.md, bugs/BUG-xxx.json |
| 6. Vòng sửa lỗi (lặp đến khi hết bug) | Leader → Backend/Frontend → Tester | bugs/*.json | Leader: root cause + assign (triage-round-N.md) · Dev: sửa + **đánh giá ảnh hưởng** (impact-round-N-*.md, skill *impact-analysis*) · Tester: test lại theo đánh giá → Verified/Reopened, bug mới → vòng sau |
| 7. Docker | DevOps | thiết kế, handoff, code | docker-compose.yml, Dockerfile, DEPLOY.md, deploy-report.md |
| 8. Tổng kết | Leader | tất cả | summary.md |

- Mỗi người **giữ session của mình** suốt quy trình. Ví dụ Leader nhớ thiết kế của mình khi phân tích bug.
- Trạng thái lưu trong `pipeline.json`. Nếu bị dừng hoặc lỗi giữa chừng, bấm **▶ Tiếp tục quy trình**:
  quy trình chạy tiếp từ bước dở và bỏ qua các bước đã xong.
- Vai trò của từng người nằm ở `<WORKSPACE>\.claude\roles\*.md`, skill của Leader ở `<WORKSPACE>\.claude\skills\`.
  Bạn có thể sửa các file này để điều chỉnh cách làm việc.
- Model riêng cho từng người: điền `MODEL_LEADER=opus`, `MODEL_BACKEND=sonnet`... trong `.env`.
- Hoặc chọn nhanh cả bộ bằng `MODEL_PRESET`: `quality` (mặc định, mọi vai dùng model mặc định) · `balanced` (Leader opus, còn lại sonnet)
  · `economy` (Leader/Dev/Tester sonnet, BA/DevOps haiku). `MODEL_<VAI>` riêng luôn được ưu tiên hơn preset.
  Đổi preset xong nên chạy vài case đánh giá (mục "📏 Đánh giá chất lượng") để chắc chất lượng không giảm.

## 📂 Nhiều dự án + hồ sơ dự án
- Bấm vào **tên dự án ở góc trên bên trái** để mở cửa sổ Dự án: chọn dự án đang làm, **thêm dự án** (Super Admin: tên + thư mục tuyệt đối,
  chưa có thì tự tạo), bỏ khỏi danh sách (không xoá file). Mọi việc của đội agent (code, tài liệu, bug, bài học, Docker, lịch sử, eval) theo **dự án đang chọn**.
  Dự án "Mặc định (.env)" luôn có = `WORKSPACE` trong `.env`. Đổi dự án không cần khởi động lại, chỉ cần không có việc đang chạy.
- **Hồ sơ dự án** `.aidt/project.json` (sửa ngay trong cửa sổ Dự án): loại dự án `fullstack` · `api-only` · `frontend-only` · `bot` (LINE/Slack/webhook) · `mobile` · `library` (thư viện/CLI),
  thư mục từng phần (vd `apps/api`), cách kiểm thử (`web`/`api`/`mobile`/`cli`), có Docker không, DB, stack, ghi chú.
  Quy trình tự điều chỉnh: chỉ chạy Backend/Frontend có trong dự án, bỏ bước ghép UI + API khi chỉ có một phần, quality gate chạy đúng thư mục,
  Tester dùng vai trò phù hợp (`tester-api.md` cho API/bot/CLI, `tester-mobile.md` cho app mobile), dự án bot dùng skill `bot-webhook`.
- Dự án chưa có hồ sơ: **BA tự đề xuất** `.aidt/project.json` ở lượt đầu; bạn xem và duyệt cùng spec ở điểm dừng duyệt.
- Dự án có sẵn `CLAUDE.md` riêng: bản gốc được giữ ở `CLAUDE.project.md`, agent đọc và ưu tiên quy tắc riêng đó.

## 📊 Trung tâm điều hành (`/control`)

Mở bằng nút **📊 Trung tâm điều hành** ở đầu trang chat (hoặc `http://localhost:3000/control`). Trang tự cập nhật vài giây một lần.
- **Tổng quan**: tính năng đang làm và từng bước; việc đang chờ bạn (lệnh rủi ro, câu hỏi, đề xuất, giả định, cảnh báo môi trường) trả lời ngay tại chỗ; trạng thái từng agent; quyết định gần đây; chi phí hôm nay so với ngân sách; phần mềm có trên máy.
- **Cần bạn xử lý**: lọc theo loại; xem đề xuất của agent, nhận định của Leader/BA, bảng phương án được/mất; chọn phương án hoặc trả lời khác; duyệt/từ chối lệnh rủi ro. Mục chặn tiến độ: trả lời xong bấm **Tiếp tục**.
- **Hoạt động agent**: từng agent đang làm gì (đọc/sửa file nào, chạy lệnh gì, lỗi, chờ duyệt), danh sách việc agent tự lập, việc trong plan.md, câu hỏi/đề xuất agent đã nêu, file đã sửa (+/− dòng), token và chi phí.

## 💰 Giới hạn chi phí, thời gian và che secret

- `DAILY_BUDGET_USD` (mặc định 0 = tắt): ngân sách Claude mỗi ngày cho một dự án. Hết ngân sách thì quy trình **tạm dừng chờ bạn**; bấm Tiếp tục = đồng ý chạy vượt cho lượt đó.
- `STEP_TIMEOUT_MIN` (mặc định 90): một lượt agent chạy quá số phút này (treo, lặp) thì bị dừng.
- `STEP_MAX_TURNS` (mặc định 0 = không giới hạn): số lượt tối đa của agent trong một bước.
- Log và luồng gửi trình duyệt tự **che secret**: token Claude/GitHub/AWS/Stripe/Slack, `Bearer ...`, `*_PASSWORD=`, `*_TOKEN=`, `*_KEY=`, private key.
- Công cụ kiểm tra phần mềm có trên máy (Node, PHP, Composer, Python, Java, Go, Rust, .NET, Git, MySQL, Docker và engine, Flutter) lúc khởi động; agent được báo để chọn stack phù hợp, thiếu thì ghi câu hỏi thay vì tự cài.

## 📬 Câu hỏi, đề xuất, giả định của đội (hộp việc)

- Agent gặp điều chưa rõ, muốn làm khác spec/thiết kế, hoặc phải tự giả định: ghi một mục vào hộp việc (`inbox/` của tính năng) rồi **làm tiếp theo đề xuất của mình**, không dừng chờ.
- Câu hỏi nghiệp vụ gửi **BA**, kỹ thuật và đề xuất lệch thiết kế gửi **Leader**. Sau mỗi bước, BA/Leader tự quyết những gì trong thẩm quyền; chỉ chuyển **bạn** khi đổi phạm vi, hạ tầng, dữ liệu đang có, chi phí, bảo mật hoặc quy tắc nghiệp vụ chưa có. Giả định luôn gửi bạn xác nhận.
- Trong khung chat hiện thẻ **📬 việc cần bạn xem**: đề xuất của agent, nhận định của Leader/BA, các phương án; bấm chọn hoặc trả lời khác. Câu trả lời được đưa vào nhiệm vụ của các bước sau.
- Chỉ mục **Chặn tiến độ** mới làm quy trình tạm dừng (⏸ Đội đang chờ bạn); trả lời xong bấm **Tiếp tục**.
- **Lệnh rủi ro** (xoá/dựng lại database, `DROP`/`TRUNCATE`, xoá volume Docker): guard tạm dừng và hỏi bạn. Cho phép thì agent được chạy đúng lệnh đó một lần; từ chối thì agent làm cách khác.

## 📚 Tài liệu của đội nằm ngoài dự án (không commit nhầm)

- Spec, thiết kế, bug, test, bài học, tổng quan dự án lưu ở **`project-docs/<tên-dự-án>-<id>/`** trong thư mục công cụ (đã git-ignore), không nằm trong dự án: `features/<slug>/`, `lessons/`, `overview/`, `devops.json`, `deploy-report.md`. Đường dẫn lưu cùng dự án trong `projects.json` (`docsPath`, sửa tay được). Dự án mặc định dùng `project-docs/default/`.
- Trên giao diện, các tài liệu này hiện ở mục **📚 Tài liệu của đội (ngoài dự án)** đầu cây thư mục (đường dẫn `@docs/...`).
- Dự án cũ: lần chạy đầu sau khi cập nhật, công cụ tự chuyển `docs/features`, `docs/lessons`, `docs/overview`, `docs/devops.json`, `docs/deploy-report.md` ra ngoài. Tài liệu riêng của dự án trong `docs/` giữ nguyên.
- Checkpoint: tài liệu có kho riêng `project-docs/<dự án>/.aidt-git` (trang Lịch sử làm việc đọc từ đây; lịch sử tài liệu trước khi chuyển vẫn nằm trong kho checkpoint cũ của dự án).
- Dự án có git: công cụ tự thêm `.claude/`, `.aidt/`, `.aidt-git/`, `CLAUDE.md`, `CLAUDE.project.md`, `.mcp.json` vào **`.git/info/exclude`** (chỉ trên máy này, không sửa `.gitignore`). File nào dự án đã commit từ trước (vd `CLAUDE.md` gốc) thì git vẫn theo dõi: giao diện cảnh báo một lần kèm lệnh `git rm --cached` nếu muốn bỏ theo dõi.

## 🔍 Nhận dự án có sẵn: Leader + BA phân tích

Khi **thêm dự án đã có code** (tích ô "🔍 Thư mục đã có code" và "Chọn dự án này ngay"), sau khi tải lại trang công cụ tự chạy luồng phân tích, **không sửa code**:

1. **Leader** đọc cấu trúc code → `docs/overview/code-structure.md`: các phần của dự án, sơ đồ kiến trúc, cây thư mục, route/API/màn hình, DB, cách chạy/test, quy ước code, nợ kỹ thuật. Chưa có hồ sơ dự án thì tạo `.aidt/project.json` theo code thật.
2. **BA** đọc tài liệu có sẵn (README, docs/...) + code → `overview/spec-overview.md`: mục đích, vai trò người dùng, danh sách chức năng (có bằng chứng file/route), luồng nghiệp vụ, màn hình, dữ liệu, tích hợp, **câu hỏi mở**.

Các tính năng / sửa lỗi sau đó: mọi agent được nhắc đọc 2 file này trước nên nắm dự án nhanh và ít tốn token hơn. Code đổi nhiều thì vào **📂 Dự án → 🔍 Phân tích dự án** để chạy lại (tài liệu cũ được cập nhật, không viết lại từ đầu).

## 📎 Gửi kèm ảnh chụp màn hình / PDF
- Trong ô nhập: bấm **📎**, hoặc **dán** ảnh vừa chụp (Windows: `Win + Shift + S` rồi `Ctrl + V`; macOS: `Cmd + Ctrl + Shift + 4` rồi `Cmd + V`), hoặc **kéo thả** tệp vào khung nhập.
- Nhận ảnh PNG, JPG, GIF, WebP và PDF; tối đa 10 MB mỗi tệp, 8 tệp mỗi tin nhắn. Bấm ✕ trên ảnh để bỏ trước khi gửi.
- Tệp lưu ở `<dự án>/.aidt/uploads/` (không vào git). Agent nhận đường dẫn và mở ảnh để xem, ví dụ: gửi ảnh giao diện lỗi kèm "nút Thanh toán bị lệch như ảnh".

## 🕘 Lịch sử trò chuyện
- Nút **🕘 Lịch sử** trên thanh trên cùng: danh sách các cuộc trò chuyện của bạn trong **dự án đang chọn**: mở lại để xem và nhắn tiếp
  (Trợ lý tiếp tục đúng session của cuộc đó), đổi tên, xoá. **+ Trò chuyện mới** không còn làm mất cuộc cũ.
- Lịch sử tách theo dự án và theo người dùng, lưu ở `chats/<dự án>/<người dùng>/` cạnh server.js (không nằm trong thư mục dự án,
  agent không đọc được, người dùng khác không xem được). Đổi dự án → tự mở cuộc gần nhất của dự án đó.

## 🔍 Điểm dừng duyệt (REVIEW_GATE)
- Sau bước **BA (spec)** và **Leader (thiết kế)**, quy trình tạm dừng để bạn xem tài liệu. Sửa ở đây rẻ hơn nhiều so với sau khi đã code.
- Bấm **✅ Duyệt & chạy tiếp**, hoặc nhập góp ý rồi bấm **✏️ Làm lại theo góp ý** (agent sửa tài liệu theo góp ý, xong lại dừng để bạn duyệt).
- `.env`: `REVIEW_GATE=ba,design` (mặc định) · `REVIEW_GATE=ba` (chỉ duyệt spec) · `REVIEW_GATE=off` (chạy thẳng như trước).

## 🧐 Reviewer độc lập chấm tài liệu (DOC_REVIEW)
- Sau bước BA và thiết kế, một reviewer riêng (model nhanh `haiku`, không có công cụ, không sửa file) chấm theo `review-rubric.md`
  và ghi `review-ba.md` / `review-design.md` (điểm /10, danh sách vấn đề + cách sửa). Bạn xem file này ngay ở điểm dừng duyệt.
- `DOC_REVIEW=warn` (mặc định: chỉ báo) · `strict` (chưa đạt thì trả lại agent sửa, tính vào `GATE_RETRIES`) · `off`.
- Ngưỡng đạt: `REVIEW_MIN_SCORE=7` (và không có lỗi mức high). Đổi model reviewer: `MODEL_REVIEWER=sonnet`. Sửa tiêu chí trong `review-rubric.md`.

## 📏 Đánh giá chất lượng đội agent (eval)
- `node eval.js` (hoặc mở `/api/eval` khi đã đăng nhập) → `logs/eval-report.md`: tỉ lệ hoàn thành, số vòng sửa, bug, bug mở lại,
  số lần gate trả lại, điểm reviewer, AC đạt, chi phí, model đã dùng, gom theo **phiên bản** đội agent
  (tự đổi khi `pipeline.js`, vai trò, `CLAUDE.md`, `review-rubric.md` thay đổi) để so sánh trước/sau mỗi lần chỉnh.
- Bộ case mẫu trong `eval/cases/`: nhắn `/team [eval:todo-crud] <task trong file>`; xong quy trình Leader ghi `eval-result.json`
  chấm từng tiêu chí kèm bằng chứng. Xem `eval/README.md`.

## Vòng sửa lỗi đến khi hết bug
```
Tester test → có bug ─► Leader: root cause + giao đúng người ─► Dev sửa + đánh giá ảnh hưởng ─► Tester test lại theo đánh giá
                 ▲                                                                                   │
                 └──────────── còn bug (mở lại hoặc bug mới) ◄──────────────────────────────────────┘
                                                hết bug ─► DevOps ─► Tổng kết
```
- Sau khi sửa, Backend/Frontend **bắt buộc** đánh giá ảnh hưởng (skill `impact-analysis`): đã sửa file/hàm nào, chức năng nào
  có thể bị ảnh hưởng, mức rủi ro, test case cần chạy lại. App kiểm tra; thiếu thì trả lại dev.
- Tester dựa vào đánh giá đó để chọn test chạy lại (rủi ro cao trước) và ghi bảng vào `test-report.md`.
- **Chốt an toàn** (tạm dừng, bấm ▶ Tiếp tục để chạy tiếp): quá `MAX_FIX_ROUNDS` vòng (mặc định 10, `0` = không giới hạn),
  hoặc một bug bị mở lại `REOPEN_LIMIT` lần (mặc định 3), thường là dấu hiệu cần bạn quyết định.

## Phân loại yêu cầu (đỡ tốn token)
- Ở chế độ 🧩 Làm tính năng mới, app tự nhận diện trước khi chạy cả đội: **câu hỏi** ("bạn code backend chưa?"),
  **việc vận hành** ("chạy lại project"), **sửa nhỏ** ("đổi màu nút") sẽ được Trợ lý làm trực tiếp, không chạy 8 bước.
- Muốn ép chạy cả đội: bấm **🧩 Vẫn chạy cả đội** dưới thông báo, hoặc gõ `/team` ở đầu tin nhắn. Tắt nhận diện: `REQUEST_ROUTER=off`.

## Kiểm tra tự động sau mỗi bước (quality gate)
- Sau khi Backend/Frontend build, ghép API hoặc sửa bug, app **tự chạy `npm test`** (frontend thêm `npm run build`).
  Không pass thì trả lại đúng người đó kèm log lỗi để sửa (`GATE_RETRIES`, mặc định 1 lần), vẫn không pass thì quy trình dừng,
  sửa xong bấm **▶ Tiếp tục quy trình**. Kết quả ghi ở `gate-report.md`.
- Cũng kiểm tra: đủ tài liệu, tài liệu không rỗng, file bug đúng định dạng.
- Tự nhận diện stack: `package.json` → `npm test` (+ `npm run build` cho frontend), Laravel (`artisan`) → `php artisan test`,
  `composer.json` có script test → `composer test`, Rust (`Cargo.toml`) → `cargo test`. Thiếu `vendor/` hoặc `node_modules/` thì tự cài trước.
- Backend có skill riêng cho **Laravel** (`laravel-backend`) và **Rust** (`rust-backend`): cấu trúc, lỗi thống nhất, test không cần DB, Docker.
- Stack khác: khai báo lệnh trong `<WORKSPACE>\.aidt\gates.json`, ví dụ
  `{ "backend": ["mvn -q test"], "frontend": ["npm test", "npm run build"] }`.
- `QUALITY_GATE=strict` (mặc định) · `warn` (chỉ cảnh báo, vẫn đi tiếp) · `off`.

## Bug dạng JSON
- Mỗi bug là một file `docs\features\<tên>\bugs\BUG-001.json`: các agent không ghi đè lẫn nhau, công cụ đọc chính xác.
- `bugs.md` được app **tự sinh** để bạn đọc. Bug cũ trong `bugs.md` viết tay được chuyển sang JSON tự động (bản gốc: `bugs.legacy.md`).
- Trạng thái: open → assigned → fixed → verified (reopened nếu chưa đạt; wontfix nếu Leader chấp nhận không sửa).

## An toàn: guard + checkpoint
- **Guard** (`guard.js`) chạy trước mỗi lệnh/lần ghi file của agent: chặn `git push`, `reset --hard`, cài gói global,
  `curl | sh`, tắt máy, sửa registry..., và mọi thao tác **ghi/xoá ngoài thư mục dự án** (kể cả kiểu `cd .. && rm -rf`).
  Agent bị chặn sẽ thấy lý do và tự làm cách khác. Tắt (không khuyến khích): `AGENT_GUARD=off`.
- **Checkpoint**: trước mỗi bước app lưu một bản chụp code vào kho git riêng `<WORKSPACE>\.aidt-git`
  (không đụng git của dự án bạn). Cần cài Git. Xem / lấy lại:
  ```
  git --git-dir=.aidt-git --work-tree=. log --oneline
  git --git-dir=.aidt-git --work-tree=. checkout <mã> -- backend/src
  ```
  Tắt: `GIT_CHECKPOINT=off`.

## 📉 Tối ưu token
- Nút **📉 Tối ưu token**: Tool Doctor chạy `analyze-usage.js` trên ~15 lượt gần nhất (chi phí theo agent/bước, đọc file lặp,
  lệnh lỗi lặp, output quá dài, bị chặn, kiểm tra tự động trả lại, câu ngắn bị chạy cả quy trình...), rồi tối ưu vai trò/prompt/router
  có số liệu chứng minh, **không** giảm chất lượng (không tắt kiểm tra, không bớt test). Kết quả ở `logs/optimize-report.md`.
- Sau mỗi lượt chạy, app tự phân tích nhanh (không tốn token); có lãng phí mức cao thì hiện gợi ý kèm nút cho Doctor tối ưu.
- Tự xem số liệu: `node analyze-usage.js --last 20` → `logs/usage-report.md`.
- **Làm mới session**: session của một agent quá `CONTEXT_RESET_TOKENS` (mặc định 120k) thì bước sau mở session mới, đọc lại tài liệu
  thay vì kéo cả lịch sử hội thoại (mỗi lượt đỡ đọc lại hàng trăm nghìn token).

## Cập nhật bộ agent (template)
- Khi khởi động, app đồng bộ `template\` vào `<WORKSPACE>\.claude\` và `CLAUDE.md`:
  file bạn **chưa sửa** được cập nhật bản mới; file bạn **đã tự sửa** được giữ nguyên, bản mới đặt ở
  `<WORKSPACE>\.claude\_template-updates\` để bạn tự so sánh. Lần đầu nâng cấp, bản cũ được sao lưu ở `.claude\_template-backup\`.
- Vai trò chỉ nằm ở `.claude\roles\*.md`. Các file `.claude\agents\*.md` chỉ trỏ tới roles (dùng khi gọi subagent tay).

## Nhiều Claude token (tự chuyển khi hỏng)
- Super Admin: menu tên mình → **🔑 Claude token**. Thêm nhiều token (mỗi tài khoản Claude: `claude setup-token`).
- Khi token đang dùng bị lỗi (hết hạn, bị thu hồi, hết hạn mức), app **tự đánh dấu "Hỏng", chuyển sang token kế tiếp
  và chạy lại bước đang làm**, giữ nguyên session của agent. Token trong `.env` là token dự phòng cuối cùng.
- Hết token dùng được thì quy trình dừng. Thêm hoặc kiểm tra lại token, rồi bấm **▶ Tiếp tục quy trình**.
- Token được mã hoá AES-256-GCM trong `data\tokens.json`, không bao giờ hiển thị đầy đủ.

## Sơ đồ để review
- **BA** viết `spec-diagram.md`: tổng quan chức năng, luồng nghiệp vụ, màn hình & điều hướng, vòng đời trạng thái, tuần tự.
- **Leader** viết `db-diagram.md`: ERD đầy đủ các bảng và quan hệ, kèm bảng giải thích; kiến trúc nằm trong `system-design.md`.
- Bấm vào file (hoặc nút 📊 xuất hiện sau mỗi bước) để xem **sơ đồ vẽ sẵn** ngay trong app.
  Sơ đồ sai cú pháp được báo rõ và hiển thị dạng chữ.

## Công cụ test giao diện
- **Playwright MCP** (của Microsoft) được tự cấu hình trong `<WORKSPACE>\.mcp.json`. Tester và Frontend tự mở trình duyệt,
  xem và chụp màn hình ở 3 kích thước (mobile/tablet/desktop), kiểm tra bàn phím và lỗi console.
- Skill **ui-testing**: Playwright Test (E2E + so sánh ảnh `toHaveScreenshot`), **axe-core** (WCAG 2.1 AA),
  checklist UI chuẩn. Ảnh chụp lưu ở `docs\features\<tên>\screenshots\`.
- Frontend viết unit test bằng Vitest + Testing Library + MSW (mock API theo contract).
- Tắt Playwright MCP: `PLAYWRIGHT_MCP=off` trong `.env`.
- Xem agent thao tác trên trình duyệt thật: `PLAYWRIGHT_HEADED=on` trong `.env` rồi chạy lại công cụ (mặc định `off` = chạy ẩn; máy chủ không màn hình để `off`).

## 🐳 Docker: chạy dự án đầy đủ (MySQL + Backend + Frontend)
- Cuối mỗi quy trình, **DevOps** tự đóng gói dự án: `docker-compose.yml` (MySQL 8.4, Backend API, Frontend chạy bằng nginx
  và proxy `/api`), Dockerfile, `.env`, `DEPLOY.md`. Nếu máy có Docker, DevOps chạy thử luôn và để app chạy sẵn.
- Nút **🐳 Docker** trên thanh trên cùng:
  - Xem trạng thái từng service và nút **🚀 Mở ứng dụng đang chạy** (mặc định http://localhost:8080)
  - **🤖 Dựng Docker bằng AI**: DevOps tạo hoặc cập nhật cấu hình cho toàn dự án (có thể ghi thêm yêu cầu, ví dụ "thêm phpMyAdmin")
  - **▶ Build & chạy** (`docker compose up -d --build`), **⏹ Dừng** (`docker compose down`, vẫn giữ dữ liệu MySQL), **📜 Xem log**
- Cổng mặc định: Frontend 8080, Backend 8081, MySQL 3307 (đổi trong `<WORKSPACE>\.env`).
- Cần cài **Docker Desktop** (https://www.docker.com/products/docker-desktop/) và mở nó lên trước. Chưa có Docker thì AI vẫn tạo sẵn file.
- Deploy lên server Linux: làm theo `DEPLOY.md` mà DevOps viết trong dự án.
- Tắt bước Docker trong quy trình: `DOCKER_DEPLOY=off`.

## Cách dùng
- **🧩 Làm tính năng mới:** cả đội chạy đủ quy trình; tiến độ hiện ở cột trái.
- **💬 Hỏi nhanh / sửa nhỏ:** không chạy cả quy trình, agent vẫn nhớ cuộc trò chuyện.
- **🛠 Báo lỗi công cụ:** mô tả lỗi để Tool Doctor tự sửa.
- **Dừng**, **+ Trò chuyện mới**, **Tài liệu & code** (bấm file để xem).

## 🧠 Bài học sau khi sửa bug (Backend / Frontend)
- **Trước khi sửa** mỗi bug, dev đối chiếu với bài học đã có (công cụ đưa bản tóm tắt vào nhiệm vụ) và **rà code tìm chỗ bị lỗi tương tự** để sửa luôn.
- **Sau khi sửa**, dev tạo bài học mới hoặc cập nhật bài học cũ: `docs/lessons/BE-001.json` (Backend), `FE-001.json` (Frontend), gồm dấu hiệu,
  nguyên nhân gốc, cách sửa đúng, cách phòng tránh, các bug đã gặp, số lần gặp. Trong file bug ghi `lessonCheck`.
- Công cụ **tự kiểm tra**: thiếu `lessonCheck`, không ghi kết quả rà chỗ tương tự, hoặc bug giống bài học cũ mà không cập nhật bài học
  → trả bước sửa lại cho dev.
- Lỗi gặp từ **2 lần** trở lên được đánh dấu 🔁 và nhắc lại cho dev ngay khi xây tính năng mới. Leader cũng thấy bài học khi phân tích bug.
- Xem: `docs/lessons/lessons.md` (tự sinh), hoặc tab **Bài học** khi bấm Backend/Frontend ở cột Tiến độ. Hướng dẫn cho agent: `docs/lessons/HUONG-DAN.md`.

## 📜 Lịch sử làm việc của từng agent
- Bấm vào **BA / Leader / Backend / Frontend / Tester** ở cột **Tiến độ của đội** để mở tab mới (`/agent?a=ba`, vẫn cần đăng nhập).
- **Tổng quan:** BA xem spec (+ sơ đồ spec); Leader xem thiết kế hệ thống, database, ERD, API contract, plan; Backend/Frontend xem thống kê code và handoff;
  Tester xem bảng test case (lọc được, đếm theo mức ưu tiên) và báo cáo test. Chọn tính năng ở ô **Tính năng**; mỗi tính năng là một bản tài liệu riêng.
- **Lịch sử thay đổi:** lấy từ checkpoint `.aidt-git`. Mỗi thay đổi ghi rõ ai làm, ở bước nào, file nào +/− bao nhiêu dòng; bấm file để xem diff.
  Tester thấy test case được **thêm / sửa / xoá** ở mỗi lần. Cần Git và `GIT_CHECKPOINT` không tắt; file `.env` không được hiển thị.
- **Các lần làm việc:** từ log 60 lượt chạy gần nhất: bước, tính năng, kết quả, thời gian, chi phí, số lần bị trả lại.
- Công cụ lưu checkpoint **trước và sau** mỗi bước để biết chính xác bước nào sửa gì.

## Tool Doctor
- Tự chạy khi phát hiện lỗi công cụ (lệnh bị chặn, Claude Code lỗi, thiếu phần mềm...), tối đa 3 lần/giờ. Tắt bằng `AUTO_FIX=off`.
- Có sao lưu vào `backups\` trước mỗi lần sửa. Nếu bản sửa làm hỏng cú pháp `server.js`/`auth.js` thì tự hoàn tác.
- Sửa xong server sẽ tự khởi động lại (`launcher.js`) và trang web tự tải lại.
- Không đụng `.env`, `data\` và code sản phẩm của bạn; không tự cài phần mềm (chỉ hướng dẫn).
- Nhật ký các lần sửa: `logs\doctor-report.md`.

## Cấu trúc
```
start.cmd / start.sh / start.command   khởi động (Windows / Linux, macOS / macOS nhấp đúp) → start.js
start.js               khởi động chung: kiểm tra Node, tạo .env, mở trình duyệt, chạy launcher.js
autostart.js           bật/tắt tự khởi động (Windows Startup / macOS LaunchAgent / Linux systemd)
autostart-on/off.cmd|.sh   lối vào cho autostart.js
launcher.js            giữ server luôn chạy, khởi động lại sau khi sửa
server.js              máy chủ, chạy các session Claude, Tool Doctor, checkpoint
pipeline.js            điều phối quy trình đội agent (session riêng, kiểm tra tự động, vòng sửa lỗi)
bugs.js                bug dạng JSON (bugs/*.json → bugs.md)
router.js              phân loại yêu cầu trước khi chạy cả đội
guard.js               chặn lệnh nguy hiểm / ghi ngoài thư mục dự án
template-sync.js       đồng bộ template vào WORKSPACE, giữ file bạn đã sửa
auth.js                đăng nhập, phiên, passkey, quản lý user
analyze-usage.js       phân tích log → báo cáo token, việc lặp, đề xuất tối ưu
tokens.js              nhiều Claude token, mã hoá, tự chuyển khi hỏng
public/                index.html (chat), login.html, passkey.js, vendor/ (Tailwind)
template/              bộ agent, tự chép vào WORKSPACE nếu chưa có
CLAUDE.md, .claude/    hướng dẫn và agent tool-doctor
.env                   token + cấu hình (không chia sẻ)
data/                  users.json, secret.key (không chia sẻ, nên sao lưu)
logs/, backups/        nhật ký và bản sao lưu
```

## Lưu ý
- Server chỉ nghe ở `127.0.0.1`, máy khác trong mạng không truy cập được.
- Nhiều user dùng chung một WORKSPACE và một token; mỗi lúc chỉ chạy được một yêu cầu.
- Token `setup-token` gắn với gói Claude cá nhân của bạn. Muốn cho người khác dùng chung lâu dài,
  nên chuyển sang `ANTHROPIC_API_KEY` (điền vào `.env` thay cho token).
