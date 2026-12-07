# Product Requirements Document (PRD)

## Authentication System — NestJS Backend

| Informasi           | Detail                                                               |
| ------------------- | -------------------------------------------------------------------- |
| Versi dokumen       | 1.0                                                                  |
| Terakhir diperbarui | 4 Desember 2026                                                      |
| Tahap project       | Backend development — Authentication                                 |
| Arsitektur          | Modular monolith dalam monorepo                                      |
| Fokus saat ini      | Login dan sesi lokal teruji; Google OAuth tersedia untuk uji browser |
| Sumber status       | Analisis repository dan hasil E2E lokal pada bagian 12               |

> Dokumen ini merupakan PRD sekaligus development tracker. Checklist `[x]` mencatat pekerjaan yang sudah dilalui. Bukti pengujian, cakupan, dan keterbatasannya dicatat di bagian 12.

---

## 1. Ringkasan project

Membangun sistem autentikasi backend menggunakan NestJS yang mendukung registrasi email dan password, verifikasi email menggunakan OTP, login lokal, login Google OAuth, pengelolaan sesi, serta pemulihan password. Sistem dirancang untuk digunakan oleh aplikasi web Next.js dan nantinya aplikasi mobile React Native.

Registrasi lokal menggunakan Redis sebagai penyimpanan sementara. Akun baru disimpan ke PostgreSQL setelah pengguna berhasil membuktikan penguasaan alamat email melalui OTP. Pengiriman email dilakukan secara asynchronous menggunakan BullMQ.

### 1.1 Tujuan

- Mendukung satu identitas pengguna dengan beberapa metode autentikasi.
- Mencegah akun lokal yang belum terverifikasi memperoleh akses aplikasi.
- Mengurangi penyimpanan akun palsu di PostgreSQL.
- Memisahkan pengiriman email dari proses request HTTP.
- Mendukung access token, refresh token, dan multi-device session.
- Membangun fondasi backend yang mudah dikembangkan dan diuji.

### 1.2 Ruang lingkup

**Dalam cakupan:** registrasi, verifikasi email, resend OTP, login lokal, JWT, sesi, Google OAuth, logout, reset password, dokumentasi API, rate limiting dan testing.

**Di luar cakupan saat ini:** Facebook/GitHub OAuth, RBAC bisnis, manajemen produk, pembayaran, microservices terpisah, implementasi lengkap frontend/mobile, dan deployment production. Provider tambahan dalam enum hanya merupakan persiapan, bukan fitur aktif.

## 2. Technology stack

| Teknologi                           | Tanggung jawab                                                  |
| ----------------------------------- | --------------------------------------------------------------- |
| NestJS + TypeScript                 | REST API dan business logic                                     |
| PostgreSQL                          | Data pengguna, OAuth account, sesi                              |
| Prisma ORM                          | Schema, migration, query database                               |
| Redis                               | Pending registration, OTP, cooldown, OAuth state, rate limiting |
| BullMQ + @nestjs/bullmq             | Antrean dan retry background job                                |
| Resend                              | Pengiriman transactional email                                  |
| Argon2id                            | Password hashing                                                |
| Node.js Crypto                      | UUID, HMAC SHA-256 OTP                                          |
| Pino / nestjs-pino                  | Structured logging                                              |
| class-validator / class-transformer | Validasi dan transformasi DTO                                   |
| Swagger / OpenAPI                   | Dokumentasi dan testing API                                     |
| Google Auth Library + OIDC          | Pertukaran authorization code dan validasi Google ID token      |
| JWT / @nestjs/jwt                   | Penerbitan access dan refresh token untuk login lokal           |
| Node test runner + Supertest        | E2E registrasi dan sesi; Jest tetap tersedia untuk unit test    |
| pnpm                                | Package manager monorepo                                        |
| Next.js / React Native              | Client web/mobile (integrasi di luar tahap backend saat ini)    |

**Catatan Redis client:** contoh awal menggunakan ioredis; pada diskusi berikutnya terdapat penggunaan package `redis` (node-redis). Periksa implementasi lokal `RedisService` sebelum menyalin pemanggilan `set`, `eval`, atau `multi` karena signature keduanya berbeda. BullMQ mengelola koneksinya sendiri.

## 3. Arsitektur sistem

```mermaid
flowchart TD
    C[Next.js / React Native] --> API[NestJS REST API]
    API --> A[Auth Module]
    A --> P[Prisma Service]
    P --> DB[(PostgreSQL)]
    A --> R[(Redis)]
    A --> Q[BullMQ Auth Queue]
    Q --> W[Auth Processor]
    W --> R
    W --> O[OTP Service]
    O --> R
    W --> M[Email Delivery Service]
    M --> E[Resend API]
    E --> I[Email pengguna]
    A --> G[Google OAuth / OIDC]
```

