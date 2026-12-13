# Chatly

> Aplikasi web percakapan pribadi dan grup dengan pesan real-time, media, dan
> pengelolaan anggota.

[Mulai lokal](#menjalankan-secara-lokal) |
[Dokumentasi API](docs/api-spec.md) |
[Checklist production](#checklist-production)

Chatly mencakup verifikasi email, pencarian pengguna, pesan teks dan gambar,
balasan, status baca, typing, presence, serta pengelolaan anggota grup.
Panduan setup di bawah ditujukan untuk **development lokal**, bukan deployment
production. Tinjau [Checklist production](#checklist-production) sebelum
menyiapkan layanan untuk pengguna.

## Daftar isi

- [Fitur utama](#fitur-utama)
- [Arsitektur singkat](#arsitektur-singkat)
- [Persyaratan](#persyaratan)
- [Menjalankan secara lokal](#menjalankan-secara-lokal)
- [Pengujian dan build](#pengujian-dan-build)
- [Troubleshooting](#troubleshooting)
- [Checklist production](#checklist-production)
- [Peta repository](#peta-repository)
- [Dokumentasi](#dokumentasi)

## Fitur utama

- Registrasi, OTP email, login berbasis sesi, reset password, dan OAuth Google
  opsional.
- Percakapan langsung dan grup dengan role admin.
- Pesan teks, balasan, edit/hapus, pencarian history, serta gambar privat.
- Sinkronisasi REST dan Socket.IO, termasuk read receipt, typing, dan presence.
- PostgreSQL untuk data persisten dan Redis untuk state/antrean pekerjaan.

## Arsitektur singkat

| Komponen | Tanggung jawab |
|---|---|
| `apps/web` | Next.js, antarmuka web, dan BFF same-origin di `/api/*`. |
| `apps/api` | NestJS REST API, Socket.IO `/chat`, Prisma, dan health check. |
| PostgreSQL | Data akun, percakapan, pesan, dan migrasi Prisma. |
| Redis | State sementara, rate limit, dan pekerjaan antrean. |
| Resend | Pengiriman email verifikasi dan pemulihan password. |
| Cloudinary | Penyimpanan avatar dan lampiran gambar. |

Saat development, browser menggunakan satu origin `http://localhost:8080`:

```text
Browser ── HTTP / dan /api/* ──> Next.js :3000 ── BFF ──> NestJS :4002
Browser ── Socket.IO /socket.io/* ────────────────────> NestJS :4002
```

Jangan arahkan browser langsung ke `BACKEND_API_URL`. BFF mengelola cookie
sesi dan membatasi route yang boleh diakses browser.

## Persyaratan

- Windows dengan PowerShell, macOS, atau Linux.
- Node.js 24 LTS direkomendasikan.
- pnpm 10.26.2 (sesuai `packageManager` pada root `package.json`).
- PostgreSQL dan Redis aktif.
- Akun Resend untuk mengirim email OTP dan akun Cloudinary untuk avatar serta
  gambar chat.
- Google OAuth hanya diperlukan bila fitur login/tautkan Google ingin diuji.

Gunakan database lokal khusus Chatly saat development. Perintah migrasi di
panduan ini mengubah database yang dituju oleh `DATABASE_URL`; jangan gunakan
database production untuk mencoba setup lokal.

## Menjalankan secara lokal

Jalankan semua perintah dari root repository.

### 1. Instal dependency dan siapkan environment

```powershell
pnpm install --frozen-lockfile

if (!(Test-Path apps/api/.env)) {
  Copy-Item apps/api/.env.example apps/api/.env
}
if (!(Test-Path apps/web/.env)) {
  Copy-Item apps/web/.env.example apps/web/.env
}
```

Atur `apps/web/.env`:

```dotenv
APP_ORIGIN=http://localhost:8080
BACKEND_API_URL=http://127.0.0.1:4002
```

Isi `apps/api/.env` sesuai layanan lokal. Contoh nilai utama:

```dotenv
NODE_ENV=development
PORT=4002
FRONTEND_URL=http://localhost:8080

DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:5432/chatly
DB_POOL_MAX=10
DB_POOL_IDLE_TIMEOUT=30000
DB_POOL_CONNECTION_TIMEOUT=5000
REDIS_URL=redis://127.0.0.1:6379/0

OTP_SECRET=GANTI_DENGAN_SECRET_ACAK
JWT_ACCESS_SECRET=GANTI_DENGAN_SECRET_ACAK_LAIN
JWT_REFRESH_SECRET=GANTI_DENGAN_SECRET_ACAK_LAIN
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d
OTP_EXPIRES_IN=300
OTP_MAX_ATTEMPTS=5
OTP_RESEND_COOLDOWN=60
OTP_MAX_RESENDS=3
REGISTRATION_EXPIRES_IN=900

RESEND_API_KEY=
MAIL_FROM=
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
CLOUDINARY_FOLDER_MODE=dynamic
UPLOAD_AVATAR_MAX_SIZE=2097152
UPLOAD_CHAT_IMAGE_MAX_SIZE=5242880
```

Konfigurasi chat tambahan seperti `CHAT_PRESENCE_TTL_SECONDS`,
`CHAT_HEARTBEAT_SECONDS`, `CHAT_TYPING_TTL_SECONDS`,
`CHAT_REDIS_ADAPTER_ENABLED`, dan `CHAT_REDIS_CHANNEL_PREFIX` tersedia di
`apps/api/.env.example`. Untuk satu instance lokal, adapter Redis Socket.IO
boleh dinonaktifkan. Lihat [Checklist production](#checklist-production)
sebelum menjalankan beberapa replika.

Ganti `USER` dan `PASSWORD` dengan kredensial PostgreSQL lokal. Buat tiga
secret acak yang berbeda untuk `OTP_SECRET`, `JWT_ACCESS_SECRET`, dan
`JWT_REFRESH_SECRET`; jalankan perintah ini tiga kali:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Jangan gunakan contoh placeholder sebagai secret. Jangan commit `.env` atau
menyimpan secret di variabel `NEXT_PUBLIC_*`.

Isi `RESEND_API_KEY` dan `MAIL_FROM` dengan sender yang telah diverifikasi di
Resend. Isi kredensial Cloudinary untuk fitur avatar/lampiran. Untuk Google
OAuth, isi `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, dan
`GOOGLE_CALLBACK_URL` secara bersamaan. Daftarkan callback lokal:

```text
http://localhost:8080/api/auth/google/callback
```

### 2. Siapkan database dan jalankan aplikasi

Pastikan PostgreSQL dan Redis dapat diakses, lalu jalankan:

```powershell
pnpm --filter api exec prisma generate --config prisma7.config.ts
pnpm --filter api exec prisma migrate deploy --config prisma7.config.ts
pnpm dev
```

`pnpm dev` menjalankan aplikasi web, API, dan development gateway. Buka
<http://localhost:8080>, daftar, verifikasi OTP dari email, lalu login.
Gunakan origin tersebut secara konsisten agar cookie, REST, dan Socket.IO
berfungsi bersama.

Untuk menjalankan layanan di terminal terpisah sebagai bantuan debugging:

```powershell
pnpm --filter api dev
pnpm --filter web dev
pnpm dev:gateway
```

Gateway lokal meneruskan HTTP ke Next.js dan `/socket.io/*` ke NestJS; gateway
ini untuk development, bukan konfigurasi reverse proxy production. Hentikan
tiap proses foreground dengan `Ctrl+C`.

### 3. Cek aplikasi

| URL | Fungsi |
|---|---|
| <http://localhost:8080> | Aplikasi web melalui gateway lokal. |
| <http://localhost:4002/health/live> | Memastikan proses API merespons. |
| <http://localhost:4002/health/ready> | Memastikan PostgreSQL dan Redis siap. |
| <http://localhost:4002/docs> | Swagger NestJS saat development. |
| <http://localhost:4002/docs-json> | OpenAPI JSON saat development. |

Swagger dinonaktifkan saat `NODE_ENV=production`.

## Pengujian dan build

Perintah umum dari root:

```powershell
pnpm --filter web lint
pnpm --filter web typecheck
pnpm --filter api exec jest --runInBand
pnpm --filter web test:phase3:contract
pnpm build
```

Smoke browser Phase 7 dapat dijalankan dengan frontend lokal aktif:

```powershell
pnpm --filter web test:phase7:browser
```

Suite browser integrasi lain mungkin memerlukan gateway, API, Chromium, dan
akun terverifikasi khusus pengujian. Gunakan PostgreSQL dan Redis terisolasi
untuk test end-to-end yang menulis data.

## Troubleshooting

- **Gateway menampilkan 502:** pastikan proses Next.js dan NestJS aktif, port
  3000/4002 tersedia, dan `BACKEND_API_URL` menunjuk ke API yang benar.
- **Request mutasi mendapat 403:** pastikan browser memakai `APP_ORIGIN`, nilai
  `FRONTEND_URL` sama, dan request BFF mengirim `X-CSRF-Protection: 1`.
- **OTP tidak diterima:** periksa Redis, kredensial Resend, alamat `MAIL_FROM`,
  dan konfigurasi sender.
- **Health readiness gagal:** pastikan `DATABASE_URL` dan `REDIS_URL`
  mengarah ke layanan yang aktif.
- **Google OAuth gagal:** pastikan ketiga variabel OAuth terisi dan callback
  pada provider sama persis dengan URL di atas.
- **Prisma CLI tidak menemukan `dotenv/config`:** dari root PowerShell,
  atur `NODE_PATH` untuk sesi terminal ini lalu ulangi perintah Prisma:

  ```powershell
  $env:NODE_PATH=(Resolve-Path node_modules/.pnpm/dotenv@17.4.2/node_modules).Path
  ```

## Checklist production

Repository menyediakan perintah build dan start untuk aplikasi, tetapi tidak
menyertakan konfigurasi infrastruktur production siap pakai. Rancang dan
verifikasi deployment pada lingkungan Anda sebelum membuka layanan ke publik.

- **Routing dan TLS:** jalankan Next.js dan NestJS di belakang reverse proxy
  HTTPS yang mendukung WebSocket upgrade. Sajikan web dan `/api/*` melalui
  Next.js/BFF; arahkan `/socket.io/*` ke NestJS. Development gateway bukan
  pengganti reverse proxy production.
- **Origin dan cookie:** set `APP_ORIGIN` dan `FRONTEND_URL` ke origin HTTPS
  publik yang sama. Jalankan API dengan `NODE_ENV=production` agar cookie sesi
  memakai `Secure`. Konfigurasikan `TRUST_PROXY` hanya sesuai jaringan proxy
  tepercaya Anda.
- **Secret dan akses:** gunakan secret acak unik per environment, simpan di
  secret manager, dan rotasi sesuai kebijakan operasional. Jangan gunakan nilai
  contoh lokal, jangan expose secret di browser, dan batasi akses jaringan ke
  PostgreSQL, Redis, serta Cloudinary.
- **Data dan migrasi:** gunakan PostgreSQL production dengan backup dan prosedur
  restore yang sudah diuji. Jalankan `prisma migrate deploy` sebagai langkah
  release yang terkontrol sebelum versi API yang membutuhkan migrasi
  diaktifkan. Jangan menjalankan migrasi development terhadap data production.
- **Redis dan skalabilitas:** gunakan Redis production yang dipantau dan
  dilindungi. Jika menjalankan beberapa replika API, aktifkan
  `CHAT_REDIS_ADAPTER_ENABLED=true`, tetapkan `CHAT_REDIS_CHANNEL_PREFIX` yang
  unik per environment, dan verifikasi Socket.IO event antar-replika.
- **Layanan eksternal:** siapkan sender Resend yang terverifikasi dan kredensial
  Cloudinary production. Periksa konfigurasi folder dan limit upload agar
  sesuai dengan kebutuhan deployment.
- **Operasional:** pantau log tanpa membocorkan credential, siapkan alert untuk
  error dependency, dan gunakan `/health/live` serta `/health/ready` untuk
  pemeriksaan yang sesuai. Swagger tidak tersedia pada production.
- **Validasi release:** jalankan lint, typecheck, test yang relevan, dan
  `pnpm build` dalam pipeline sebelum deploy. Uji login, refresh/logout,
  pengiriman email, upload gambar privat, WebSocket reconnect, migrasi, dan
  pemulihan backup pada environment staging.

Perintah build dan start tersedia melalui `pnpm build` dan `pnpm start`.
Runtime production tetap membutuhkan pengaturan environment, proses layanan,
TLS, reverse proxy, dan infrastruktur pendukung di atas.

## Peta repository

```text
apps/web/app/             Halaman Next.js dan route BFF di app/api/
apps/web/components/      Komponen UI
apps/web/lib/              Klien API, sesi, dan logika server
apps/web/scripts/          Development gateway
apps/web/test/             Contract dan smoke test
apps/api/src/modules/      Auth, pengguna, percakapan, pesan, notifikasi
apps/api/src/infrastructure/ Prisma, Redis, storage, dan health check
apps/api/prisma/            Schema dan migrasi database
apps/api/test/              Test API/startup
docs/api-spec.md            Indeks kontrak API
docs/api-spec-bff.md        Kontrak endpoint BFF browser
docs/api-spec-nestjs.md     Kontrak NestJS REST dan Socket.IO
```

## Dokumentasi

- [Indeks API](docs/api-spec.md)
- [Spesifikasi BFF](docs/api-spec-bff.md)
- [Spesifikasi NestJS](docs/api-spec-nestjs.md)
