# Spesifikasi API Chatly

Untuk integrasi frontend, gunakan origin aplikasi (lokal `http://localhost:8080`). Path REST pada tabel adalah path NestJS. Untuk route yang tersedia melalui BFF, tambahkan prefix `/api`. Contohnya, profil sesi dibaca dari `/api/auth/me`. Health, Swagger, `GET /users/:id` dan endpoint notifikasi merupakan endpoint backend; aplikasi web tidak menyediakan proxy umum ke NestJS.

Saat NestJS berjalan dalam mode development, [Swagger UI](http://localhost:4002/docs) dan [dokumen OpenAPI JSON](http://localhost:4002/docs-json) menyediakan daftar operasi REST dari controller yang terpasang. Untuk menjalankan layanan, lihat [panduan lokal](../readme.txt).

## Konvensi

- Login menggunakan cookie HttpOnly `accessToken` dan `refreshToken`. Browser mengirim cookie same-origin. Refresh melalui `POST /api/auth/refresh`; pertahankan semua header Set-Cookie dari respons.
- Mutasi melalui BFF memerlukan origin aplikasi yang cocok dan header `X-CSRF-Protection: 1`. Browser menetapkan Origin. Gunakan JSON kecuali upload multipart. Untuk FormData, biarkan browser menetapkan boundary.
- Respons data umumnya berbentuk `{ "success": true, "data": ... }`; sejumlah operasi mengembalikan pesan konfirmasi. Redirect OAuth, probe health dan bytes media memiliki format sendiri.
- ID resource berupa UUID. Sequence pesan dan read pointer adalah **string desimal** relatif ke percakapan. Pertahankan sebagai string di wire; gunakan BigInt bila perlu membandingkan.
- Halaman daftar berisi `items`, `nextCursor`, dan `hasMore`. Kirim cursor yang diterima kembali ke operasi yang sama.

## Sesi dan pengguna

| Metode dan path | Input | Hasil |
|---|---|---|
| POST /auth/register | name, username, email, password | Memulai registrasi dan alur OTP |
| POST /auth/resend-otp | registrationId | Kirim ulang sesuai cooldown |
| POST /auth/verify-email | registrationId, otp | Verifikasi registrasi |
| POST /auth/login | email, password | Sesi dan cookie |
| GET /auth/me | cookie access | Profil akun aktif |
| POST /auth/refresh | cookie refresh | Rotasi sesi |
| POST /auth/logout; POST /auth/logout-all | sesi | Akhiri sesi saat ini atau semua sesi akun |
| POST /auth/forgot-password | email | Permintaan pemulihan diterima (202) |
| POST /auth/reset-password | email, code, newPassword | Reset password |
| GET /auth/google; GET /auth/google/callback | redirect browser; callback dari provider | Alur OAuth berbasis state |
| GET /auth/google/status; POST /auth/google/link | sesi; body link berisi password | Status koneksi atau URL otorisasi |
| PATCH /users/me | name dan/atau username | Profil diperbarui |
| PATCH /users/me/avatar | multipart file | Avatar profil diperbarui |
| GET /users/search | q (prefix username, 2–50 karakter), limit, cursor | Profil publik terverifikasi |
| GET /users/:id | UUID pengguna | Profil publik |

## Percakapan, grup dan pesan

Pada tabel ini **C** berarti `/conversations`, **T** berarti `/conversations/:id`, dan **M** berarti `/conversations/:id/messages`. Akses memerlukan sesi. Server memeriksa keanggotaan dan rentang history yang terlihat bagi pengguna.

| Operasi | Input | Hasil |
|---|---|---|
| POST C/direct | recipientId | DIRECT baru (201) atau existing (200) |
| GET C | limit, cursor, q, archived=1 opsional | Daftar percakapan |
| GET C/archived/unread-count | — | Jumlah chat arsip dengan unread |
| GET T | — | Detail, peserta, status percakapan |
| PATCH T/state | action: archive, unarchive, delete; accountId opsional | Ubah daftar/riwayat untuk akun pemanggil |
| GET C/direct/:recipientId/shared | kind: photos atau links; before, limit | Konten bersama yang terlihat |
| POST C/group | name, memberIds[] | Membuat grup |
| PATCH T; PATCH T/avatar | name; multipart file | Admin mengubah nama atau avatar |
| POST T/members | userId | Admin menambah anggota |
| PATCH T/members/:userId; DELETE T/members/:userId | role: ADMIN atau MEMBER untuk PATCH | Ubah role atau keluarkan anggota |
| POST T/leave | — | Keluar dari keanggotaan grup |
| GET M | before atau afterSequence, limit (default 30, maks. 100) | History menurun atau catch-up menaik; cursor eksklusif |
| GET M/search | q, before, limit | Hasil pencarian dalam history yang dapat diakses |
| POST M | clientMessageId, content, replyToId opsional | Pesan teks; 201 baru, 200 replay |
| PATCH M/:messageId | content | Edit teks sendiri hingga lima menit sejak dikirim |
| DELETE M/:messageId | — | Hapus untuk semua, pertahankan posisi tombstone |
| DELETE M/:messageId/me | — | Sembunyikan untuk akun pemanggil |
| POST T/read | sequence | Majukan read pointer |
| POST T/attachments | multipart file, clientMessageId, replyToId opsional | Buat pesan gambar JPEG, PNG atau WebP |
| GET T/attachments/:attachmentId | cookie access | Bytes image/webp privat setelah validasi akses |

Contoh kirim pesan dari aplikasi web:

```js
const payload = { clientMessageId: crypto.randomUUID(), content: "Halo!" };
const response = await fetch(`/api/conversations/${conversationId}/messages`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-CSRF-Protection": "1" },
  body: JSON.stringify(payload),
});
const result = await response.json();
if (!response.ok) throw new Error(result.message);
console.log(result.data.id, result.data.sequence);
```

Jika ACK hilang, retry memakai **clientMessageId dan payload semula**. ID yang sama dengan payload berbeda menghasilkan 409. Untuk gambar, gunakan path attachment dari respons melalui BFF. URL publik avatar dan bytes lampiran privat memiliki kebijakan akses berbeda.

## Endpoint backend lainnya

| Operasi | Fungsi |
|---|---|
| GET /notifications | Daftar notifikasi akun, pagination before dan limit |
| PATCH /notifications/:id/read | Tandai notifikasi akun telah dibaca |
| GET /health/live | Liveness proses |
| GET /health/ready | Memeriksa PostgreSQL dan Redis, 503 jika belum siap |

## Socket.IO

Hubungkan ke namespace `/chat`, transport path `/socket.io/`, pada origin gateway yang sama. Handshake memakai cookie access. Setelah terhubung, join percakapan dan tunggu ACK sebelum mengirim. Leave room menghentikan subscription; keluar dari keanggotaan grup menggunakan REST.

| Event client → server | Payload |
|---|---|
| conversation:join, conversation:leave | conversationId |
| message:send | conversationId, clientMessageId, content, replyToId opsional |
| message:edit, message:delete | conversationId, messageId; edit menambahkan content |
| message:mark-read | conversationId, sequence |
| typing:start, typing:stop, presence:get | conversationId |

ACK sukses menggunakan `success: true` dan dapat menyertakan `data`. ACK gagal menggunakan `success: false`, `code`, dan `message`. Event server meliputi `message:new`, `message:updated`, `message:deleted`, `message:hidden`, `message:read`, `conversation:updated`, `conversation:state`, `typing:updated`, `presence:updated`, `group:updated`, dan `group:membership-revoked`. Saat koneksi pulih, join ulang dan ambil catch-up sampai hasMore bernilai false. Gabungkan ACK, event dan hasil REST berdasarkan identitas pesan agar bubble tidak terduplikasi.

## Penanganan kegagalan

| HTTP | Tindakan klien |
|---|---|
| 400 | Periksa field, panjang teks, cursor dan format UUID. |
| 401 | Pulihkan sesi melalui refresh; bila ditolak, kembali ke login. |
| 403 / 404 | Periksa origin, header CSRF, role atau akses resource. Percakapan yang tidak dapat diakses bisa menghasilkan 404. |
| 409 | Periksa konflik idempotensi, batas edit atau perubahan state. |
| 413 / 415 | Kurangi ukuran atau gunakan format media yang diterima. |
| 429 | Tunda percobaan berikutnya; ikuti Retry-After bila tersedia. |
| 502 / 503 / 504 | BFF atau layanan upstream bermasalah. Periksa health dan status operasi sebelum mengulang mutasi. |