Keputusan arsitektur:

- Tidak membuat `UsersModule` terpisah untuk saat ini. AuthService langsung menggunakan PrismaService.
- PostgreSQL menyimpan data permanen pengguna dan sesi; Redis untuk data sementara.
- Auth queue membawa `registrationId`, bukan password atau OTP plaintext.
- AuthProcessor mengirim OTP langsung melalui EmailDeliveryService tanpa mengantrekan OTP plaintext ke Mail Queue kedua.
- Worker masih dapat berjalan dalam proses NestJS yang sama.
- Frontend bertanggung jawab atas navigasi ke halaman verifikasi/login; backend memberikan response dan status yang sesuai.

## 4. Database design

```mermaid
erDiagram
    User ||--o{ OAuthAccount : has
    User ||--o{ Session : has
    User {
        uuid id PK
        varchar name
        varchar email UK
        varchar passwordHash "nullable"
        text avatar "nullable"
        datetime emailVerifiedAt "nullable"
        datetime createdAt
        datetime updatedAt
    }
    OAuthAccount {
        uuid id PK
        uuid userId FK
        enum provider
        string providerAccountId
        datetime createdAt
        datetime updatedAt
    }
    Session {
        uuid id PK
        uuid userId FK
        text refreshTokenHash
        datetime expiresAt
        datetime createdAt
    }
```

### 4.1 Constraint dan aturan

- `User.email` unik; normalisasi email konsisten pada seluruh alur.
- `passwordHash` nullable untuk akun Google-only; `avatar` opsional.
- `emailVerifiedAt` menunjukkan waktu verifikasi email.
- `OAuthAccount`: `@@unique([provider, providerAccountId])`.
- `@@unique([userId, provider])` membatasi satu akun per provider per user (keputusan desain sebelumnya).
- Relasi OAuthAccount dan Session menggunakan `onDelete: Cascade`.
- Index sesi pada `userId` dan `expiresAt`.
- Refresh token disimpan dalam bentuk hash, bukan token asli.
- Nama model di atas mengikuti schema rekomendasi; cocokkan dengan schema lokal sebelum implementasi.

## 5. Functional requirements

| ID    | Fitur            | Kebutuhan / acceptance criteria                                                                                                       | Status            |
| ----- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| FR-01 | Register lokal   | Validasi DTO, email unik, hash password, pending registration di Redis, enqueue OTP; tidak membuat user PostgreSQL sebelum verifikasi | Teruji E2E lokal  |
| FR-02 | Kirim OTP        | Worker membaca pending registration, menghasilkan OTP 6 digit, menyimpan HMAC hash dengan TTL, mengirim email                         | Teruji E2E lokal  |
| FR-03 | Verifikasi email | OTP valid dan registrasi aktif menghasilkan satu user terverifikasi; OTP salah/kedaluwarsa ditolak                                    | Teruji E2E lokal  |
| FR-04 | Resend OTP       | Cooldown 60 detik, maksimum 3 resend, job ID baru, OTP lama dinonaktifkan, retry job lama tidak mengaktifkan ulang OTP                | Teruji E2E lokal  |
| FR-05 | Login lokal      | Email dan password benar serta email terverifikasi; akun tanpa password lokal ditolak secara aman                                     | Teruji E2E lokal  |
| FR-06 | JWT              | Access token dan refresh token dengan secret terpisah, expiry, guard dan strategy                                                     | Teruji E2E lokal  |
| FR-07 | Session          | Hash refresh token, expiry, rotasi atomik, multi-device, revocation                                                                   | Teruji E2E lokal  |
| FR-08 | Profile / me     | Endpoint terproteksi; tidak mengembalikan password/token hash                                                                         | Teruji E2E lokal  |
| FR-09 | Logout           | Cabut sesi aktif; refresh token tidak bisa digunakan kembali                                                                          | Teruji E2E lokal  |
| FR-10 | Logout all       | Cabut seluruh sesi milik user terautentikasi                                                                                          | Teruji E2E lokal  |
| FR-11 | Google OAuth     | Validasi identitas Google, gunakan `sub` sebagai provider ID; buat/cari akun dan keluarkan token aplikasi                             | Diimplementasikan |
| FR-12 | Account linking  | Hubungkan Google ke akun lokal dengan sesi aktif, konfirmasi password lokal, dan verifikasi identitas Google                          | Diimplementasikan |
| FR-13 | Forgot password  | Kirim kode reset dengan batas request; response tidak membocorkan keberadaan akun                                                     | Diimplementasikan |
| FR-14 | Reset password   | Validasi kode sekali pakai, hash password baru, cabut seluruh sesi secara atomik                                                       | Diimplementasikan |
| FR-15 | Rate limiting    | Batasi request berdasarkan IP dan identitas relevan; HTTP 429 saat melampaui batas                                                    | Diimplementasikan |

