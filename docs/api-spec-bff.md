# Kontrak BFF Chatly

BFF berjalan di server Next.js dan merupakan HTTP API yang dipakai aplikasi
browser. Origin lokal adalah `http://localhost:8080`; browser menggunakan
prefix `/api`. BFF meneruskan request ke `BACKEND_API_URL`, bukan ke alamat
backend yang ditentukan oleh browser.

Path NestJS pada kolom terakhir tidak memiliki prefix `/api`. Detail payload,
validasi, dan respons backend ada di [kontrak NestJS](./api-spec-nestjs.md).

## Route yang tersedia

### Autentikasi

Semua route autentikasi memakai `/api/auth`.

| Metode dan path | Path NestJS | Keterangan |
|---|---|---|
| POST `/api/auth/register` | POST `/auth/register` | Memulai pendaftaran dan pengiriman OTP. |
| POST `/api/auth/resend-otp` | POST `/auth/resend-otp` | Mengirim ulang OTP registrasi. |
| POST `/api/auth/verify-email` | POST `/auth/verify-email` | Memverifikasi email registrasi. |
| POST `/api/auth/login` | POST `/auth/login` | Login; BFF meneruskan cookie sesi yang diizinkan. |
| GET `/api/auth/me` | GET `/auth/me` | Membaca profil akun aktif. |
| POST `/api/auth/refresh` | POST `/auth/refresh` | Memperbarui sesi menggunakan cookie refresh. |
| POST `/api/auth/logout` | POST `/auth/logout` | Mengakhiri sesi aktif. |
| POST `/api/auth/logout-all` | POST `/auth/logout-all` | Mengakhiri semua sesi akun. |
| POST `/api/auth/forgot-password` | POST `/auth/forgot-password` | Meminta kode reset password. |
| POST `/api/auth/reset-password` | POST `/auth/reset-password` | Mengatur password baru. |
| GET `/api/auth/google` | GET `/auth/google` | Memulai OAuth Google melalui redirect browser. |
| GET `/api/auth/google/callback` | GET `/auth/google/callback` | Callback OAuth; redirect dibatasi ke tujuan yang dikenal. |
| GET `/api/auth/google/status` | GET `/auth/google/status` | Membaca status koneksi Google akun aktif. |
| POST `/api/auth/google/link` | POST `/auth/google/link` | Meminta URL untuk menautkan akun Google. |

### Pengguna

| Metode dan path | Path NestJS | Keterangan |
|---|---|---|
| GET `/api/users/search` | GET `/users/search` | Pencarian prefix username; parameter yang diteruskan: `q`, `limit`, `cursor`. |
| PATCH `/api/users/me` | PATCH `/users/me` | Memperbarui profil akun aktif. |
| PATCH `/api/users/me/avatar` | PATCH `/users/me/avatar` | Mengunggah avatar sebagai multipart `file`. |

### Percakapan dan grup

| Metode dan path | Path NestJS | Keterangan |
|---|---|---|
| GET `/api/conversations` | GET `/conversations` | Daftar/pencarian percakapan; query `q`, `limit`, `cursor`, `archived`. |
| POST `/api/conversations/direct` | POST `/conversations/direct` | Membuat atau mengambil percakapan langsung. |
| GET `/api/conversations/archived/unread-count` | GET `/conversations/archived/unread-count` | Jumlah percakapan arsip yang belum dibaca. |
| GET `/api/conversations/:id` | GET `/conversations/:id` | Detail percakapan. |
| PATCH `/api/conversations/:id/state` | PATCH `/conversations/:id/state` | Arsip, pulihkan, atau hapus dari daftar akun. |
| GET `/api/conversations/direct/:recipientId/shared` | GET `/conversations/direct/:recipientId/shared` | Konten bersama; query `kind`, `limit`, `before`. |
| POST `/api/conversations/group` | POST `/conversations/group` | Membuat grup. |
| PATCH `/api/conversations/:id` | PATCH `/conversations/:id` | Mengubah nama grup. |
| PATCH `/api/conversations/:id/avatar` | PATCH `/conversations/:id/avatar` | Mengunggah avatar grup sebagai multipart `file`. |
| POST `/api/conversations/:id/members` | POST `/conversations/:id/members` | Menambah atau mengaktifkan kembali anggota grup. |
| PATCH `/api/conversations/:id/members/:userId` | PATCH `/conversations/:id/members/:userId` | Mengubah role anggota. |
| DELETE `/api/conversations/:id/members/:userId` | DELETE `/conversations/:id/members/:userId` | Mengeluarkan anggota grup. |
| POST `/api/conversations/:id/leave` | POST `/conversations/:id/leave` | Keluar dari grup. |

