CHATLY — Panduan pengembangan lokal
===================================

Chatly adalah aplikasi chat web untuk percakapan pribadi dan grup. Pengguna
dapat mencari username, mengirim teks dan gambar, membalas pesan, mengelola
anggota grup, dan melihat status baca, typing, serta presence. Pesan disimpan
di PostgreSQL sehingga riwayat dapat disinkronkan setelah koneksi terputus.

1. Cara kerja
-------------
Browser membuka http://localhost:8080 (gateway development).
  / dan /api/*  -> Next.js :3000 -> BFF meneruskan REST ke NestJS :4002
  /socket.io/   -> NestJS :4002, namespace Socket.IO /chat
NestJS menggunakan Prisma/PostgreSQL untuk data, Redis untuk state sementara
dan BullMQ, Resend untuk email, serta Cloudinary untuk media. BFF menjaga
cookie sesi dan membatasi endpoint yang dapat diakses browser.

2. Persiapan (PowerShell, mulai dari root repository)
-----------------------------------------------------
Gunakan Node.js 24 LTS, pnpm 10.26.2 sesuai packageManager di package.json,
PostgreSQL dan Redis yang aktif. Siapkan database lokal khusus Chatly serta
user yang dapat menjalankan migrasi. Jangan arahkan setup ini ke database
produksi. Instal dependency seluruh workspace sekali dari root:

  pnpm install --frozen-lockfile
  if (!(Test-Path apps/api/.env)) { Copy-Item apps/api/.env.example apps/api/.env }
  if (!(Test-Path apps/web/.env)) { Copy-Item apps/web/.env.example apps/web/.env }

Isi apps/web/.env:
  APP_ORIGIN=http://localhost:8080
  BACKEND_API_URL=http://127.0.0.1:4002

Di apps/api/.env isi semua setting yang diperlukan oleh fitur. Contoh lokal:
  NODE_ENV=development
  PORT=4002
  FRONTEND_URL=http://localhost:8080
  DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:5432/chatly
  DB_POOL_MAX=10
  DB_POOL_IDLE_TIMEOUT=30000
  DB_POOL_CONNECTION_TIMEOUT=5000
  REDIS_URL=redis://127.0.0.1:6379/0
  JWT_ACCESS_EXPIRES_IN=15m
  JWT_REFRESH_EXPIRES_IN=7d
  OTP_EXPIRES_IN=300
  OTP_MAX_ATTEMPTS=5
  OTP_RESEND_COOLDOWN=60
  OTP_MAX_RESENDS=3
  REGISTRATION_EXPIRES_IN=900
  CHAT_PRESENCE_TTL_SECONDS=60
  CHAT_HEARTBEAT_SECONDS=20
  CHAT_TYPING_TTL_SECONDS=8
  CHAT_REDIS_ADAPTER_ENABLED=false
  CHAT_REDIS_CHANNEL_PREFIX=chatly:dev
  CLOUDINARY_FOLDER_MODE=dynamic

Ganti USER dan PASSWORD sesuai PostgreSQL lokal. Isi OTP_SECRET,
JWT_ACCESS_SECRET, dan JWT_REFRESH_SECRET dengan tiga nilai acak berbeda.
Untuk menghasilkan satu nilai, jalankan perintah berikut sekali per secret:
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

Isi RESEND_API_KEY dan MAIL_FROM dengan pengirim yang dapat mengirim OTP.
Untuk avatar/lampiran, isi kredensial dan folder Cloudinary dari akun dev.
Sesuaikan CLOUDINARY_FOLDER_MODE dengan mode akun (dynamic atau fixed).
Gunakan UPLOAD_AVATAR_MAX_SIZE=2097152 dan UPLOAD_CHAT_IMAGE_MAX_SIZE=5242880.
Untuk Google OAuth, isi GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, dan
GOOGLE_CALLBACK_URL bersama-sama. Daftarkan redirect URI berikut pada
OAuth client: http://localhost:8080/api/auth/google/callback .
Ketiganya dapat dikosongkan jika Google OAuth tidak digunakan.
Jangan commit .env atau menggunakan prefix NEXT_PUBLIC_ untuk secret.

3. Siapkan Prisma dan jalankan aplikasi
---------------------------------------
  pnpm --filter api exec prisma generate --config prisma7.config.ts
  pnpm --filter api exec prisma migrate deploy --config prisma7.config.ts
  pnpm dev

Jika Prisma CLI melaporkan "Cannot find module 'dotenv/config'", konfigurasi
Prisma mengimpor dotenv yang tersedia secara transitif pada lockfile ini.
Di PowerShell dari root, tambahkan lokasi paket untuk sesi terminal ini lalu
ulangi perintah Prisma:
  $env:NODE_PATH=(Resolve-Path node_modules/.pnpm/dotenv@17.4.2/node_modules).Path

Buka http://localhost:8080 lalu daftar, verifikasi OTP dari email, dan login.
Gunakan origin ini secara konsisten untuk REST, cookie, dan Socket.IO.
Untuk debug, jalankan proses terpisah di tiga terminal sebagai pengganti
pnpm dev: pnpm --filter api dev, pnpm --filter web dev, pnpm dev:gateway.
Ctrl+C menghentikan proses foreground.

4. Verifikasi dan troubleshooting
----------------------------------
  http://localhost:4002/health/live   -- proses API merespons
  http://localhost:4002/health/ready  -- PostgreSQL dan Redis siap
  http://localhost:4002/docs          -- Swagger UI lokal
  http://localhost:4002/docs-json     -- spesifikasi OpenAPI runtime

Jika gateway memberi 502, periksa proses Next.js dan API serta ketiga port.
Jika mutasi ditolak 403, cocokkan APP_ORIGIN, FRONTEND_URL, alamat browser
dan header CSRF. Jika OTP tidak tiba, periksa Redis/worker, Resend dan sender.

  pnpm --filter web lint
  pnpm --filter web typecheck
  pnpm --filter api exec jest --runInBand
  pnpm --filter web test:phase3:contract
  pnpm build

Dengan frontend lokal aktif, pnpm --filter web test:phase7:browser menjalankan
smoke browser memakai fixture. Suite browser integrasi Phase 3–5 membutuhkan
gateway, API, browser Chromium, dan akun terverifikasi khusus pengujian.
Gunakan database dan Redis terisolasi untuk suite E2E yang menulis data.

5. Peta repository
------------------
  apps/web/app/          Halaman App Router, layout dan route BFF di app/api/
  apps/web/components/   Komponen chat, form, navigasi dan komponen UI
  apps/web/lib/          Klien API, sesi, cache dan sinkronisasi pesan
  apps/web/scripts/      Gateway development HTTP/WebSocket
  apps/web/test/         Contract test, smoke browser dan pengukuran frontend
  apps/api/src/modules/  Auth, users, conversations, messages, chat dan media terkait
  apps/api/src/infrastructure/  Prisma, Redis, storage dan health probe
  apps/api/prisma/       Schema database dan riwayat migrasi
  apps/api/test/         Pengujian integrasi dan startup
  docs/api-spec.md       Kontrak REST, autentikasi, media, event dan contoh
  pnpm-workspace.yaml    Anggota workspace pnpm
  turbo.json             Orkestrasi dev, build dan tugas workspace