## 6. Alur registrasi yang sudah dirancang

```mermaid
sequenceDiagram
    participant C as Client
    participant A as AuthService
    participant D as PostgreSQL
    participant R as Redis
    participant Q as BullMQ
    participant W as AuthProcessor
    participant M as Resend
    C->>A: POST /auth/register
    A->>D: Periksa email
    A->>A: Hash password (Argon2id)
    A->>R: Simpan pending registration + state pengiriman
    A->>Q: Enqueue registrationId
    A-->>C: registrationId, requiresVerification
    Q->>W: Process job
    W->>R: Ambil registrasi dan simpan HMAC OTP
    W->>M: Kirim OTP
    C->>A: POST /auth/verify-email
    A->>R: Validasi OTP dan percobaan
    A->>D: Buat user terverifikasi
    A->>R: Hapus pending registration
    A-->>C: 200 OK
```

- Register menghasilkan `registrationId` dan belum memberikan JWT.
- Email baru dan email yang sudah terdaftar sama-sama menerima HTTP 201 beserta ID percobaan registrasi baru. Untuk akun lama, worker mengirim petunjuk login ke pemilik email. Password akun lama tetap dikelola lewat alur reset.
- Frontend mengarahkan pengguna ke `/verify-email`.
- OTP bertipe string agar angka nol di awal tetap dipertahankan.
- Verifikasi berhasil membuat user dengan ID registrasi dan `emailVerifiedAt` terisi.
- Setelah verifikasi, pengguna diarahkan ke halaman login.
- Jika pending registration kedaluwarsa, pengguna perlu register ulang.
- Resend OTP adalah permintaan kode baru oleh pengguna; retry BullMQ adalah percobaan ulang otomatis dari job yang sama.

## 7. Redis key design

| Key                            | Isi                           | TTL             |
| ------------------------------ | ----------------------------- | --------------- |
| `auth:register:{id}`           | Nama, email, password hash    | 900 detik       |
| `auth:otp:register:{id}`       | HMAC hash, attempts, verified | Maks. 300 detik |
| `auth:otp:cooldown:{id}`       | Marker cooldown               | Maks. 60 detik  |
| `auth:otp:resend-count:{id}`   | Jumlah resend                 | Sisa registrasi |
| `auth:otp:active-job:{id}`     | Job ID aktif                  | Sisa registrasi |
| `auth:otp:issued:{id}:{jobId}` | Marker OTP telah dibuat       | Sisa registrasi |

OTP pada contoh implementasi terakhir memiliki batas waktu sejak job di-enqueue dan tidak melebihi sisa TTL registrasi. Retry mempertahankan kode yang sama. Resend mengganti job aktif dan menghapus state OTP lama; kode numerik baru secara teoritis dapat kebetulan sama sehingga pengujian kode lama harus menggunakan nilai yang berbeda.

## 8. API contract dan status

| Method | Endpoint                | Status            | HTTP utama              |
| ------ | ----------------------- | ----------------- | ----------------------- |
| POST   | `/auth/register`        | Teruji E2E lokal  | 201, 400, 429, 503      |
| POST   | `/auth/verify-email`    | Teruji E2E lokal  | 200, 400, 409, 410      |
| POST   | `/auth/resend-otp`      | Teruji E2E lokal  | 200, 409, 410, 429, 503 |
| POST   | `/auth/login`           | Teruji E2E lokal  | 200, 400, 401, 403, 415 |
| POST   | `/auth/refresh`         | Teruji E2E lokal  | 200, 401, 403           |
| GET    | `/auth/me`              | Teruji E2E lokal  | 200, 401                |
| POST   | `/auth/logout`          | Teruji E2E lokal  | 200, 401, 403           |
| POST   | `/auth/logout-all`      | Teruji E2E lokal  | 200, 401, 403           |
| GET    | `/auth/google`          | Diimplementasikan | 302, 429, 503           |
| GET    | `/auth/google/callback` | Diimplementasikan | 302, 401, 403, 409      |
| POST   | `/auth/google/link`     | Diimplementasikan | 201, 400, 401, 403, 503 |
| POST   | `/auth/forgot-password` | Diimplementasikan | 202, 400, 415, 429, 503 |
| POST   | `/auth/reset-password`  | Diimplementasikan | 200, 400, 415, 429, 503 |

### 8.1 Register request

```json
{ "name": "Budi Santoso", "email": "budi@example.com", "password": "ExamplePassword123!" }
```

Response rancangan:

```json
{
  "success": true,
  "message": "Check your email to continue",
  "data": {
    "registrationId": "550e8400-e29b-41d4-a716-446655440000",
    "email": "budi@example.com",
    "requiresVerification": true
  }
}
```

### 8.2 Verify email request

```json
{ "registrationId": "550e8400-e29b-41d4-a716-446655440000", "otp": "012345" }
```

