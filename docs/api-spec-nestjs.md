# Kontrak API NestJS

Dokumen ini mencakup endpoint backend NestJS. Path di tabel adalah path backend
tanpa prefix `/api`. Pada setup lokal, API berjalan di
`http://localhost:4002`. Pada production, gunakan alamat internal yang
ditentukan deployment; browser biasanya mengakses operasi yang diproxy oleh
BFF, bukan alamat backend langsung.

Daftar endpoint browser dan aturan proxy ada di
[kontrak BFF](./api-spec-bff.md). Ikhtisar integrasi ada di
[api-spec.md](./api-spec.md).

## Autentikasi dan format umum

- Sesi menggunakan cookie HttpOnly `accessToken` dan `refreshToken`.
  `accessToken` dikirim pada operasi yang memerlukan sesi. `refreshToken`
  digunakan untuk `POST /auth/refresh`. Cookie memiliki `SameSite=Lax`;
  atribut `Secure` aktif saat `NODE_ENV=production`.
- Operasi yang mengubah state dan memakai `SessionCsrfGuard` memerlukan
  `X-CSRF-Protection: 1`. BFF juga memvalidasi Origin browser sebelum
  meneruskan mutasi.
- JSON sukses umumnya berformat `{ "success": true, "data": ... }`.
  Operasi tertentu menambahkan `message`; health liveness/readiness hanya
  menjawab `{ "success": true }`. Login dan refresh hanya mengembalikan
  metadata sesi di JSON, bukan token.
- Error HTTP berbentuk `{ "success": false, "statusCode": number,
  "message": string | string[], "timestamp": string, "path": string }`.
  `code` dapat disertakan pada sebagian error. Respons 429 dapat memiliki
  header `Retry-After`.
- Validasi DTO menolak input yang tidak dikenal pada route yang menggunakan
  validasi ketat. UUID harus valid; nilai sequence pesan dipertukarkan sebagai
  string desimal.
- Kecuali disebutkan, endpoint di bawah tidak memiliki response schema lengkap
  di dokumen ringkas ini. Gunakan Swagger development untuk rincian OpenAPI.

## Autentikasi

| Metode dan path | Input | Status/hasil |
|---|---|---|
| POST `/auth/register` | JSON: `name`, `username`, `email`, `password` | `201`; pendaftaran dimulai dan email verifikasi dijadwalkan. |
| POST `/auth/resend-otp` | JSON: `registrationId` | `200`; OTP dikirim ulang bila registrasi masih berlaku dan batas kirim mengizinkan. |
| POST `/auth/verify-email` | JSON: `registrationId`, `otp` | `200`; email registrasi diverifikasi. |
| POST `/auth/login` | JSON: `email`, `password` | `200`; menetapkan cookie sesi HttpOnly. |
| GET `/auth/me` | Cookie access | `200`; profil akun aktif. |
| POST `/auth/refresh` | Cookie refresh dan `X-CSRF-Protection: 1` | `200`; rotasi dan pengiriman ulang cookie sesi. |
| POST `/auth/logout` | Cookie access dan `X-CSRF-Protection: 1` | `200`; mencabut sesi aktif dan membersihkan cookie. |
| POST `/auth/logout-all` | Cookie access dan `X-CSRF-Protection: 1` | `200`; mencabut semua sesi akun. |
| POST `/auth/forgot-password` | JSON: `email` | `202`; respons generik untuk email valid agar tidak membocorkan keberadaan akun. |
| POST `/auth/reset-password` | JSON: `email`, `code` (6 digit), `newPassword` | `200`; mengganti password, mencabut sesi, dan membersihkan cookie. |
| GET `/auth/google` | Navigasi browser | Redirect untuk memulai OAuth Google. |
| GET `/auth/google/callback` | Query OAuth dan cookie flow | Menyelesaikan login/tautan akun dan melakukan redirect. |
| GET `/auth/google/status` | Cookie access | `200`; status penautan Google akun aktif. |
| POST `/auth/google/link` | JSON: `password`; cookie access dan `X-CSRF-Protection: 1` | `200`; menghasilkan `authorizationUrl` setelah verifikasi password lokal. |

Registrasi menerima nama maksimal 50 karakter, username 3–40 karakter, email
valid, dan password 8–128 karakter. Login dan request recovery dibatasi laju;
ikuti `Retry-After` bila dikirim.

