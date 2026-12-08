# Hướng dẫn Deploy lên Cloudflare Pages (2 phút)

Dự án **Trợ lý Báo cáo Tuần & Phản hồi Sếp** phiên bản chuẩn **Cloudflare Pages** (0 dependencies, không cần bước build, dùng Cloudflare Pages Functions + tùy chọn Cloudflare KV Sync).

---

## Cấu trúc thư mục

```text
weekly-report-cloudflare/
├── public/                     # Static PWA (Build output directory)
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── manifest.json
│   ├── sw.js
│   └── icon.svg
├── functions/api/              # Cloudflare Pages Functions (API Edge)
│   ├── health.js               # GET  /api/health
│   ├── models.js               # POST /api/models
│   ├── scan-repos.js           # POST /api/scan-repos (GitHub / GitLab API)
│   ├── sync.js                 # GET/PUT /api/sync (Cloudflare KV optional)
│   └── generate/
│       ├── quick-reply.js      # POST /api/generate/quick-reply
│       └── weekly-report.js    # POST /api/generate/weekly-report
├── lib/                        # Edge helpers (Web Fetch API chuẩn)
│   ├── edgeAi.js
│   └── edgeGit.js
├── wrangler.toml
└── package.json
```

---

## Cách 1: Deploy qua Cloudflare Dashboard (Khuyên dùng)

1. Push toàn bộ thư mục này lên 1 repository **GitHub** hoặc **GitLab** (public hay private đều được).
2. Đăng nhập [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → chọn tab **Pages** → **Connect to Git**.
3. Chọn repository vừa push và điền cấu hình:
   - **Framework preset**: `None`
   - **Build command**: *(để trống)*
   - **Build output directory**: `public`
4. Bấm **Save and Deploy** → sau ~30 giây có link HTTPS `https://<ten-du-an>.pages.dev` (có thể gắn Custom Domain ngay trong tab **Custom domains**).

---

## Cách 2: Deploy trực tiếp bằng CLI (Wrangler)

Không cần push Git nếu muốn deploy trực tiếp từ máy:

```bash
cd weekly-report-cloudflare
npx wrangler login
npx wrangler pages deploy public --project-name=weekly-report-assistant
```

*(Để test local trước khi deploy: chạy `npx wrangler pages dev public`)*

---

## Cấu hình TÙY CHỌN trên Cloudflare Pages (Nâng cao)

Mặc định web đã chạy ngay lập tức (dữ liệu lưu trên `localStorage` của từng người dùng + Export/Import JSON). Bạn có thể bật thêm 2 tùy chọn sau trong **Settings → Bindings / Variables and Secrets**:

### 1. Bật đồng bộ Cloud giữa Máy tính ↔ Điện thoại (Cloudflare KV)
1. Vào **Storage & Databases → KV** → tạo 1 namespace tên `REPORT_KV`.
2. Vào Pages Project → **Settings → Bindings** → **Add binding** → **KV namespace**:
   - **Variable name**: `REPORT_KV` *(đúng chính tả)*
   - **KV namespace**: chọn namespace vừa tạo.
3. Redeploy 1 lần (hoặc đợi lần push kế tiếp). Khi mở web, mục **☁️ Đồng bộ đa thiết bị** trong tab **Cài đặt** sẽ tự động hiện lên — mỗi người chỉ cần đặt 1 **Mã đồng bộ riêng** trên cả máy tính và điện thoại là dữ liệu tự đồng bộ!

### 2. Gắn sẵn Gemini API Key dùng chung (Tùy chọn)
- **Khuyên dùng (tránh lỗi chặn vùng địa lý Hồng Kông của Cloudflare Edge)**: Để trống `GEMINI_API_KEY` trên Cloudflare và để mỗi người tự dán Gemini API Key miễn phí của riêng họ trong tab **⚙️ Cài đặt**. Khi dùng key cá nhân, **trình duyệt ở Việt Nam sẽ gọi thẳng tới Google Gemini API** (không đi qua máy chủ Hồng Kông của Cloudflare nên không bao giờ bị lỗi `User location is not supported for the API use`).
- Nếu vẫn muốn gắn `GEMINI_API_KEY` dùng chung ở **Settings → Variables and Secrets**, lưu ý rằng ở châu Á, Cloudflare Pages Free đôi khi định tuyến Function qua PoP Hồng Kông (nơi Google chặn Gemini API); khi đó nên bật thêm **Cloudflare AI Gateway** hoặc **Workers Smart Placement**.

### 3. Bảo vệ truy cập nội bộ (Khuyên dùng)
- Vào **Cloudflare Zero Trust → Access → Applications → Add an application → Self-hosted** → chọn domain `*.pages.dev` hoặc custom domain của bạn → cho phép đăng nhập bằng email công ty (OTP qua email, miễn phí tới 50 user).