### 8.3 Resend OTP request

```json
{ "registrationId": "550e8400-e29b-41d4-a716-446655440000" }
```

### 8.4 Login lokal

`POST /auth/login` menerima `email` dan `password` sebagai `application/json`. Respons `200` menempatkan token dalam cookie `accessToken` dan `refreshToken` melalui `Set-Cookie`. Body hanya berisi `success`, `message`, dan `data.expiresIn` dalam detik. Respons memakai `Cache-Control: no-store`. `401` memakai pesan yang sama untuk email tidak dikenal, akun tanpa password lokal, dan password salah. `403` diberikan untuk akun tanpa verifikasi email setelah password cocok. Registrasi yang masih pending belum mempunyai akun PostgreSQL dan mengikuti respons `401`. Login dengan form URL-encoded ditolak dengan `415` untuk mengurangi risiko login CSRF dari form lintas situs.

Kedua cookie bersifat host-only dan memakai `HttpOnly`, `SameSite=Lax`, serta `Secure` pada `NODE_ENV=production` (jalankan API via HTTPS). Cookie access berlaku pada path `/`, sedangkan cookie refresh dibatasi ke `/auth/refresh`. Waktu kedaluwarsa cookie mengikuti `exp` JWT.

Untuk frontend beda origin dalam situs yang sama, atur `FRONTEND_URL` ke origin frontend yang tepat dan gunakan `credentials: 'include'` pada `fetch` (atau `withCredentials: true` pada Axios). Pada development, gunakan hostname yang sama di kedua URL, misalnya `localhost` pada frontend dan API meskipun port berbeda. Deployment frontend/API beda situs tidak didukung oleh pengaturan `SameSite=Lax` ini.

Kedua token membawa `sub`, `sid`, `type`, `iat`, `exp`, dan `jti`. Kolom PostgreSQL `sessions.refresh_token` menyimpan SHA-256 refresh token dan diekspos oleh Prisma sebagai `refreshTokenHash`.

### 8.5 Profil, refresh, dan logout

- `GET /auth/me` membaca cookie `accessToken`. Guard memverifikasi signature, expiry, jenis token, dan sesi aktif di PostgreSQL. Respons mengembalikan `id`, `name`, `email`, `avatar`, `emailVerifiedAt`, dan `createdAt`.
- `POST /auth/refresh` membaca cookie `refreshToken`, lalu mengganti hash lama dengan hash baru secara atomik untuk sesi yang sama. Respons mengirim dua cookie baru dan `data.expiresIn`. Rotasi mempertahankan batas kedaluwarsa awal sesi. Jika refresh token yang sudah dirotasi dipakai ulang sebelum kedaluwarsa, sesi tersebut dicabut dan API mengembalikan `401`.
- `POST /auth/logout` mencabut sesi dari access token. `POST /auth/logout-all` mencabut semua sesi milik pengguna yang terautentikasi. Keduanya menghapus cookie browser pada path aslinya. Access maupun refresh token untuk sesi yang dicabut ditolak pada permintaan berikutnya.
- Ketiga endpoint POST sesi di atas membutuhkan header `X-CSRF-Protection: 1` dan tidak membutuhkan body. Gunakan `credentials: 'include'` pada browser beda origin yang sudah diizinkan. Saat akses perlu diperbarui, frontend mengirim hanya satu refresh untuk satu sesi pada satu waktu, lalu mengulang request sebelumnya jika refresh sukses. Refresh paralel dengan token yang sama dapat mencabut sesi karena permintaan kedua terdeteksi sebagai reuse.

### 8.6 Format error

```json
{
  "success": false,
  "statusCode": 400,
  "message": "Invalid or expired OTP",
  "timestamp": "2026-12-04T07:00:00.000Z",
  "path": "/auth/verify-email"
}
```

Field `code` yang stabil untuk kebutuhan frontend (misalnya `EMAIL_NOT_VERIFIED`) masih perlu diteruskan oleh Global Exception Filter jika digunakan. Jangan membocorkan detail internal pada error 5xx.

### 8.7 Google OAuth

- Buka `GET /auth/google` melalui navigasi browser. Callback yang berhasil membuat sesi aplikasi, mengirim dua cookie HttpOnly seperti login lokal, lalu mengarahkan browser ke `FRONTEND_URL`. Jika env tersebut kosong, callback mengarahkan ke `/auth/me`.
- Callback memvalidasi state yang terikat pada cookie browser dan dikonsumsi sekali dari Redis (TTL 5 menit), PKCE S256, serta signature, audience, issuer, expiry, nonce, dan status verifikasi email dari ID token Google.
- Identitas Google memakai `sub`. Untuk akun baru, API mengandalkan email Gmail atau Google Workspace yang terverifikasi. Pemilik alamat pihak ketiga dapat memverifikasi email lewat registrasi lokal terlebih dahulu.
- Jika email sudah terdaftar, callback login mengembalikan `409`. Untuk linking, login dengan akun lokal, panggil `POST /auth/google/link` dengan cookie sesi, header `X-CSRF-Protection: 1`, dan body JSON `{"password":"..."}`. Navigasikan browser yang sama ke `data.authorizationUrl`. Callback memerlukan cookie akses yang sama serta sesi yang masih aktif, dan email Google harus cocok dengan email lokal. Linking mempertahankan sesi yang sedang dipakai.