## Pengguna

Semua endpoint berikut memerlukan cookie access yang valid. Profil pada
`GET /users/:id` hanya menampilkan data publik, tetapi endpoint tetap
memerlukan sesi.

| Metode dan path | Input | Hasil |
|---|---|---|
| PATCH `/users/me` | JSON berisi `name` dan/atau `username`; `X-CSRF-Protection: 1` | Memperbarui profil akun aktif. |
| PATCH `/users/me/avatar` | Multipart: `file`; `X-CSRF-Protection: 1` | Mengganti avatar profil dan mengembalikan profil. |
| GET `/users/search` | Query wajib `q` (2–50 karakter); opsional `limit` (1–50, default 20), `cursor` | Profil publik terverifikasi yang cocok dengan prefix username; akun aktif tidak disertakan. |
| GET `/users/:id` | `id` UUID | Profil publik tanpa email atau rahasia. |

## Percakapan

Semua endpoint percakapan memerlukan sesi dan memeriksa keanggotaan aktif serta
rentang history yang boleh dilihat pengguna.

| Metode dan path | Input | Hasil |
|---|---|---|
| POST `/conversations/direct` | JSON: `recipientId`; CSRF header | `201` bila dibuat, `200` bila percakapan langsung sudah ada. |
| GET `/conversations` | `limit` (1–50, default 20), `cursor`, `q` (2–100 karakter), `archived=1` | Daftar atau pencarian percakapan akun. |
| GET `/conversations/archived/unread-count` | — | Jumlah percakapan arsip yang memiliki pesan belum dibaca. |
| GET `/conversations/:id` | `id` UUID | Detail, anggota, dan status percakapan. |
| PATCH `/conversations/:id/state` | JSON: `action` = `archive`, `unarchive`, atau `delete`; `accountId` opsional; CSRF header | Mengubah state percakapan untuk akun pemanggil. |
| GET `/conversations/direct/:recipientId/shared` | `kind` = `photos` atau `links`; `before`, `limit` | Konten bersama yang dapat dilihat pada percakapan langsung. |

Cursor daftar adalah opaque string; teruskan nilai respons apa adanya. Jika
`accountId` dikirim ke operasi state, nilainya harus sama dengan akun sesi aktif.

## Grup

Seluruh mutasi grup memerlukan sesi, role yang sesuai, dan
`X-CSRF-Protection: 1`. Operasi administrasi grup hanya dapat dilakukan admin.

| Metode dan path | Input | Hasil |
|---|---|---|
| POST `/conversations/group` | JSON: `name`, `memberIds[]` | Membuat grup. Nama 1–100 karakter; maksimal 100 anggota termasuk pembuat. |
| PATCH `/conversations/:id` | JSON: `name` | Mengubah nama grup. |
| PATCH `/conversations/:id/avatar` | Multipart: `file` | Mengganti avatar grup. |
| POST `/conversations/:id/members` | JSON: `userId` | Menambah atau mengaktifkan kembali anggota. |
| PATCH `/conversations/:id/members/:userId` | JSON: `role` = `ADMIN` atau `MEMBER` | Mengubah role anggota; grup harus tetap memiliki admin. |
| DELETE `/conversations/:id/members/:userId` | — | Mengeluarkan anggota dan mencabut aksesnya. |
| POST `/conversations/:id/leave` | — | Keluar dari grup; server menangani promosi anggota bila diperlukan. |

## Pesan dan lampiran

| Metode dan path | Input | Hasil |
|---|---|---|
| GET `/conversations/:conversationId/messages` | `limit` (1–100, default 30), `before` atau `afterSequence` | History lama atau catch-up baru. Cursor eksklusif; gunakan maksimal satu cursor. |
| GET `/conversations/:conversationId/messages/search` | `q` (3–100 karakter), `before`, `limit` | Pencarian literal pada pesan teks yang terlihat. |
| POST `/conversations/:conversationId/messages` | JSON: `clientMessageId`, `content`, `replyToId` opsional; CSRF header | Mengirim teks; `201` untuk pesan baru dan `200` untuk retry idempoten. |
| PATCH `/conversations/:conversationId/messages/:messageId` | JSON: `content`; CSRF header | Mengedit pesan teks sendiri sesuai batas waktu server. |
| DELETE `/conversations/:conversationId/messages/:messageId` | CSRF header | Menghapus pesan untuk peserta lain dan mempertahankan tombstone. |
| DELETE `/conversations/:conversationId/messages/:messageId/me` | CSRF header | Menyembunyikan pesan hanya untuk akun pemanggil. |
| POST `/conversations/:conversationId/read` | JSON: `sequence`; CSRF header | Memajukan read pointer akun. |
| POST `/conversations/:conversationId/attachments` | Multipart: `file`, `clientMessageId`, `replyToId` opsional; CSRF header | Mengirim gambar sebagai pesan. |
| GET `/conversations/:conversationId/attachments/:attachmentId` | Cookie access | Mengembalikan bytes `image/webp` privat setelah validasi akses. |