### Pesan dan media

| Metode dan path | Path NestJS | Keterangan |
|---|---|---|
| GET `/api/conversations/:id/messages` | GET `/conversations/:id/messages` | Membaca history atau catch-up; query `before`, `afterSequence`, `limit`. |
| POST `/api/conversations/:id/messages` | POST `/conversations/:id/messages` | Mengirim pesan teks. |
| GET `/api/conversations/:id/messages/search` | GET `/conversations/:id/messages/search` | Mencari pesan; query `q`, `before`, `limit`. |
| PATCH `/api/conversations/:id/messages/:messageId` | PATCH `/conversations/:id/messages/:messageId` | Mengedit pesan sendiri. |
| DELETE `/api/conversations/:id/messages/:messageId` | DELETE `/conversations/:id/messages/:messageId` | Menghapus pesan untuk semua peserta. |
| DELETE `/api/conversations/:id/messages/:messageId/me` | DELETE `/conversations/:id/messages/:messageId/me` | Menyembunyikan pesan untuk akun aktif. |
| POST `/api/conversations/:id/read` | POST `/conversations/:id/read` | Memajukan read pointer. |
| POST `/api/conversations/:id/attachments` | POST `/conversations/:id/attachments` | Mengirim gambar sebagai pesan multipart. |
| GET `/api/conversations/:id/attachments/:attachmentId` | GET `/conversations/:id/attachments/:attachmentId` | Membaca gambar privat setelah otorisasi keanggotaan. |

`:id`, `:recipientId`, `:userId`, dan `:messageId` harus berupa UUID.

## Batasan dan keamanan proxy

- BFF hanya menerima kombinasi metode dan route yang tercantum di atas.
  Kombinasi lain ditolak; route ini bukan proxy umum ke backend.
- Request mutasi harus memiliki `Origin` yang sama persis dengan origin
  `APP_ORIGIN` dan header `X-CSRF-Protection: 1`. BFF juga meneruskan header
  tersebut ke NestJS.
- BFF hanya meneruskan cookie yang diperlukan route. Cookie refresh dibatasi
  ke `/api/auth/refresh`; token tidak tersedia untuk JavaScript.
- Query yang tidak diizinkan tidak diteruskan. Parameter query duplikat,
  UUID path yang tidak valid, cursor pesan yang saling bertentangan, dan body
  yang terlalu besar ditolak.
- Body JSON normal dibatasi 16 KiB; body operasi pesan dibatasi 32 KiB.
  Upload avatar profil/grup dibatasi 2 MiB dan gambar pesan 5 MiB. Validasi
  NestJS tetap berlaku, termasuk limit file yang dikonfigurasi untuk backend.
- Untuk JSON gunakan `Content-Type: application/json`. Upload memakai
  `multipart/form-data`; saat memakai `fetch` dan `FormData`, jangan menetapkan
  header `Content-Type` secara manual.
- Respons diberi kebijakan `no-store`. BFF meneruskan `Retry-After` bila ada.
  Kegagalan upstream 5xx atau timeout menghasilkan respons kegagalan generik;
  status respons JSON upstream non-5xx dipertahankan. Respons non-JSON yang
  bukan bytes gambar ditolak sebagai respons upstream yang tidak terduga.
- Redirect OAuth hanya diteruskan ke host/tujuan yang diizinkan. BFF
  menormalisasi sebagian kegagalan OAuth menjadi redirect ke halaman login
  atau profil.

Contoh mutasi same-origin:

```js
const response = await fetch('/api/conversations/direct', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-CSRF-Protection': '1',
  },
  body: JSON.stringify({ recipientId }),
});

const result = await response.json();
if (!response.ok) throw new Error(result.message);
```

Browser mengirim cookie same-origin secara default. Jangan menyalin access token
ke header atau penyimpanan yang dapat dibaca JavaScript.

## Route NestJS yang tidak diproxy

BFF tidak menyediakan endpoint browser untuk `GET /users/:id`, route
`/notifications`, `/health/*`, atau Swagger. Endpoint tersebut hanya tersedia
langsung pada NestJS dan memiliki aturan akses backend masing-masing. Aplikasi
web juga tidak memiliki proxy generik untuk Socket.IO: pada development,
gateway meneruskan `/socket.io/*` langsung ke NestJS. Lihat
[kontrak NestJS](./api-spec-nestjs.md#socketio).