Pada `GET /auth/google`, API membatasi pembuatan state baru ke 30 permintaan per IP dalam 5 menit. Callback yang sudah memiliki state tetap dapat selesai saat kuota start habis.

### 8.8 Password recovery

- `POST /auth/forgot-password` menerima JSON `{"email":"budi@example.com"}`. API mengantrekan request secara asinkron dan memberi respons generik `202`. Worker hanya mengirim ke akun terverifikasi dengan password lokal. Kode dan password tidak dimasukkan ke antrean.
- `POST /auth/reset-password` menerima JSON `{"email":"budi@example.com","code":"012345","newPassword":"PasswordBaru123!"}`. Kode enam digit berlaku sepuluh menit sejak request, maksimal lima percobaan salah, dan hanya dapat dipakai sekali. Password baru di-hash dengan Argon2id, dan perubahan password, konsumsi kode, serta pencabutan seluruh sesi terjadi dalam satu transaksi.
- Rate limit recovery memakai Redis. Forgot dibatasi 3 request per email dan 20 per IP per jam. Reset dibatasi 10 percobaan per email dan 30 per IP per jam. Login, registrasi, verifikasi, resend, dan konfirmasi password untuk Google linking juga dibatasi. Pelanggaran mengembalikan `429`.
- Persyaratan migrasi, Redis, health check, dan deployment ada di [README](../README.md).

## 9. Struktur folder target saat ini

```text
apps/api/
├── prisma/
│   └── schema.prisma
├── src/
│   ├── common/
│   │   └── filters/http-exception.filter.ts
│   ├── config/swagger.config.ts
│   ├── generated/prisma/
│   ├── infrastructure/
│   │   ├── logger/
│   │   ├── prisma/
│   │   ├── redis/
│   │   └── queue/queue.module.ts
│   ├── modules/
│   │   ├── auth/
│   │   │   ├── dto/
│   │   │   │   ├── register.dto.ts
│   │   │   │   ├── verify-email.dto.ts
│   │   │   │   └── resend-otp.dto.ts
│   │   │   ├── interfaces/
│   │   │   │   ├── pending-registration.interface.ts
│   │   │   │   └── verification-job.interface.ts
│   │   │   ├── processors/auth.processor.ts
│   │   │   ├── services/
│   │   │   │   ├── otp.service.ts
│   │   │   │   └── pending-registration.service.ts
│   │   │   ├── auth.constants.ts
│   │   │   ├── auth.controller.ts
│   │   │   ├── auth.service.ts
│   │   │   └── auth.module.ts
│   │   └── mail/
│   │       ├── interfaces/mail-job.interface.ts
│   │       ├── processors/mail.processor.ts
│   │       ├── services/email-delivery.service.ts
│   │       ├── templates/verification.template.ts
│   │       ├── mail.constants.ts
│   │       ├── mail.service.ts
│   │       └── mail.module.ts
│   ├── app.module.ts
│   └── main.ts
├── .env.example
├── prisma.config.ts
└── package.json
```

Struktur ini mengikuti rancangan terakhir, bukan hasil listing repository aktual.

## 10. Environment configuration

```dotenv
NODE_ENV=development
PORT=4000
FRONTEND_URL=http://localhost:3000
DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/DB_NAME
REDIS_URL=redis://localhost:6379

# Email
RESEND_API_KEY=
MAIL_FROM=

# Registration and OTP (seconds)
OTP_SECRET=
OTP_EXPIRES_IN=300
OTP_MAX_ATTEMPTS=5
OTP_RESEND_COOLDOWN=60
OTP_MAX_RESENDS=3
REGISTRATION_EXPIRES_IN=900

# JWT login lokal
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=
JWT_ACCESS_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d

# Google OAuth (kosongkan ketiganya untuk menonaktifkan)
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_CALLBACK_URL=
```

Port 4000 adalah contoh; gunakan port backend aktual. Login mewajibkan `JWT_ACCESS_SECRET` dan `JWT_REFRESH_SECRET` saat startup. Buat dua nilai berbeda dengan menjalankan `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` dua kali dan simpan masing-masing di `.env` lokal atau secret store. Durasi default adalah `15m` dan `7d`; format menerima `s`, `m`, `h`, atau `d`. Jangan commit `.env` berisi secret. Verifikasi domain pengirim Resend untuk pengiriman ke penerima umum.