Konten pesan harus berisi karakter non-whitespace dan maksimal 4.000 karakter.
`clientMessageId` adalah UUID idempotensi: retry harus mengirim ID dan payload
semula; ID yang sama dengan konten berbeda menghasilkan konflik. Sequence
disimpan sebagai string desimal hingga 19 digit. Upload gambar menerima JPEG,
PNG, atau WebP dan tunduk pada limit ukuran konfigurasi backend.

## Notifikasi dan health

`/notifications` dan `/health/*` tersedia langsung di NestJS, tetapi tidak
termasuk route BFF browser.

| Metode dan path | Akses/input | Hasil |
|---|---|---|
| GET `/notifications` | Sesi; `limit` 1–100 (default 30), `before` UUID opsional | Daftar notifikasi akun. |
| PATCH `/notifications/:id/read` | Sesi dan CSRF header; `id` UUID | Menandai notifikasi akun sebagai telah dibaca. |
| GET `/health/live` | Tanpa autentikasi | `200` bila proses HTTP hidup. |
| GET `/health/ready` | Tanpa autentikasi | `200` bila PostgreSQL dan Redis siap; `503` bila dependency belum tersedia. |

## Socket.IO

Koneksi real-time menggunakan Socket.IO di namespace `/chat` dengan transport
path `/socket.io/` dan origin frontend yang dikonfigurasi. Handshake
mengautentikasi cookie access; koneksi ditolak bila origin tidak cocok atau
sesi tidak berlaku. Untuk development, gunakan gateway pada port 8080 agar
origin dan cookie sama dengan aplikasi web.

| Event client → server | Payload |
|---|---|
| `conversation:join`, `conversation:leave` | `{ conversationId }` |
| `message:send` | `{ conversationId, clientMessageId, content, replyToId? }` |
| `message:edit` | `{ conversationId, messageId, content }` |
| `message:delete` | `{ conversationId, messageId }` |
| `message:mark-read` | `{ conversationId, sequence }` |
| `typing:start`, `typing:stop`, `presence:get` | `{ conversationId }` |

Pesan memiliki batas konten 4.000 karakter. `sequence` harus berupa string
desimal. Tunggu ACK `conversation:join` sebelum bergantung pada subscription
ruangan. ACK sukses berbentuk `{ success: true, data? }`; ACK gagal berbentuk
`{ success: false, code, message }`.

Event server mencakup `message:new`, `message:updated`, `message:deleted`,
`message:hidden`, `message:read`, `conversation:updated`,
`conversation:state`, `typing:updated`, `presence:updated`, `group:updated`,
dan `group:membership-revoked`. Setelah reconnect, join ulang percakapan dan
ambil catch-up melalui REST sampai tidak ada halaman berikutnya. Gabungkan ACK,
event, dan hasil REST agar retry tidak membuat bubble duplikat.

Untuk beberapa replika API, siapkan Redis adapter Socket.IO dengan
`CHAT_REDIS_ADAPTER_ENABLED=true` dan prefix channel yang unik sesuai lingkungan.

## Swagger dan OpenAPI

Swagger hanya diaktifkan saat `NODE_ENV` bukan `production`. Pada setup lokal:

- UI: `http://localhost:4002/docs`
- OpenAPI JSON: `http://localhost:4002/docs-json`

Spesifikasi Swagger berasal dari controller NestJS. Ia tidak mendokumentasikan
allowlist, cookie mapping, dan validasi request BFF; rujuk
[kontrak BFF](./api-spec-bff.md) untuk perilaku tersebut.
