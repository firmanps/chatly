# Chatly API

Dokumen ini adalah titik masuk untuk integrasi Chatly. Ada dua lapisan API:

1. **BFF (Backend for Frontend)** di aplikasi Next.js. Browser menggunakan
   endpoint same-origin dengan prefix `/api`. BFF meneruskan hanya route yang
   diizinkan ke NestJS dan mengelola cookie sesi.
2. **NestJS API** menyediakan REST, Socket.IO, health check, dan dokumentasi
   OpenAPI saat development. Endpoint ini bukan proxy publik umum untuk browser.

## Dokumen terkait

- [Kontrak BFF](./api-spec-bff.md): route browser, mapping ke NestJS, cookie,
  perlindungan request, dan batasan proxy.
- [Kontrak NestJS](./api-spec-nestjs.md): operasi REST backend, Socket.IO,
  autentikasi, format respons, dan error.
- [Panduan penggunaan dan pengembangan](../readme.txt): setup lokal serta
  checklist deployment production.

## Origin dan routing

Saat development, browser menggunakan `http://localhost:8080`:

```text
Browser
  ├─ HTTP / dan /api/* ──> Next.js :3000 ──> BFF ──> NestJS :4002
  └─ /socket.io/* ────────────────────────────────> NestJS :4002
```

Port dan origin production ditentukan oleh deployment. Gunakan satu origin
publik untuk web, BFF, cookie, dan koneksi Socket.IO. Jangan mengarahkan browser
ke `BACKEND_API_URL`; alamat tersebut hanya digunakan server Next.js.

Path pada kontrak BFF diawali `/api`. Path pada kontrak NestJS adalah path
backend tanpa prefix `/api`. Tidak semua endpoint NestJS diteruskan oleh BFF.

## Konvensi integrasi

- Autentikasi berbasis cookie HttpOnly `accessToken` dan `refreshToken`.
  Gunakan BFF untuk alur browser agar cookie diteruskan dengan konfigurasi
  path yang sesuai. Jangan membaca token melalui JavaScript.
- Mutasi melalui BFF harus same-origin dan menyertakan
  `X-CSRF-Protection: 1`. Untuk request dari browser, biarkan browser menetapkan
  header `Origin`.
- Kirim JSON untuk operasi JSON. Untuk upload, gunakan `FormData` dan jangan
  menetapkan `Content-Type` sendiri agar boundary multipart tetap benar.
- Respons JSON sukses umumnya berbentuk `{ "success": true, "data": ... }`.
  Redirect OAuth, health check, dan bytes gambar memiliki bentuk respons
  tersendiri.
- ID resource adalah UUID. `sequence`, `before`, dan `afterSequence` pada
  history pesan adalah string desimal; pertahankan sebagai string di wire.
- Pagination menggunakan cursor. Teruskan cursor dari respons ke request
  berikutnya untuk endpoint yang sama.
- Gunakan `clientMessageId` yang sama saat mengulangi pengiriman pesan setelah
  timeout. Jangan mengirim ulang mutasi lain secara otomatis sebelum status
  operasinya diketahui.

## Dokumentasi runtime

Saat NestJS berjalan dengan `NODE_ENV` selain `production`, Swagger tersedia di
`http://localhost:4002/docs` dan OpenAPI JSON di
`http://localhost:4002/docs-json` pada setup lokal. Swagger mendokumentasikan
NestJS, bukan seluruh perilaku BFF atau Socket.IO; gunakan dokumen terkait di
atas untuk kontrak tersebut. Swagger dinonaktifkan oleh aplikasi pada
production.