## 11. Development progress tracker

**Checkpoint terakhir:** Fase 3 lulus E2E lokal. Login, profile, refresh rotation, logout, dan logout-all teruji dengan PostgreSQL, Redis, dan BullMQ nyata serta penyedia email tiruan. Pengiriman Resend ke inbox masih perlu uji manual.

### Phase 1 — Backend infrastructure

- [x] Prisma schema, migration, generate client (dilalui dalam diskusi)
- [x] PrismaModule dan PrismaService
- [x] ConfigModule dan environment
- [x] Pino Logger
- [x] RedisModule dan RedisService — startup koneksi dikonfirmasi melalui log
- [x] Global Validation Pipe
- [x] Global Exception Filter
- [x] Swagger documentation
- [x] BullMQ QueueModule

### Phase 2 — Registration and email verification

- [x] AuthModule tanpa UsersModule terpisah
- [x] Register DTO dan hashing Argon2id
- [x] MailModule, MailService, MailProcessor
- [x] EmailDeliveryService dan template verifikasi
- [x] OtpService (HMAC, TTL, pembatasan percobaan)
- [x] PendingRegistrationService
- [x] Integrasi register dengan Redis dan BullMQ
- [x] AuthProcessor dan pengiriman OTP
- [x] Verify Email endpoint
- [x] Resend OTP endpoint dan cooldown (implementasi dibahas)
- [x] Konfirmasi ulang seluruh alur pada source code lokal
- [x] Catat hasil pengujian aktual sesuai bagian 12

### Phase 3 — Login and session management (teruji lokal)

- [x] LoginDto
- [x] Validasi email dan password dengan Prisma + Argon2
- [x] Cek status email dan dukungan akun Google-only
- [x] JwtModule dan konfigurasi secret
- [x] Generate access token dan refresh token
- [x] Simpan refresh token hash pada tabel sessions
- [x] JWT Strategy dan Auth Guard
- [x] POST /auth/login
- [x] GET /auth/me
- [x] POST /auth/refresh dengan rotation dan deteksi reuse
- [x] POST /auth/logout
- [x] POST /auth/logout-all
- [x] E2E login dan pembuatan sesi (termasuk dua login untuk satu akun)
- [x] E2E endpoint terproteksi, refresh rotation, dan revocation

### Phase 4 — Google OAuth

- [x] Siapkan env client ID, secret, dan redirect URI. Untuk API di port 4002, daftarkan `http://localhost:4002/auth/google/callback` sebagai Authorized redirect URI di Google Cloud Console.
- [x] Validasi OIDC melalui Google Auth Library
- [x] OAuth state sekali pakai, proteksi CSRF, nonce, dan PKCE
- [x] Google login dan callback
- [x] Cari/buat OAuthAccount berdasarkan provider + sub
- [x] Account linking dengan konfirmasi password lokal
- [x] Integrasi JWT dan session yang sama dengan login lokal
- [x] E2E dengan PostgreSQL dan Redis nyata serta respons Google tiruan
- [x] Uji browser memakai akun Google dan kredensial Cloud Console

### Phase 5 — Password recovery and security

- [x] Forgot password
- [x] Reset password dan revoke session
- [x] Rate limiting per IP/email/registrasi
- [x] Redaksi secret dan data autentikasi pada log
- [x] Hardening queue failure/retry dan Redis configuration
- [x] Automated unit, integration, E2E testing
- [x] Finalisasi Swagger dan README
- [x] CI dan deployment readiness

Tidak digunakan persentase progress karena bobot pekerjaan berbeda dan status source code belum diaudit.

## 12. Testing checklist

E2E dijalankan pada PostgreSQL 16 dan Redis lokal dengan `noeviction`, worker BullMQ nyata, dan penyedia email tiruan. Dari `apps/api`, arahkan `AUTH_E2E_DATABASE_URL` dan `AUTH_E2E_REDIS_URL` ke layanan uji terisolasi, terapkan migrasi pada database uji, lalu jalankan `pnpm test:e2e` dengan Node.js 24. Gunakan skenario manual untuk memastikan pengiriman Resend ke inbox.

E2E Fase 4 mencakup pembuatan akun Google-only, login ulang berdasarkan `sub`, cookie sesi dan refresh, penolakan state yang salah atau dipakai ulang, nonce yang salah, dan account linking eksplisit. Pertukaran code serta verifikasi signature Google disimulasikan dalam pengujian. Uji browser melalui Google masih terbuka.

E2E Phase 5 mencakup respons generik untuk email yang tidak memenuhi syarat, konsumsi kode sekali pakai saat reset paralel, kedaluwarsa, pembatasan percobaan, revokasi access dan refresh token, kompatibilitas login dengan password baru, retry email dengan kode yang sama, serta health check saat dependensi gagal. Jalankan unit test dengan `pnpm --filter api test --runInBand`.

| Test | Skenario                                         | Expected                                                | Aktual                                                          |
| ---- | ------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------- |
| T01  | Register dengan data valid                       | 201; pending Redis; belum ada user DB                   | Lulus E2E                                                       |
| T02  | Email format salah                               | 400                                                     | Lulus E2E                                                       |
| T03  | Email sudah terdaftar                            | 201 generik, ID baru dan petunjuk login lewat email      | Lulus E2E                                                       |
| T04  | Worker memproses job                             | Email OTP diterima; hash tersedia                       | Lulus E2E; inbox nyata belum diuji                              |
| T05  | OTP valid                                        | 200; satu user terverifikasi                            | Lulus E2E                                                       |
| T06  | OTP salah                                        | 400; attempts bertambah                                 | Lulus E2E                                                       |
| T07  | OTP kedaluwarsa                                  | 400                                                     | Lulus E2E                                                       |
| T08  | Lima percobaan salah                             | OTP ditolak termasuk percobaan berikutnya               | Lulus E2E                                                       |
| T09  | Registrasi kedaluwarsa                           | 410                                                     | Lulus E2E                                                       |
| T10  | Resend saat cooldown                             | 429                                                     | Lulus E2E                                                       |
| T11  | Resend setelah cooldown                          | 200; job baru                                           | Lulus E2E                                                       |
| T12  | Resend melebihi batas 3                          | 429                                                     | Lulus E2E                                                       |
| T13  | OTP lama setelah resend                          | Ditolak jika nilainya berbeda                           | Lulus E2E                                                       |
| T14  | OTP terbaru                                      | 200                                                     | Lulus E2E                                                       |
| T15  | Dua resend paralel                               | Satu 200, satu 429                                      | Lulus E2E                                                       |
| T16  | Retry job lama setelah resend                    | Tidak mengaktifkan OTP lama                             | Lulus E2E; jalur worker untuk job lama diuji melalui OtpService |
| T17  | Dua verify paralel                               | Tidak membuat akun ganda                                | Lulus E2E                                                       |
| T18  | PostgreSQL gagal sementara                       | Retry verifikasi selama TTL masih berlaku               | Lulus E2E; kegagalan tulis disimulasikan di PostgreSQL          |
| T19  | Queue gagal enqueue                              | Error terkendali; recovery terdefinisi                  | Lulus E2E; kegagalan enqueue disimulasikan                      |
| T20  | Login dengan akun Google-only/password salah     | 401 generik                                             | Lulus E2E                                                       |
| T21  | `/auth/me` dengan access token dan sesi aktif    | 200; profil tanpa hash atau token                       | Lulus E2E                                                       |
| T22  | `/auth/refresh` dengan cookie aktif              | 200; pasangan cookie baru, hash baru, expiry sesi tetap | Lulus E2E                                                       |
| T23  | Reuse dan refresh paralel dengan token yang sama | Maksimal satu rotasi; sesi terkait dicabut              | Lulus E2E                                                       |
| T24  | Logout satu sesi dan logout semua sesi           | Token sesi yang dicabut ditolak; akun lain tetap aktif  | Lulus E2E                                                       |
| T25  | POST sesi tanpa header CSRF                      | 403                                                     | Lulus E2E                                                       |

### 12.1 Cara testing cepat (development saja)

Gunakan Swagger dan Redis CLI pada data test yang terisolasi:

```redis
TTL auth:otp:cooldown:<registrationId>
DEL auth:otp:cooldown:<registrationId>
EXPIRE auth:otp:register:<registrationId> 0
EXPIRE auth:register:<registrationId> 0
SET auth:otp:resend-count:<registrationId> 3 EX 60
```

Gunakan ID aktual dan hapus cooldown sebelum menguji batas resend. Buat registrasi baru untuk skenario destruktif. Jangan menjalankan command ini terhadap data production. Gunakan test database dan mock email provider pada automated tests.

Konfigurasi TTL testing yang pernah dibahas: OTP 20 detik, cooldown 3 detik, registrasi 60 detik. Kembalikan ke 300/60/900 detik setelah testing. Untuk automated tests, lebih baik kontrol waktu/state dan gunakan mock provider sehingga tidak perlu menunggu email nyata.

## 13. Non-functional requirements dan technical debt

| Area             | Requirement / pekerjaan tersisa                                                                                                                                                  |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security         | Jangan log password, OTP, token, cookie, authorization header; sanitasi error                                                                                                    |
| Brute force      | Batasi percobaan per OTP dan total percobaan per registrasi/email/IP agar resend/register baru tidak menjadi bypass                                                              |
| Email ownership  | Validasi format bukan bukti kepemilikan; gunakan OTP. Google email hanya dipercaya sesuai validasi identitas dan otoritas email provider                                         |
| Google linking   | Jangan gabungkan akun otomatis hanya berdasarkan alamat email                                                                                                                    |
| Consistency      | Redis dan PostgreSQL tidak berbagi transaksi; unique constraint dan registrationId membantu mencegah duplikasi                                                                   |
| Verify recovery  | OTP yang sudah divalidasi masih dapat dicoba selama TTL jika DB gagal; pastikan state dan response retry aman, termasuk saat response hilang                                     |
| Queue failure    | Register membersihkan pending state saat enqueue gagal; resend memulihkan state selama worker belum menerbitkan OTP baru. Kegagalan Redis saat pemulihan masih mengandalkan TTL. |
| Email delivery   | Resend menerima request tidak menjamin inbox delivery; pantau bounce/delivery bila diperlukan                                                                                    |
| Retry            | Job ID dan idempotency key konsisten; klasifikasikan error permanen vs sementara                                                                                                 |
| Redis durability | Gunakan konfigurasi persistensi dan noeviction yang sesuai untuk BullMQ; pertimbangkan isolasi cache dari queue                                                                  |
| Redis cluster    | Lua multi-key yang dibuat mengasumsikan standalone; jika cluster, gunakan hash tags dan kaji kembali key design                                                                  |
| Session security | Rotasi, revocation, expiry, dan reuse detection teruji untuk transport cookie web. Transport token mobile masih perlu ditentukan.                                                |
| API security     | HTTPS production, CORS terbatas, Swagger tidak terbuka publik tanpa perlindungan                                                                                                 |
| Performance      | Pengiriman email asynchronous; target latency numerik belum ditentukan atau diukur                                                                                               |
| Observability    | Structured logs, request correlation, monitoring job gagal tanpa membocorkan secret                                                                                              |

## 14. Next action — melanjutkan pekerjaan

### Step 1: Validasi checkpoint lokal dan konfirmasi inbox

- Pastikan PostgreSQL dan Redis berjalan.
- Jalankan `pnpm dev` dari direktori API.
- Pastikan Prisma, Redis, BullMQ worker, dan konfigurasi email tidak error.
- Buka Swagger `/docs` sesuai port aktual.
- Uji register → terima OTP → verify email → periksa PostgreSQL; uji minimal satu resend dan cooldown.
- Catat hasil pada bagian 12 dan perbarui checklist berdasarkan bukti.

### Step 2: Implementasikan Login Email & Password

1. Buat `src/modules/auth/dto/login.dto.ts`.
2. Validasi email dan password dengan Global Validation Pipe.
3. Cari user berdasarkan email yang sudah dinormalisasi.
4. Jika user tidak ditemukan, tidak memiliki passwordHash, atau password salah, kembalikan 401 generik.
5. Validasi Argon2 hash; tolak akses penuh jika email belum terverifikasi.
6. Ingat bahwa pending registration belum berada di PostgreSQL. Login lokal tidak dapat menganggap akun pending sebagai user DB; arahkan verifikasi dari hasil register, atau desain alur pemulihan pending terpisah bila diperlukan.
7. Setup JWT dan session sebelum menyatakan login selesai; tidak membuat endpoint publik yang mengaku login berhasil tanpa sesi/token valid.

### Step 3: JWT dan session

- Access token: rancangan 15 menit; refresh token: rancangan 7 hari.
- Secret terpisah, payload minimal (`sub`, identitas sesi bila perlu).
- Simpan hash refresh token ke PostgreSQL.
- Terapkan refresh rotation dan revoke session secara aman.
- Setelah selesai, lanjutkan Google OAuth lalu forgot/reset password.

## 15. Definition of Done

Fitur dianggap selesai apabila implementasi ada di repository, lint/build berhasil, acceptance criteria terpenuhi, error handling aman, tidak membocorkan secret, dokumentasi API sesuai implementasi, dan hasil testing dicatat. Fitur production-ready juga harus lulus security hardening dan konfigurasi deployment yang relevan.

## 16. Referensi dokumentasi

- NestJS Authentication: https://docs.nestjs.com/security/authentication
- NestJS Queues: https://docs.nestjs.com/techniques/queues
- NestJS Testing: https://docs.nestjs.com/fundamentals/testing
- NestJS Rate Limiting: https://docs.nestjs.com/security/rate-limiting
- Prisma: https://www.prisma.io/docs
- Redis: https://redis.io/docs/latest/
- BullMQ: https://docs.bullmq.io/
- Resend: https://resend.com/docs/send-with-nodejs
- Google OIDC: https://developers.google.com/identity/openid-connect/openid-connect

---

**Checkpoint untuk deployment:** Terapkan migrasi password recovery dan verifikasi rekam jejak delivery Resend pada lingkungan target.
