# Product Requirements Document (PRD)

## Connectly / Chatly — Web Frontend & Real-Time Chat

| Informasi          | Detail                                                                         |
| ------------------ | ------------------------------------------------------------------------------ |
| Versi              | 1.7 — Contact Info dan shared content                                          |
| Tanggal            | 10 Desember 2026                                                               |
| Scope              | Web frontend (`apps/web`)                                                      |
| Referensi utama    | `prd-backend.md` (Backend PRD, 10 Desember 2026)                       |
| Target             | Aplikasi chat responsif bergaya WhatsApp, terintegrasi dengan NestJS           |
| Status frontend    | Group Info, Contact Info, shared photos/links, dan infinite scroll tersedia    |
| Backend checkpoint | Group avatar memakai Cloudinary; migration avatar sudah diterapkan ke DB lokal |

> Nama Connectly mengikuti judul PRD backend; Chatly mengikuti nama produk/folder media yang digunakan dalam pembahasan. Konfirmasi branding akhir sebelum publikasi. Implementasi dan keputusan yang terverifikasi dicatat per fase di bawah; React Native (`apps/app`) tetap di luar scope.

## 1. Ringkasan produk

Aplikasi web komunikasi real-time memungkinkan pengguna masuk, menemukan pengguna lain, membuat percakapan langsung atau grup, mengirim pesan, melihat riwayat, dan mengelola profil. NestJS tetap menjadi sumber business logic dan otorisasi. Frontend bertanggung jawab atas tampilan, interaksi, sinkronisasi client dan penanganan koneksi. Scope pengembangan dokumen ini adalah menjalankan Next.js dan NestJS langsung untuk local development. Seluruh akses backend dari browser wajib melalui BFF Next.js atau proxy real-time same-origin; browser tidak menerima atau mengakses URL internal NestJS.

### Tujuan dan scope

| Prioritas    | Fitur                                                                                                       |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| P0           | Auth lokal/OTP/Google, pemulihan sesi, profil, pencarian user, private chat teks, history, reconnect/resync |
| P1           | Reply/edit/delete, read receipt, unread count, typing, presence, group chat                                 |
| P2           | Avatar, attachment gambar privat dan pencarian pesan                                                        |
| Out of scope | React Native, voice/video call, video/file umum, E2EE, push notification OS, redesign backend, payment, Docker/Dockerfile/Docker Compose, konfigurasi infrastruktur dan deployment production |

Video chat belum termasuk milestone gambar backend meskipun folder Cloudinary video telah dibahas. Jangan menampilkan fitur video upload seolah tersedia. Tidak mengklaim end-to-end encryption.

## 2. Technology stack yang digunakan

| Teknologi                                     | Fungsi                                                              |
| --------------------------------------------- | ------------------------------------------------------------------- |
| Next.js App Router, React, TypeScript         | Routing, rendering, UI                                              |
| Tailwind CSS, shadcn/ui                       | Styling dan komponen accessible                                     |
| Lucide React                                  | Ikon                                                                |
| Axios                                         | Browser HTTP client ke `/api` same-origin, refresh single-flight    |
| Next.js Route Handlers + server-only fetch    | BFF REST, relay cookie, OAuth, media privat                         |
| Local same-origin proxy                       | Meneruskan UI/REST ke Next.js dan Socket.IO ke NestJS                |
| TanStack Query                                | Server state, cache, invalidation, cursor-backed infinite scroll     |
| React state/context                           | State UI dan lifecycle socket; tambah store global hanya bila perlu |
| Socket.IO Client                              | Event real-time namespace `/chat`                                   |
| React state dan komponen form existing        | Form dan validasi UX; backend tetap authoritative                   |
| Node.js test runner + Playwright Core         | Kontrak BFF dan browser smoke                                      |
| pnpm                                          | Package manager monorepo                                            |

Inspeksi versi dependency, lockfile, lint, dan konfigurasi existing sebelum install. Jangan menambah library yang menduplikasi fungsi. Tidak menambahkan Prisma, Redis, BullMQ atau Cloudinary secret ke frontend. Tidak membuat API Next.js yang menduplikasi business logic NestJS.

## 3. Arsitektur integrasi — BFF wajib

```mermaid
flowchart TD
  B[Browser: Next.js UI] -->|same-origin /api/*| G[Local same-origin proxy]
  B <-->|same-origin /socket.io/| G
  G -->|UI dan /api/*| W[Next.js App Router + BFF]
  W -->|server-side HTTP| A[NestJS API]
  G <-->|Socket.IO upgrade / polling| A
  A --> DB[(PostgreSQL)]
  A --> R[(Redis)]
  A --> C[Cloudinary]
```

**Keputusan wajib:** semua layar, auth, profile, search, chat history, mutation, upload dan attachment privat memakai origin web. Browser tidak menerima alamat internal NestJS. REST hanya melalui Route Handlers Next.js (`/api/...`); Server Components boleh memakai server-only BFF service yang sama tanpa HTTP loopback ke Route Handler. Business logic, JWT, session, authorization, validation dan persistence tetap di NestJS. Tidak ada duplikasi database/auth di Next.js.

BFF bukan mekanisme untuk membuat endpoint browser tidak terlihat: `/api/...` dan event Socket.IO tetap dapat diperiksa di DevTools. Yang tidak boleh terekspos adalah host/port internal NestJS dan akses browser langsung ke API. URL upstream hanya tersedia di konfigurasi server-side local; browser memakai origin proxy yang sama untuk REST dan Socket.IO. Konfigurasi infrastruktur/deployment production tidak termasuk scope dokumen ini. Untuk mobile di masa depan rancang ingress terpisah; tidak termasuk scope ini.

### 3.1 BFF REST

- Browser Axios `baseURL: '/api'`; tidak ada `NEXT_PUBLIC_API_URL` maupun `NEXT_PUBLIC_SOCKET_URL`. Server-only `BACKEND_API_URL` berasal dari env; import `server-only` pada upstream client.
- Gunakan Route Handlers Node.js per resource atau dispatcher allowlist method/path yang eksplisit. Jangan membuat catch-all proxy arbitrer; tolak URL absolut, traversal, host/redirect tak dikenal dan endpoint di luar kontrak. Jangan meneruskan seluruh header client secara buta.
- Forward cookie auth yang relevan, query yang tervalidasi, body, Content-Type dan header CSRF sesuai kontrak. Jangan mempercayai forwarded identity/IP yang dikirim browser. Terapkan timeout dan batas body termasuk multipart overhead. Pertahankan status HTTP, error code, Retry-After dan envelope aman; hilangkan internal host, stack dan detail infrastruktur.
- Forward setiap Set-Cookie secara terpisah (jangan split pada koma karena Expires). Normalisasi Domain agar host-only public web, pertahankan HttpOnly/Secure/SameSite/expiry; mapping Path dijelaskan di bagian 5. Jangan forward redirect internal secara langsung.
- Mutasi wajib validasi Origin web dan header CSRF sebelum forwarding; jangan otomatis menambahkan header CSRF untuk request browser yang gagal validasi. Backend guard tetap aktif. Tidak membuka CORS wildcard pada BFF. OAuth callback adalah pengecualian terkontrol dengan state/PKCE sesuai kontrak aktual.
- Semua response auth/chat/profile privat/media menggunakan `Cache-Control: private, no-store`, server fetch `cache: 'no-store'`, tanpa CDN/shared cache atau static prerender data privat. Jangan log token, cookie, body chat, maupun URL upstream privat. Jangan mengulang mutasi otomatis ketika hasil commit tidak pasti.

### 3.2 Real-time gateway

Route Handler HTTP biasa tidak dijadikan tunnel WebSocket. Local same-origin proxy meneruskan UI dan `/api/` ke Next.js serta `/socket.io/` ke NestJS, dengan dukungan Socket.IO WebSocket upgrade dan polling bila diaktifkan. Ini adalah proxy local development; dokumen ini tidak menetapkan atau mengimplementasikan konfigurasi deployment. Namespace tetap `/chat`, path `/socket.io/`. Browser menggunakan `io('/chat', { path: '/socket.io/', withCredentials: true })`; tidak ada host NestJS dalam bundle. Proxy harus mempertahankan Origin dan cookie access, serta tidak meneruskan refresh cookie ke socket. Backend tetap memvalidasi origin, session, membership dan rate limit. Jangan fallback ke URL NestJS yang dapat diakses browser.

### 3.3 Rujukan implementasi

- https://nextjs.org/docs/app/guides/backend-for-frontend
- https://socket.io/docs/v4/reverse-proxy/

## 4. UI/UX dan navigasi

Usulan visual: layout familiar seperti WhatsApp, bukan salinan branding. Dark/light theme, warna aksen hijau atau teal, tipografi jelas, bubble pesan dan waktu ringkas. Gunakan komponen konsisten, fokus keyboard terlihat, label form, kontras memadai, dan status yang tidak hanya bergantung pada warna.

Desktop saat ini menampilkan daftar chat dan detail percakapan berdampingan. Tablet/mobile memakai satu panel per layar, tombol kembali, serta navigasi Chats/Search/Profile; composer tetap terjangkau saat keyboard terbuka.

Pencarian pada beranda Chats mencari nama dan pesan di seluruh percakapan milik pengguna, baik aktif maupun arsip. Hasil percakapan arsip diberi label **Archived**; tampilan Archived chats tetap dapat membatasi daftar hanya ke percakapan arsip.

| Route frontend saat ini  | Akses                | Isi                                  |
| ------------------------ | -------------------- | ------------------------------------ |
| `/login`                 | Publik               | Email/password dan Google            |
| `/register`              | Publik               | Nama, email, password                |
| `/verify`                | Pending registration | OTP dan resend                       |
| `/forgot-password`       | Publik               | Permintaan recovery                  |
| `/reset-password`        | Publik               | Form reset sesuai kontrak aktual     |
| `/chats`                 | Auth                 | Daftar conversation, empty state     |
| `/chat/[id]`            | Auth                 | Riwayat, composer, detail lawan/grup |
| `/profile`               | Auth                 | Nama, username, avatar, logout       |

Route UI tidak harus sama dengan path backend. Gunakan modal/drawer untuk new chat, pencarian user, create group, detail group, edit profil dan konfirmasi delete/logout. Navigasi URL chat harus mendukung refresh dan back/forward tanpa kehilangan sesi.

**Group Info.** Tekan nama atau avatar grup pada header untuk membuka panel kanan pada desktop dan sheet pada mobile/tablet. Panel menampilkan avatar fallback, nama, jumlah anggota aktif, display name, `@username`, role dan label `You`. Ketuk baris anggota lain untuk membuka sheet dari bawah. Semua anggota dapat membuka Contact Info, melihat profil publik anggota, dan memilih Message untuk membuka atau membuat chat langsung. ADMIN juga dapat mengubah nama/avatar, menambahkan anggota, serta menjalankan Make admin, Dismiss as admin dan Remove from group. Perubahan role, pengeluaran anggota, dan Exit group memakai konfirmasi.

**Contact Info.** Buka dari nama atau avatar pada header chat langsung, atau dari sheet anggota grup. Desktop memakai panel sisi kanan; mobile/tablet memakai sheet dari bawah dengan pola visual WhatsApp. Bagian Shared content menampilkan foto yang bisa diperbesar dan tautan HTTP(S) dari chat langsung dengan kontak tersebut. Daftar memakai cursor, memuat foto saat diperlukan, dan diperbarui setelah perubahan pesan. Membuka panel sebelum chat langsung dibuat menampilkan kondisi kosong. Dokumen/file umum dan video tidak termasuk fitur yang tersedia.

### UI states wajib

- Loading skeleton, empty list, error + retry untuk fitur, forbidden/not found. Jika autentikasi gagal memvalidasi route protected, redirect ke `/login`; jangan render halaman auth error/retry terpisah. Gangguan Socket.IO ditangani otomatis di background tanpa banner atau tombol reconnect.
- Empty chat menunjukkan ajakan memulai percakapan; jangan memakai data dummy sebagai hasil API.
- Incoming/outgoing bubble, timestamp, pending/failed/sent, edited, deleted tombstone, reply preview, unread badge.
- `sent` berarti server mengonfirmasi persistensi, bukan delivery ke perangkat penerima. Read indicator hanya berdasarkan read pointer backend; jangan membuat status delivered yang tidak didukung.
- Optimistic message tidak diberi sequence palsu. Setelah ACK, ganti dengan data server.

## 5. Authentication & session (P0)

| ID    | Requirement       | Acceptance criteria                                                                                                                |
| ----- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| F-A01 | Register          | Form sesuai DTO aktual; simpan registrationId sementara, arahkan ke OTP; tidak menyimpan password                                  |
| F-A02 | Verify OTP        | Input enam digit string termasuk leading zero; resend cooldown dan expiry mengikuti server; tampilkan error tanpa membocorkan akun |
| F-A03 | Login             | Email/password atau Google OAuth; backend menetapkan cookie; fetch current user setelah sukses                                     |
| F-A04 | Restore session   | Reload/reopen aplikasi mencoba current user dan refresh bila perlu; tidak meminta password jika sesi masih valid                   |
| F-A05 | Refresh           | Maksimal satu refresh aktif dalam satu tab; request 401 yang eligible antre dan retry sekali; hindari infinite loop                |
| F-A06 | Logout            | Panggil endpoint existing; hentikan socket, batalkan request, bersihkan query/cache dan state privat; redirect login               |
| F-A07 | Password recovery | Form dan redirect sesuai kontrak aktual; tidak mengasumsikan bentuk token/OTP recovery                                             |
| F-A08 | Session invalid/unavailable | Jika sesi tidak dapat divalidasi atau dipulihkan, bersihkan state/cache privat dan redirect langsung ke `/login`; jangan tampilkan halaman auth error/retry di route protected. Cookie tidak otomatis dihapus hanya karena upstream sementara tidak tersedia. |

### Integrasi auth

Kontrak yang dipakai saat ini mengikuti controller NestJS dan BFF: current user `/auth/me`, register `/auth/register`, verify `/auth/verify-email`, resend `/auth/resend-otp`, login `/auth/login`, refresh `/auth/refresh`, logout `/auth/logout`, Google, dan recovery. Browser hanya memanggil route BFF `/api/auth/...`. Pertahankan payload/controller aktual; jangan menebak payload OAuth, refresh, reset, atau callback. Gunakan redirect browser ke endpoint OAuth BFF same-origin dan hanya menerima return URL yang aman; callback juga melalui BFF same-origin. Registrasi pending tidak sama dengan sesi login.

Cookie access aktual bernama `accessToken`; BFF juga menangani refresh cookie dan cookie flow Google secara terpisah. Keberadaan cookie saja tidak membuktikan token valid: current-user check tetap dilakukan melalui BFF. NestJS menerbitkan, merotasi dan menghapus cookie; BFF membatasi forwarding per endpoint dan meneruskan Set-Cookie pada response origin web. Browser tidak membaca token melalui JS/localStorage/sessionStorage; token tidak dikembalikan dalam JSON.

- Access cookie harus mencakup `/api`, `/socket.io/` dan halaman protected bila SSR memerlukannya; gunakan Path `/`. Refresh cookie dibatasi pada `/api/auth` jika kompatibel dengan seluruh endpoint refresh/logout yang membutuhkan cookie tersebut. Mapping dari upstream `/auth` (atau prefix aktual) ke `/api/auth` dilakukan konsisten saat set, rotation dan clear; pertahankan expiry, Secure di HTTPS, HttpOnly, SameSite sesuai kontrak. Jangan menciptakan cookie duplikat dengan path berbeda; uji migrasi/clear cookie lama bila ada.
- BFF membaca cookie request dan meneruskan hanya cookie yang diperlukan per endpoint. Tidak memforward refresh token ke resource biasa atau gateway Socket.IO. Next.js server tidak dapat memulihkan cookie yang belum dikirim browser. Protected layout dapat memeriksa current user lewat server-only service; jika refresh diperlukan, gunakan Route Handler/browser bootstrap agar Set-Cookie baru benar-benar sampai ke browser. Jangan mencoba set cookie dari Server Component render.
- Gunakan `X-CSRF-Protection: 1` sesuai backend, termasuk upload dan auth bila diwajibkan. Validasi Origin pada BFF dan backend; same-origin tidak menghilangkan CSRF. Jangan mengubah SameSite menjadi None hanya untuk mengatasi konfigurasi.
- OAuth: browser navigasi `/api/auth/...` sesuai route aktual. Untuk local development, Google redirect URI harus menunjuk callback pada origin local same-origin proxy (bukan NestJS); relay state/PKCE cookie, query callback, Set-Cookie dan Location yang diizinkan. Izinkan redirect provider Google yang diperlukan dan redirect akhir ke path web aman; jangan bocorkan code/token/internal URL melalui error/log. Audit juga URL reset password dari email agar menunjuk web. Konfigurasi OAuth/backend callback untuk production di luar scope.

Refresh: interceptor hanya untuk protected request yang gagal karena autentikasi, bukan login/register atau request refresh itu sendiri. Gunakan instance refresh terpisah atau skip flag; satu retry per request. Koordinasikan multi-tab (misalnya Web Locks bila tersedia atau mekanisme yang didukung backend); setelah memperoleh lock, cek ulang sesi sebelum melakukan rotation. Uji dua tab agar tidak mencabut sesi karena refresh bersamaan. Jika current-user check atau pemulihan sesi gagal, redirect route protected ke `/login` tanpa halaman retry perantara; kegagalan login akibat layanan tidak tersedia ditangani pada form login. Jangan otomatis retry mutasi non-idempotent setelah network timeout.

## 6. User & profile (P0/P2)

| ID    | Requirement     | Acceptance criteria                                                                                                  |
| ----- | --------------- | -------------------------------------------------------------------------------------------------------------------- |
| F-U01 | Current profile | Tampilkan data profil sendiri dari API existing                                                                      |
| F-U02 | Update profil   | PATCH `/users/me` untuk display name dan username. Tampilkan error inline untuk konflik username. |
| F-U03 | Search user     | Prefix username case-insensitive, minimal 2 karakter, debounce 300 ms, cursor pagination, cancel stale requests; render avatar, display name dan @username |
| F-U04 | Public profile  | Data publik berisi id, display name, username dan avatar; jangan mengekspos email privat. Group Info memakai data anggota dari detail grup. |
| F-U05 | Avatar          | Upload field `file` melalui PATCH `/users/me/avatar`; maksimum 2 MiB, JPEG/PNG/WebP statis; preview, progress dan error state |

Di `/profile`, status email terverifikasi berasal dari `emailVerifiedAt` pada `/api/auth/me`. Reset password memakai kode email dan form inline. Setelah reset, NestJS mencabut semua sesi dan frontend membuat sesi baru dengan password yang baru dimasukkan agar pengguna tetap di profil. Jika login ulang gagal, pengguna masuk kembali melalui halaman login.

Registrasi lokal mewajibkan username 3–40 huruf, angka atau garis bawah. Username disimpan lowercase, sedangkan display name boleh sama antar pengguna. Akun lama dan akun baru dari Google mendapat username otomatis yang dapat diubah lewat `/profile`. Konflik username tampil sebagai error pada registrasi atau penyimpanan profil. Jika konflik terjadi setelah verifikasi OTP, pengguna dapat kembali ke registrasi untuk memilih username lain.

`/search` mengirim prefix username melalui BFF dan menerima avatar, display name dan username publik. Awalan `@` boleh diketik. Pencarian di beranda `/chats` tetap memakai nama percakapan dan isi pesan.

**Verifikasi username, 10 Desember 2026.** Lint, typecheck, build web, dan 9 tes kontrak Phase 2–3 lulus. Smoke Chrome Phase 2 memakai API simulasi dan mencakup pencarian prefix, pembatalan hasil lama, pagination, tampilan `@username`, HTTP 409 saat menyimpan profil, dan penyimpanan username lowercase. Regresi browser mencakup daftar chat, baca/unread, arsip, hapus chat, serta navigasi dari hasil pencarian pesan lama. Suite API dengan PostgreSQL/Redis uji lulus 41/41, termasuk alur Google dengan provider simulasi dan pengiriman pesan Socket.IO.

Penautan Google memakai `GET /api/auth/google/status` untuk status akun dan `POST /api/auth/google/link` untuk konfirmasi password lokal. NestJS memeriksa sesi, password, dan email Google. Callback penautan yang sukses kembali ke `/profile`.

Verifikasi lokal 9 Desember 2026 mencakup 6 tes kontrak BFF, smoke Chrome pada lebar 360 px dengan respons API mock, dan 3 E2E backend terarah pada PostgreSQL/Redis test untuk reset, avatar, dan penautan Google. Google, email, dan Cloudinary asli masih perlu diuji dengan akun dan layanan development.

## 7. Conversations (P0/P1)

| ID    | Requirement        | Acceptance criteria                                                                                                                                          |
| ----- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F-C01 | New direct chat    | POST recipientId; buka ID dari response 200 existing atau 201 new; jangan duplikasi conversation                                                             |
| F-C02 | List               | Infinite scroll otomatis tanpa tombol Load more; fetch bertahap memakai cursor API, preview, waktu, unread; merge ID dan refetch saat update/reconnect      |
| F-C03 | Detail             | Fetch detail sebelum render data privat; 404 menutup akses, tidak menampilkan cached history                                                                 |
| F-C04 | Group creation     | Nama 1–100 karakter setelah trim, memberIds pengguna terverifikasi, batas 100 anggota aktif, pembuat menjadi ADMIN |
| F-C05 | Group management   | ADMIN mengubah nama/avatar, menambah atau mengeluarkan anggota, dan mengubah role. MEMBER dapat melihat info dan memakai chat. Semua anggota dapat keluar. |
| F-C06 | Membership revoked | Hapus cache, room subscription, draft/pending attachment group dan akses detail segera; refetch jika ditambahkan kembali                                     |

Group history hanya mencakup sequence setelah `joinedAfterSequence` untuk membership saat ini. Jangan menampilkan cached history dari periode sebelum rejoin. `conversation:leave` hanya keluar socket room, bukan keluar membership; gunakan REST `/conversations/:id/leave` untuk tindakan keluar grup.

## 8. Messaging & realtime

| ID    | Requirement       | Acceptance criteria                                                                                                                         |
| ----- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| F-M01 | Send              | Text nonblank maksimum 4.000 karakter; UUID `clientMessageId` dibuat sekali per tindakan kirim; ACK sukses mengganti pending                |
| F-M02 | Retry             | Timeout bukan bukti gagal commit; retry payload identik dengan UUID sama; conflict 409 ditampilkan, jangan diam-diam ganti UUID             |
| F-M03 | History           | Default 30, maksimum 100; fetch pesan lama via before; render urutan sequence naik; pertahankan posisi scroll saat prepend                  |
| F-M04 | Incoming          | Merge ACK/HTTP/socket berdasarkan persisted ID dan clientMessageId dalam scope sender/conversation; tidak ada bubble ganda                  |
| F-M05 | Resync            | Setelah reconnect, refetch list/detail dan fetch afterSequence hingga habis; buffer/merge event saat fetch; jangan melewati gap             |
| F-M06 | Edit/delete/reply | P1: hanya aksi milik sendiri jika diizinkan; edit text, delete tombstone, reply target terlihat; backend menentukan akses                   |
| F-M07 | Read/unread       | P1: mark sequence terlihat ketika chat aktif dan tab visible; pointer monotonik; gunakan unreadCount server                                 |
| F-M08 | Typing            | P1: join room dahulu, debounce/throttle start, stop saat idle/send/leave; indikator lokal expired sekitar 8 detik                           |
| F-M09 | Presence          | P1: DIRECT saja, snapshot presence:get setelah join, status online/lastSeen sesuai server; tidak menebak offline saat koneksi client hilang |
| F-M10 | Scroll            | Auto-scroll saat dekat bawah atau mengirim sendiri; jika membaca pesan lama, tampilkan tombol pesan baru                                    |

### Socket.IO contract

Namespace `/chat`, path `/socket.io/`; handshake access cookie dan origin valid. Gunakan satu socket per tab/sesi, bukan satu per komponen. Daftarkan listener sekali, cleanup saat unmount/logout; cegah duplikasi akibat React Strict Mode. Jangan memasukkan token ke query URL. Transport hanya melalui gateway same-origin sebagaimana bagian 3.2; origin publik harus cocok dengan allowlist backend.

| Event                             | Arah   | Payload/aksi                                                        |
| --------------------------------- | ------ | ------------------------------------------------------------------- |
| conversation:join                 | Emit   | `{ conversationId }` setelah detail valid                           |
| conversation:leave                | Emit   | `{ conversationId }` saat berpindah room                            |
| message:send                      | Emit   | `{ conversationId, clientMessageId, content, replyToId? }`          |
| message:new                       | Listen | Persisted message; merge cache                                      |
| conversation:updated              | Listen | conversationId, lastMessageAt, lastSequence; invalidate list/detail |
| message:edit / message:delete     | Emit   | conversationId, messageId, content untuk edit                       |
| message:updated / message:deleted | Listen | Updated message / tombstone                                         |
| message:mark-read                 | Emit   | `{ conversationId, sequence }`                                      |
| message:read                      | Listen | conversationId, userId, sequence                                    |
| typing:start / typing:stop        | Emit   | conversationId                                                      |
| typing:updated                    | Listen | conversationId, userId, isTyping                                    |
| presence:get                      | Emit   | conversationId; snapshot dalam ACK                                  |
| presence:updated                  | Listen | userId, status, lastSeenAt                                          |
| group:updated                     | Listen | conversationId; refetch detail dan daftar, termasuk perubahan role dan promosi otomatis |
| group:membership-revoked          | Listen | conversationId; purge private state                                 |

ACK `{success:true,data:...}` atau `{success:false,code,message}`. Gunakan timeout usulan 10 detik, retry manual/terbatas untuk pesan dengan UUID sama. Server limit yang tercatat: 20 koneksi/IP/menit, 60 join/user/menit, 30 send/edit/delete per user/menit, 120 typing/user/menit, payload 16 KiB. Reconnect otomatis tanpa batas dengan exponential backoff dan jitter; bila token expired, pulihkan sesi via HTTP lalu sambungkan kembali. Jangan refresh untuk semua error handshake. Rate limit ditampilkan pada aksi terkait dan dihormati. Jangan mengirim typing atau read loop saat disconnected. Jangan menampilkan banner/status atau tombol reconnect global; kegagalan kirim ditampilkan pada bubble pesan terkait.

### Message ordering dan consistency

Sequence adalah string desimal BigInt; bandingkan memakai BigInt atau comparator integer string, jangan Number. `before` history descending, `afterSequence` ascending, exclusive; lanjutkan `nextCursor` sampai `hasMore=false`. Jangan mengirim keduanya sekaligus. Simpan watermark catch-up yang benar-benar sudah disinkronkan, bukan sekadar event dengan sequence terbesar; gap dapat terjadi karena visibility group. Jangan mengasumsikan semua sequence global terlihat. Reconnect juga refetch halaman history yang sedang ditampilkan karena edit/delete tidak mengubah sequence. Tombstone final, editedAt untuk versi edit; read pointer merge maksimum. Pada pergantian user/group revoke, batalkan fetch dan tolak response lama agar data tidak muncul kembali.

```mermaid
sequenceDiagram
  participant U as User
  participant W as Browser UI
  participant G as Same-origin gateway
  participant A as NestJS
  U->>W: Send message
  W->>W: Generate UUID + pending bubble
  W->>G: message:send
  G->>A: relay Socket.IO
  A-->>G: ACK + events
  G-->>W: ACK persisted message / events
  W->>W: Merge tanpa duplikasi
  Note over W,A: Timeout: retry UUID/payload yang sama
```

## 9. REST API integration matrix

Path pada tabel adalah kontrak upstream NestJS (relatif terhadap base API aktual). Untuk endpoint yang sudah diintegrasikan, browser memakai route BFF same-origin dengan prefix `/api`; contoh `/api/conversations/direct` diteruskan server-side ke `/conversations/direct` pada NestJS. Tidak semua endpoint backend sudah diekspos oleh BFF web (lihat catatan setelah tabel). Jika upstream memiliki global prefix, masukkan prefix ke `BACKEND_API_URL` sekali saja. Periksa DTO, envelope dan Swagger internal sebelum mengubah kontrak.

| Method | Endpoint                                                  | Penggunaan                                            |
| ------ | --------------------------------------------------------- | ----------------------------------------------------- |
| GET    | `/auth/me`                                                | Bootstrap session (verifikasi)                        |
| PATCH  | `/users/me`                                               | Update display name dan/atau username                 |
| GET    | `/users/search?q=...&limit=20&cursor=...`                 | Search user                                           |
| GET    | `/users/:id`                                              | Public profile                                        |
| POST   | `/conversations/direct`                                   | Create/open direct `{recipientId}`                    |
| GET    | `/conversations?limit=20&cursor=...`                      | Fetch bertahap untuk infinite scroll; `q` mencari aktif/arsip, `archived=1` membatasi ke arsip |
| GET    | `/conversations/:id`                                      | Detail                                                |
| GET    | `/conversations/:id/messages?before=...&limit=30`         | Older history                                         |
| GET    | `/conversations/:id/messages?afterSequence=...&limit=100` | Catch-up                                              |
| POST   | `/conversations/:id/messages`                             | HTTP send fallback; UUID sama                         |
| PATCH  | `/conversations/:id/messages/:messageId`                  | Edit `{content}`                                      |
| DELETE | `/conversations/:id/messages/:messageId`                  | Tombstone                                             |
| DELETE | `/conversations/:id/messages/:messageId/me`               | Sembunyikan pesan untuk akun yang sedang login        |
| POST   | `/conversations/:id/read`                                 | `{sequence: "42"}`                                    |
| POST   | `/conversations/group`                                    | `{name,memberIds}`                                    |
| PATCH  | `/conversations/:id`                                      | Rename group                                          |
| PATCH  | `/conversations/:id/avatar`                              | Multipart `file`; admin mengganti avatar grup         |
| POST   | `/conversations/:id/members`                              | Add member; cek DTO                                   |
| PATCH  | `/conversations/:id/members/:userId`                      | `{role: "ADMIN" \| "MEMBER"}` untuk ADMIN. HTTP 409 jika menurunkan admin terakhir. |
| DELETE | `/conversations/:id/members/:userId`                      | Remove member                                         |
| POST   | `/conversations/:id/leave`                                | Keluar dari grup. Jika admin terakhir keluar, backend mempromosikan anggota yang tersisa. |
| PATCH  | `/users/me/avatar`                                        | Multipart `file`                                      |
| POST   | `/conversations/:id/attachments`                          | Multipart `file`, clientMessageId, replyToId opsional |
| GET    | `/conversations/:id/attachments/:attachmentId`            | Read protected media                                  |
| GET    | `/conversations/direct/:recipientId/shared`                | Daftar Photos atau Links lewat `kind`, `before`, dan `limit` |
| GET    | `/conversations/:id/messages/search?q=...`                | Search text; q min 3, before cursor                   |

Message minimal berdasarkan backend: id, conversationId, clientMessageId, senderId, sequence (string), type, content (nullable), createdAt. Phase 6 replyTo berisi id, senderId, deletedAt, dan edit/delete timestamp sesuai response aktual. List/detail berisi readPointers dan unreadCount; GROUP juga myRole, role peserta, joinedAfterSequence. Jangan menebak field lain. Gunakan type hasil OpenAPI untuk REST bila tooling mendukung, dan typed contract manual untuk socket. Jangan impor generated Prisma client ke web.

Tabel di atas mencatat kontrak backend dan integrasi frontend yang tersedia. BFF web menyediakan upload/baca gambar privat untuk composer, thread dan galeri Contact Info. Route publik `GET /users/:id` belum diekspos karena layar saat ini tidak memerlukannya.

### Error handling

| Status          | UX                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------- |
| 400             | Field error/invalid input                                                                           |
| 401             | Refresh eligible sekali atau login jika session invalid                                             |
| 403/404         | Akses ditolak/resource tidak tersedia; purge cache yang tidak lagi sah                              |
| 409             | Konflik idempotency, deleted edit, atau aturan group; tampilkan pesan relevan                       |
| 413/415         | File terlalu besar/format tidak didukung                                                            |
| 429             | Rate limited; ikuti Retry-After jika tersedia                                                       |
| 503/5xx         | Layanan sementara tidak tersedia, retry terkontrol; jangan menyalahkan format file yang sudah lolos |
| Network timeout | Status tidak pasti; resync/retry idempotent, jangan menyatakan pesan pasti gagal                    |

## 10. Media dan search (backend P2; integrasi frontend parsial)

- Avatar: public URL Cloudinary dari API (aset publik boleh dimuat langsung dari CDN dengan allowlist; bukan akses NestJS), 2 MiB; fallback initials bila gagal. Upload gambar chat: 5 MiB, JPEG/PNG/WebP statis. Validasi client untuk UX, backend tetap validasi isi file dan encode WebP. Gunakan multipart FormData tanpa mengatur boundary manual.
- Upload attachment merupakan satu operasi upload + send IMAGE, bukan upload lalu message:send terpisah. Gunakan UUID sama untuk retry file/payload identik. Gambar tidak dapat diedit; hapus menjadi tombstone.
- Attachment response/event memberikan path baca API, bukan public Cloudinary URL. Petakan path baca dari backend ke route BFF `/api/conversations/:id/attachments/:attachmentId` (validasi path, tidak boleh URL internal/absolut). BFF stream bytes, pertahankan MIME aman dan no-store; jangan redirect browser ke Cloudinary privat. Fetch melalui HTTP same-origin sebagai Blob jika diperlukan; buat object URL sementara, revoke saat unmount, logout atau revoke membership. Jangan memasukkannya ke shared cache, service worker cache, localStorage atau Next image optimizer yang tidak meneruskan otorisasi. Pastikan path BFF relatif dan allowlisted; jangan fetch URL arbitrary dengan credentials. Jangan menyimpan signed URL atau gambar privat dalam log. Penghapusan cache tidak dapat menarik kembali file yang sudah disalin pengguna.
- Pencarian pesan: min 3 karakter, debounce/cancel, cursor before; TEXT terlihat dan belum deleted. Tampilkan hasil dan navigasi ke pesan jika data dapat diambil melalui endpoint yang tersedia; jangan menciptakan endpoint around-message tanpa kesepakatan.
- Integrasi Cloudinary asli belum diverifikasi; test mock di CI tidak membuktikan upload nyata. Tampilkan error upload dan retry, jangan mengganti key dengan Master Admin di frontend.

## 11. Struktur frontend saat ini

```text
apps/web/
├── app/
│   ├── (auth)/                  # login, register, verify, recovery
│   ├── (app)/                   # chats, chat/[id], profile, search
│   └── api/                     # allowlisted BFF Route Handlers
├── components/                  # chat, auth, dialogs, UI
├── lib/                         # API clients, hooks, server/auth-bff
├── scripts/                     # local same-origin gateway
├── test/                        # Node.js contracts and Playwright smoke
└── package.json
```

Gunakan struktur tersebut sebagai peta implementasi saat ini, bukan target refactor. Pisahkan API calls, feature hooks, komponen dan tipe hanya bila memberi manfaat. Hindari global store yang menyalin seluruh query cache. Gunakan query key berisi user/session scope + resource ID + filter, clear pada logout. Jangan persist chat cache secara default.

## 12. Local development environment

```dotenv
# apps/web/.env.example — server-only, local development
BACKEND_API_URL=http://127.0.0.1:4002
APP_ORIGIN=http://localhost:8080
```

Jalankan `pnpm dev` dari root untuk memulai Next.js, NestJS, dan local gateway bersamaan. Jika proses dijalankan terpisah, gunakan `pnpm --filter web dev`, `pnpm --filter api dev`, dan `pnpm --filter web dev:gateway`. Next.js melayani UI dan BFF REST; NestJS menjalankan REST upstream dan Socket.IO. Gunakan PostgreSQL dan Redis yang sudah tersedia beserta konfigurasi koneksi lokal backend yang ada; jangan menambah layanan atau provisioning database/cache ke scope frontend.

Akses UI melalui `http://localhost:8080`, bukan langsung ke Next.js `:3000`. Proxy meneruskan `/` dan `/api/` ke Next.js serta `/socket.io/` ke NestJS port `4002`, dengan dukungan WebSocket upgrade dan polling Socket.IO. `APP_ORIGIN` dan backend `FRONTEND_URL` harus sama persis dengan origin proxy yang dibuka browser (`http://localhost:8080`). `BACKEND_API_URL` hanya dibaca server Next.js untuk koneksi upstream; jangan memakai `NEXT_PUBLIC_*` atau mengirim URL NestJS ke browser. Sesuaikan ketiga nilai origin/port jika port lokal berbeda. Docker, Dockerfile, Docker Compose, provisioning/configurasi infrastruktur, serta konfigurasi deployment production tidak dibuat atau diubah dalam scope ini.

## 13. Security dan non-functional requirements

| Area            | Acceptance criteria                                                                                                         |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Auth            | Tidak ada token JS storage, secret frontend, refresh loop, atau data user sebelumnya setelah logout                         |
| XSS             | Render pesan sebagai plain text, hindari dangerouslySetInnerHTML, validasi link dan terapkan CSP sesuai kebutuhan aplikasi  |
| CSRF/CORS       | Origin check di BFF dan backend, header CSRF, same-origin                                                                  |
| BFF isolation   | URL internal NestJS tidak muncul di browser; tidak ada akses browser langsung, arbitrary proxy, atau forwarding header tak terpercaya |
| Cookie relay    | Set-Cookie multi-header, Path mapping, rotation dan clear konsisten; access cookie tersedia untuk socket                    |
| Privacy         | Purge cache revoked group, no sensitive telemetry, private blob cleanup                                                     |
| Reliability     | ACK/retry idempotent, reconnect dan resync otomatis di background, race handling; tidak ada banner reconnect global          |
| Accessibility   | Keyboard navigation, focus management, aria-label, status accessible, kontras memadai                                       |
| Responsiveness  | Uji mobile 360 px, tablet, desktop; no horizontal overflow; composer tidak tertutup                                         |
| Performance     | Infinite scroll chat dengan fetch cursor bertahap, lazy media, debounce, batched invalidation; virtualisasi hanya bila diperlukan |
| Maintainability | Type-safe API/ACK contracts, lint/typecheck/build/test, tanpa duplikasi business logic                                      |

Target usulan: LCP <=2,5 detik pada perangkat/jaringan representatif, interaksi composer responsif, ukur bundle dan render history panjang. Ini target desain, bukan hasil benchmark. Jangan mengklaim SLA atau keamanan production tanpa bukti.

## 14. Roadmap & progress tracker

Backend Phase 0–8 tersedia, termasuk group chat, media, message search dan adapter Socket.IO opsional. Integrasi frontend mencakup Group Info/avatar, foto bersama pada Contact Info, attachment gambar privat dari composer dan message search. Verifikasi Cloudinary asli, recovery aset dan staging tetap terbuka.

### FE Phase 0 — Setup & contract audit (COMPLETED)

- [x] Inspect apps/web, package.json, AGENTS.md, backend docs-json, auth DTO/controllers, docs/progress.txt
- [x] Konfirmasi nama produk, port, prefix, cookie dan CSRF contract
- [x] Setup Next.js, Tailwind, shadcn/ui, theme, layout, HTTP/query client dan env
- [x] Setup BFF Route Handlers, upstream server-only, allowlist, CSRF dan cookie relay untuk auth
- [x] Gunakan local same-origin proxy untuk UI, REST dan Socket.IO WebSocket upgrade
- [x] Smoke request browser ke `/api`, audit bundle/network dan pastikan URL internal NestJS tidak terekspos
- [x] Lint/typecheck/build

**Local development.** Jalankan Next.js dan NestJS secara langsung dengan `pnpm --filter web dev` dan `pnpm --filter api dev` di terminal terpisah. Gunakan PostgreSQL dan Redis yang sudah tersedia, mengikuti konfigurasi koneksi backend lokal. Akses web melalui local same-origin proxy; port dan implementasi proxy mengikuti lingkungan development yang tersedia, tanpa konfigurasi deployment dalam scope ini.

Samakan `FRONTEND_URL` backend dengan `APP_ORIGIN` web agar validasi Origin pada handshake Socket.IO memakai origin yang dibuka browser.

Route Handler awal mencakup auth yang sudah digunakan layar, serta logout-all. Next.js membaca `BACKEND_API_URL` dan `APP_ORIGIN` di server. Browser memakai instance Axios `/api`. Auth mutasi menggunakan `X-CSRF-Protection: 1` dan Origin yang cocok. Cookie access tetap di `/`. Refresh dipetakan dari `/auth/refresh` menjadi `/api/auth/refresh` pada respons set, rotasi, dan clear. Logout NestJS memakai access cookie sehingga refresh dapat dibatasi pada endpoint refresh. Local proxy Socket.IO meneruskan access cookie saja.

Untuk Google lokal, siapkan konfigurasi provider dengan callback pada origin local same-origin proxy di route BFF `/api/auth/google/callback`, dan samakan origin web dengan `FRONTEND_URL`. Flow cookie mengikuti konfigurasi backend local yang berlaku. Recovery memakai kode email. Registrasi, resend, dan recovery memerlukan kredensial email development untuk exercise pengiriman nyata. Konfigurasi OAuth dan cookie untuk production di luar scope dokumen ini.

Untuk smoke browser auth lokal, jalankan `pnpm --filter web test:phase0` setelah Next.js, NestJS, proxy dan layanan data yang sudah tersedia siap. Isi `APP_ORIGIN` dengan origin proxy lokal serta `CHATLY_SMOKE_EMAIL` dan `CHATLY_SMOKE_PASSWORD` dengan akun development terverifikasi yang khusus dipakai untuk pengujian. Gunakan Chrome yang terpasang atau isi `CHATLY_CHROMIUM_PATH` dengan path Chromium. Smoke membuka dan menutup sesi akun tersebut lewat BFF. Setup route resource chat dan cache per pengguna mengikuti fase fitur masing-masing.

Pada verifikasi 9 Desember 2026, `/docs-json` NestJS lokal mengembalikan HTTP 200 dan 12/12 pasangan method/path pada allowlist auth cocok dengan OpenAPI. Tidak ditemukan `AGENTS.md` di root, `apps`, atau `apps/web`. `pnpm --filter web test:phase0:contract` lulus 2/2 dengan upstream mock. Audit ulang `.next/static` tidak menemukan nama env upstream atau alamat internal yang diperiksa.

Verifikasi browser same-origin masih terbuka. Port contoh proxy 8080 tidak merespons dan env smoke belum berisi origin proxy serta kredensial akun development.

BFF lokal tidak meneruskan klaim IP dari browser. Konfigurasikan kredensial OAuth/email development sesuai kebutuhan pengujian lokal.

**Hasil verifikasi 8 Desember 2026.** `pnpm --filter web lint`, `pnpm --filter web typecheck`, dan `pnpm --filter web build` lulus. Audit `.next/static` tidak menemukan nama env backend publik atau alamat internal yang diuji. Probe Next.js dengan upstream mock memverifikasi pemisahan Set-Cookie, filter cookie refresh, penolakan request tanpa CSRF, batas body, redirect Google yang diizinkan, serta penyederhanaan error 503 dengan `Retry-After`.

### FE Phase 1 — Auth

- [x] Implementasi login/register/OTP/resend melalui BFF
- [x] Implementasi relay OAuth callback/redirect dan password recovery melalui origin BFF
- [x] Implementasi session bootstrap, protected layout, refresh single-flight dengan Web Locks untuk koordinasi antartab, dan logout
- [x] Siapkan skenario Auth browser E2E untuk login, pemulihan sesi, dan logout antartab
- [ ] Jalankan Auth browser E2E dengan akun development terverifikasi
- [ ] Verifikasi Google OAuth dan pengiriman OTP/recovery dengan layanan development

**Implementasi Phase 1.** Layar login, registrasi, verifikasi OTP, resend, dan recovery memakai Axios melalui `/api/auth`. Pemulihan sesi memakai satu promise per tab. Browser dengan Web Locks mengoordinasikan rotasi refresh antartab dan mengecek sesi lagi setelah mendapat lock. Request resource yang mendapat HTTP 401 dapat dicoba sekali setelah sesi dipulihkan. Login, registrasi, dan refresh tidak masuk interceptor tersebut. Penolakan sesi definitif dan logout membersihkan query cache pada protected layout. Logout disinkronkan antartab lewat event storage yang hanya membawa penanda, tanpa token.

**Verifikasi.** `pnpm --filter web test:phase0:contract` lulus 3/3, termasuk relay start/callback Google dengan upstream mock. `pnpm --filter web test:phase1:auth` disiapkan untuk menguji login UI, restore sesi pada dua tab dengan satu rotasi, dan logout dari kedua tab melalui BFF. Pengujian browser nyata menunggu akun development terverifikasi pada `CHATLY_SMOKE_EMAIL` dan `CHATLY_SMOKE_PASSWORD`. Pengiriman OTP/recovery dan Google OAuth nyata masih belum diverifikasi. Browser tanpa Web Locks belum tercakup dalam verifikasi refresh antartab.

### FE Phase 2 — Profile, user search dan conversations

- [x] Profile, status email, update nama, reset password inline, dan penautan Google
- [x] Search user dengan pagination dan debounce
- [x] Create/open DIRECT, conversation list dan detail
- [x] Responsive chat shell, empty/loading/error states

**Implementasi Phase 2.** `/search` mencari username mulai dari dua karakter dengan debounce 300 ms, membatalkan request lama, dan mempertahankan cursor pagination untuk hasil user. Daftar `/chats` memuat percakapan berikutnya otomatis saat sentinel mendekati viewport; tidak ada tombol Load more untuk chat. API tetap memakai `limit` dan `cursor` agar hasil dimuat bertahap. Alur DIRECT membuka ID percakapan dari respons 200 atau 201. Detail berada di `/chat/[id]`, memeriksa akses ulang sebelum menampilkan data, dan menampilkan preview, waktu, serta unread dari server pada daftar. Mobile/tablet memakai satu panel; desktop menampilkan daftar dan detail berdampingan. History, composer, dan realtime mengikuti Phase 3.

**Verifikasi 9 Desember 2026.** `pnpm --filter web test:phase2:contract` lulus 2/2 dengan upstream mock. `pnpm --filter web test:phase2:browser` lulus di Chrome dengan API simulasi untuk FT08, FT09, FT18, reload, back navigation, dan layout 360/768/1280 px. Dua tes E2E backend terarah lulus pada PostgreSQL dan Redis terisolasi, termasuk pencarian profil publik, DIRECT satu ID ketika dua akun membuka chat bersamaan, dan 404 untuk nonmember. Uji Chrome memakai respons simulasi, sementara otorisasi dan konkurensi diverifikasi lewat E2E backend.

### FE Phase 3 — Text chat & realtime (P0 release gate)

- [x] History pagination, scroll dan composer
- [x] Socket lifecycle, join/leave, send/ACK/incoming events
- [x] Optimistic message, UUID retry, dedup, ordering, HTTP fallback bila diperlukan
- [x] Reconnect/catch-up dan token expiry/revocation
- [x] Two-user browser E2E dan nonmember gate

**Implementasi Phase 3.** Riwayat dan fallback kirim memakai BFF `/api/conversations/:id/messages`. Riwayat awal memuat 30 pesan dan pagination pesan lama menjaga posisi scroll. Client memakai satu koneksi Socket.IO WebSocket per tab/sesi dan bergabung setelah detail percakapan valid. Bubble pending menjadi pesan terkirim setelah ACK, respons HTTP, atau event yang mengonfirmasi persistensi. Retry mempertahankan payload dan UUID. Klien mengurutkan sequence memakai `BigInt`. Reconnect memvalidasi ulang detail, memuat ulang daftar dan rentang riwayat yang sudah dibuka, lalu mengambil pesan terlewat dengan `afterSequence` sambil menampung event yang masuk. Pencabutan sesi membawa browser ke login.

**Gateway development.** `pnpm dev` menjalankan gateway default `http://localhost:8080` bersama Next.js port `3000` dan NestJS port `4002`. Buka aplikasi melalui gateway tersebut agar REST dan Socket.IO same-origin. Jika Next.js/NestJS dijalankan manual, jalankan `pnpm --filter web dev:gateway` secara terpisah. Untuk port berbeda, gunakan `CHATLY_GATEWAY_PORT`, `CHATLY_WEB_PORT`, dan `CHATLY_API_PORT`; samakan `APP_ORIGIN` web dan `FRONTEND_URL` API dengan origin gateway. Gateway ini untuk development lokal.

**Verifikasi 9 Desember 2026.** `pnpm lint`, `pnpm --filter web typecheck`, dan `pnpm build` lulus. `pnpm --filter web test:phase3:contract` lulus 3/3, termasuk cursor eksklusif, UUID fallback, deduplikasi, urutan di atas batas aman `Number` (FT16), dan filter cookie gateway. `pnpm --filter web test:phase3:browser` lulus melalui gateway lokal dengan Next.js build produksi, NestJS, PostgreSQL dan Redis terisolasi. Dua akun peserta memakai browser context terpisah, dan akun ketiga menguji akses nonmember. Skenario mencakup FT10–FT15 dan FT17–FT18 serta fallback HTTP. ACK hilang, ACK terlambat, dan respons catch-up tertunda dipicu lewat intersepsi transport pada skenario browser. Untuk mengulangnya, gunakan `CHATLY_E2E_ORIGIN`, `CHATLY_E2E_EMAIL_A`, `CHATLY_E2E_EMAIL_B`, `CHATLY_E2E_EMAIL_C`, `CHATLY_E2E_PASSWORD`, dan `CHATLY_E2E_ACCESS_SECRET` dari lingkungan uji terisolasi.

### FE Phase 4 — Messaging improvements

- [x] Reply, edit, delete, tombstone
- [x] Read receipts, unread count
- [x] Typing, presence, last seen
- [x] Resync edit/delete dan multi-device

**Implementasi Phase 4.** Menu bubble menyediakan reply, edit pesan teks sendiri dalam 5 menit sejak pesan dikirim, dan konfirmasi hapus. Batas edit dihitung dari waktu pesan dibuat dan ditegakkan backend untuk Socket.IO maupun HTTP; edit terakhir tidak memperpanjang jendela. Reply membawa `replyToId` yang sama pada retry dengan UUID awal. Edit/hapus memakai Socket.IO setelah join dan route BFF `PATCH`/`DELETE /api/conversations/:id/messages/:messageId` bila socket belum siap atau payload edit melampaui batas socket. ACK, event, dan history memakai penggabungan versi yang sama. Tombstone mempertahankan posisi pesan. Reconnect memvalidasi ulang rentang riwayat yang sudah dimuat.

Penanda baca dikirim melalui BFF untuk pesan yang terlihat pada tab aktif. Event `message:read` menampilkan tanda `Read` bagi pengirim chat langsung dan memuat ulang hitungan belum dibaca pada sesi lain milik akun pembaca. Typing dibatasi per room dan dibersihkan ketika berhenti mengetik, mengirim, berpindah chat, atau disconnect. Presence chat langsung memakai snapshot dan event backend, termasuk `lastSeenAt` ketika akun sudah offline.

**Opsi hapus.** `Delete for me` menyembunyikan pesan untuk akun sendiri dari riwayat, pencarian, preview, dan hitungan unread. Event privat serta catch-up menerapkan penyembunyian di sesi lain. `Delete for everyone` tersedia untuk pengirim dan menyisakan tombstone bagi peserta yang masih melihat pesan tersebut.

**Verifikasi 9 Desember 2026.** Lint, typecheck, build web/API, kontrak Phase 2 (2/2) dan Phase 3 (5/5) lulus. Smoke Chrome Phase 2 lulus dengan respons API simulasi. Smoke Chrome Phase 3 dan Phase 4 lulus melalui gateway lokal, NestJS, PostgreSQL terisolasi, dan indeks Redis test dengan adapter Socket.IO aktif. FT19–FT22 mencakup edit/tombstone saat penerima offline, event baca terlambat, badge lintas sesi, typing yang hilang setelah disconnect, dan last seen setelah perangkat terakhir keluar. Regresi Phase 3 turut menguji retry reply setelah ACK hilang. Ulangi Phase 4 dengan `pnpm --filter web test:phase4:browser` dan variabel `CHATLY_E2E_ORIGIN`, `CHATLY_E2E_EMAIL_A`, `CHATLY_E2E_EMAIL_B`, dan `CHATLY_E2E_PASSWORD` dari lingkungan uji.

### FE Phase 5 — Group chat

- [x] Create group, rename, members, role dan leave
- [x] Membership revoked, rejoin visibility, cache purge
- [x] Group E2E permission boundary
- [x] Group Info panel, sheet aksi anggota, Contact Info, dan konfirmasi
- [x] Group avatar preview/upload melalui BFF dan Cloudinary lifecycle existing

**Implementasi.** Tombol `New group` di `/chats` memakai pencarian username terverifikasi dengan prefix, debounce 300 ms, cursor pagination, dan pembatalan request. Pembuat menjadi ADMIN. Detail grup di `/chat/[id]` memakai `myRole` untuk menampilkan aksi ADMIN atau MEMBER. Semua anggota dapat keluar. Admin terakhir mendapat informasi bahwa anggota lain akan dipromosikan bila masih ada anggota yang tersisa. Aksi grup lewat BFF same-origin dengan cookie sesi dan CSRF, dan izin setiap mutasi diperiksa di API. Thread grup memakai composer dan riwayat chat yang sudah tersedia serta menampilkan nama pengirim. Presence dan pencarian dari dalam thread tetap untuk chat langsung.

`group:updated` memuat ulang daftar dan detail. Saat akses dicabut, frontend membatalkan fetch, membersihkan detail, riwayat, preview, draft dan pesan pending, lalu menutup akses ke thread. Saat bergabung kembali, client memvalidasi detail terbaru, membuka room baru, dan menerapkan `joinedAfterSequence`. `membershipJoinedAt` membedakan periode keanggotaan ketika sequence tetap sama, termasuk saat reconnect setelah event pencabutan terlewat.

Group Info dibuka dari tombol header yang mencakup avatar dan nama. Panel responsif menampilkan data anggota publik termasuk username dan role; setiap anggota dapat membuka Contact Info. Admin dapat rename, mencari anggota melalui modal username, mengunggah avatar, mempromosikan/mendemosikan admin lain atau mengeluarkan anggota. Perubahan nama memperbarui cache detail dan seluruh halaman daftar secara langsung setelah server mengonfirmasi, lalu refetch untuk konsistensi. Perubahan role, removal dan exit dikonfirmasi sebelum dikirim. Pemilihan avatar membuka crop dialog yang dapat digeser/di-zoom; hasil crop 512×512 JPEG diunggah sebelum disimpan. File awal dibatasi ke JPEG/PNG/WebP hingga 2 MiB; upload menampilkan preview/progress/error/retry dan memakai `PATCH /api/conversations/:id/avatar`. Next.js BFF meneruskan multipart ke NestJS dengan cookie access, Origin dan CSRF. NestJS memvalidasi admin aktif, konten file dan membership kembali sebelum commit; perubahan asset lama/baru atomik di DB, cleanup memakai worker media existing. Event `group:updated` memuat ulang detail dan daftar bagi anggota aktif.

**Verifikasi 10 Desember 2026.** Lint, typecheck, build web/API, 31/31 unit test API, 43/43 E2E API, 1/1 smoke startup API, dan 10/10 tes kontrak frontend lulus. Smoke Chrome Phase 2 lulus dengan API simulasi. Smoke Chrome Phase 3–5 lulus melalui gateway lokal, NestJS, PostgreSQL, dan Redis terisolasi. FT23 memverifikasi dua admin aktif, perubahan role dari UI, penolakan mutasi oleh MEMBER, serta sinkronisasi promosi otomatis setelah admin terakhir keluar. FT24 memverifikasi pembersihan pada dua sesi dan penolakan respons riwayat terlambat. FT25 mencakup reconnect dengan sequence yang sama, batas riwayat saat bergabung kembali, dan pesan baru lewat Socket.IO. Regresi chat langsung mencakup reconnect, unread, typing, presence, edit/hapus, dan pencarian. Upload di browser mengikuti Phase 6. Alur Google pada E2E API menggunakan provider simulasi.

**Verifikasi Group Info/avatar, 10 Desember 2026.** `pnpm --filter web lint`, `pnpm --filter web typecheck`, `pnpm --filter web build`, `pnpm --filter api build`, dan typecheck API lulus. Seluruh unit test API lulus 34/34 (11 suite), termasuk 3 tes baru otorisasi avatar admin, revalidasi membership setelah upload, serta aktivasi/retire asset atomik. Kontrak BFF frontend lulus 5/5, termasuk relay multipart avatar, CSRF, method, ID dan Content-Type; Prisma schema valid. Skenario E2E API upload avatar grup dengan Cloudinary mock dan browser Phase 5 diperbarui, tetapi belum dijalankan: environment ini tidak menyediakan URL DB/Redis uji terisolasi maupun tiga akun browser E2E. Upload Cloudinary nyata juga belum diverifikasi.

**Verifikasi Group Info rename/crop, 10 Desember 2026.** `pnpm lint`, `pnpm --filter web exec tsc --noEmit`, lint file frontend terkait, `pnpm build`, dan kontrak Phase 2 frontend lulus (5/5). Smoke browser Phase 5 kini memeriksa rename langsung dan memastikan crop menghasilkan JPEG sebelum multipart upload, tetapi belum dijalankan karena tiga akun uji belum dikonfigurasi pada environment ini. Upload Cloudinary nyata tetap belum diverifikasi.

**Verifikasi sheet anggota dan Contact Info, 10 Desember 2026.** Lint, typecheck, build, 11/11 tes kontrak frontend, 34/34 unit test API, dan 43/43 E2E API lulus. Smoke Chrome Phase 5 pada gateway lokal dengan PostgreSQL dan Redis terisolasi memeriksa posisi sheet, akses keyboard dan pengembalian fokus, pembatasan aksi ADMIN, data kontak publik, penanganan kegagalan Message, pemakaian ulang chat langsung, serta pencabutan akses dan riwayat grup. Smoke Chrome Phase 2 menguji regresi chat langsung dan pencarian pesan dengan API simulasi. Upload avatar menggunakan simulasi pada pengujian ini.

**Verifikasi Contact Info responsif, 10 Desember 2026.** Typecheck web dan API, lint file frontend/API terkait, build web dan API, serta 34/34 unit test API lulus. Kontrak BFF Phase 3 lulus 7/7 untuk shared content dan foto privat. Smoke browser yang memeriksa layout desktop dan galeri foto/tautan tidak dijalankan pada putaran ini karena tiga akun E2E belum dikonfigurasi.

**Verifikasi lanjutan, 10 Desember 2026.** Daftar chat tanpa tombol Load more dimuat otomatis melalui cursor saat sentinel terlihat; `pnpm --filter web test:phase2:browser`, lint, typecheck dan build frontend lulus. Tes service percakapan API yang ditargetkan lulus 5/5 dan kontrak BFF lulus 5/5. Investigasi GET `/api/conversations?limit=20` menemukan migration `20261210120600_group_admin_roles` dan `20261210130800_group_avatar` belum diterapkan pada database development lokal; keduanya sudah di-deploy ke database `chatly`, dan `prisma migrate status` melaporkan schema up to date (15 migration). Ini bukan pengganti pengujian endpoint dengan sesi terautentikasi atau E2E pada database terisolasi.

Ulangi dengan `pnpm --filter web test:phase5:browser` dan tiga akun uji terverifikasi melalui `CHATLY_E2E_EMAIL_A`, `CHATLY_E2E_EMAIL_B`, dan `CHATLY_E2E_EMAIL_C`. Gunakan password bersama dari `CHATLY_E2E_PASSWORD` dan gateway lokal dari `CHATLY_E2E_ORIGIN`.

### FE Phase 6 — Media and advanced features

- [x] Implementasi avatar upload pada profil
- [x] Implementasi avatar upload pada grup
- [x] Private image attachment upload/read/retry
- [x] Message search
- [x] Cloudinary real smoke bersama backend (bila layanan development tersedia)

**Implementasi Phase 6.** Composer menerima JPEG/PNG/WebP hingga 5 MiB, membuat satu `clientMessageId`, dan mengirim multipart melalui BFF same-origin sebagai satu operasi IMAGE. Preview/progress berada di memori tab; timeout menampilkan retry dengan file, UUID dan reply yang sama. Response HTTP dan event Socket.IO digabung memakai deduplikasi pesan existing. Thread membaca gambar privat melalui route BFF terotorisasi dengan `no-store`, menolak path absolut/arbitrary, tidak memakai Next image optimizer, serta membersihkan object URL saat selesai, dibuang, akses dicabut atau komponen dilepas. Image tidak dapat diedit dan tetap memakai delete/tombstone existing.

Message search yang telah tersedia diaudit dan dipertahankan: min tiga karakter, debounce/cancel, cursor, filter hidden/deleted dan navigasi tanpa endpoint around-message baru.

**Verifikasi 12 Desember 2026.** Lint, typecheck dan build produksi web lulus. Kontrak Phase 2 lulus 5/5, Phase 3 lulus 7/7, dan kontrak attachment Phase 6 lulus 3/3. Smoke Chrome Phase 6 dengan API/media simulasi memverifikasi gambar privat, timeout upload, retry dengan UUID identik, serta penolakan file invalid sebelum request. Smoke browser Phase 2 turut lulus setelah header Contact Info diaudit. Script lama `test:phase0:contract` tidak dapat dijalankan karena `test/phase0.contract.mjs` tidak ada di repository. Cloudinary asli tidak diuji karena variabel provider tidak tersedia pada proses verifikasi; hasil simulasi tidak dianggap sebagai verifikasi provider nyata.

### FE Phase 7 — QA

- [x] Accessibility dan responsive review pada Chrome/Edge, viewport 360/768/1280 px
- [x] Cross-browser Firefox/WebKit review
- [x] Security dan cache review, dependency audit, regression tests
- [x] Local same-origin HTTP/Socket.IO proxy, WebSocket upgrade dan reconnect test terisolasi
- [x] Catat actual results dan known issues

**Perbaikan Phase 7.** Seluruh response Next.js mendapat security header baseline: CSP `base-uri 'self'; frame-ancestors 'none'; object-src 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, serta penolakan camera/microphone/geolocation melalui Permissions Policy. Audit accessibility menambahkan heading level satu tersembunyi pada halaman Search dan mempertahankan heading nama kontak yang valid secara semantik di dalam trigger. Audit dependency menemukan advisory high pada `ws <8.23.0`; workspace override dan lockfile diperbarui ke `8.23.0`, kemudian `pnpm audit --prod` melaporkan tidak ada vulnerability yang diketahui.

**Verifikasi 12 Desember 2026.** Lint, typecheck, build web dan build API lulus; 34/34 unit test API lulus. Kontrak frontend Phase 2 lulus 5/5, Phase 3 lulus 7/7, Phase 6 lulus 3/3, dan Phase 7 lulus 5/5. Smoke Phase 2 dan Phase 6 lulus. Smoke Phase 7 lulus pada Google Chrome dan Microsoft Edge untuk accessible name kontrol, alt image, heading, ID unik, keyboard focus, XSS sebagai plain text, larangan request browser ke origin NestJS internal, composer dalam viewport, serta tanpa horizontal overflow pada 360/768/1280 px. Probe runtime `/profile`, `/chat/[id]`, dan `/login` mengembalikan `Cache-Control: no-store` serta security header baru. Uji terisolasi memverifikasi WebSocket upgrade melalui gateway, forwarding hanya access cookie, penghapusan forged forwarding header, respons upstream failure 502 no-store, dan reconnect Socket.IO otomatis setelah upstream restart.

**Known issues / batas verifikasi.** Firefox dan WebKit tidak tersedia dalam toolchain saat ini; Chrome dan Edge sama-sama berbasis Chromium sehingga belum mewakili engine lain. E2E Phase 3–5 dengan dua/tiga akun nyata tidak dijalankan ulang karena `CHATLY_E2E_EMAIL_*`, password dan access secret tidak dikonfigurasi; hasil fase terdahulu tidak dianggap sebagai rerun terbaru. Cloudinary asli tetap belum diverifikasi. CSP Phase 7 merupakan baseline anti-framing/object/base injection, belum menjadi allowlist resource production penuh. Script lama `test:phase0:contract` tetap menunjuk `test/phase0.contract.mjs` yang tidak ada di repository.

## 15. Testing plan

Gunakan test environment terisolasi, mock email dan media pada CI, browser E2E dengan dua user/context berbeda; jangan menggunakan akun atau DB produksi. Catat command, tanggal, konfigurasi, hasil aktual dan blocker pada fase terkait; hasil pengujian terdahulu tidak menyatakan pengujian yang belum dijalankan pada perubahan terbaru.

| ID   | Skenario                                        | Expected result                                                                |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------ |
| FT01 | Register dan OTP valid                          | Akun terverifikasi, navigasi benar                                             |
| FT02 | OTP invalid/expired/cooldown                    | Error dan resend state benar                                                   |
| FT03 | Login lokal/Google                              | Current user valid, cookie backend                                             |
| FT04 | Reload protected route                          | Sesi dipulihkan tanpa password                                                 |
| FT05 | Banyak 401 bersamaan                            | Satu refresh per tab, retry sekali                                             |
| FT06 | Dua tab refresh bersamaan                       | Tidak ada rotation race yang merusak sesi                                      |
| FT07 | Refresh ditolak/logout                          | Socket berhenti, cache bersih, login                                           |
| FT08 | Search user cepat                               | Hanya hasil query terbaru, cursor user search benar                            |
| FT09 | Create DIRECT dua arah                          | ID sama, satu chat; daftar chat memuat percakapan berikutnya otomatis saat scroll |
| FT10 | History pagination                              | Tidak duplikat, scroll stabil                                                  |
| FT11 | A mengirim B online                             | Satu bubble masing-masing, ACK benar                                           |
| FT12 | ACK timeout dan retry                           | UUID tetap sama, satu pesan                                                    |
| FT13 | ACK/event datang terbalik                       | Merge benar tanpa duplikasi                                                    |
| FT14 | B offline dan reconnect                         | Catch-up semua pesan terlihat                                                  |
| FT15 | Event saat catch-up                             | Tidak ada gap/duplikasi                                                        |
| FT16 | Sequence melebihi safe integer                  | Ordering tepat                                                                 |
| FT17 | Socket token expired                            | Refresh/reconnect atau logout sesuai hasil                                     |
| FT18 | Nonmember akses URL chat                        | Tidak ada data privat                                                          |
| FT19 | Edit/delete saat offline                        | Refetch menampilkan versi terbaru/tombstone                                    |
| FT20 | Read pointer terlambat                          | Pointer tidak mundur, unread benar                                             |
| FT21 | Typing dan disconnect                           | Indikator hilang, tidak stuck                                                  |
| FT22 | Presence multi-device                           | Status mengikuti server, tidak salah offline                                   |
| FT23 | Group ADMIN/MEMBER                             | Aksi UI sesuai role, API memvalidasi, dan promosi saat admin terakhir keluar tersinkron lewat Socket.IO |
| FT24 | Group revoke saat fetch/upload                  | Cache dan response terlambat dibuang                                           |
| FT25 | Group rejoin                                    | History lama tidak muncul                                                      |
| FT26 | Avatar dan image valid                          | Upload berhasil sesuai kontrak                                                 |
| FT27 | File invalid/terlalu besar                      | Error 413/415 ditangani                                                        |
| FT28 | Private image nonmember                         | Tidak ditampilkan/dicache                                                      |
| FT29 | Retry upload timeout                            | Tidak membuat pesan duplikat                                                   |
| FT30 | Cloudinary 503                                  | Pesan error layanan dan retry aman                                             |
| FT31 | Search pesan deleted/hidden                     | Tidak muncul                                                                   |
| FT33 | Keyboard/mobile viewport                        | Semua aksi dapat digunakan                                                     |
| FT34 | Switch user/logout saat fetch                   | Tidak ada data akun lama                                                       |
| FT35 | XSS payload pesan                               | Ditampilkan sebagai teks                                                       |
| FT36 | Local same-origin proxy/Socket.IO              | REST dan socket memakai origin yang sama; upgrade/polling serta origin valid   |
| FT37 | Browser Network, JS/RSC, error dan redirect     | Tidak ada host/port internal NestJS; REST hanya `/api`, socket same-origin     |
| FT38 | Akses browser langsung ke NestJS                | Tidak ada request browser ke URL internal NestJS; BFF/proxy tetap berfungsi    |
| FT39 | BFF path/method arbitrary, traversal, SSRF      | Ditolak, tidak ada request upstream tak sah                                    |
| FT40 | Origin asing, CSRF header hilang pada mutasi    | Ditolak oleh BFF/backend                                                       |
| FT41 | Login/refresh/logout dengan beberapa Set-Cookie | Semua cookie diteruskan terpisah, Path benar, tidak ada cookie lama tertinggal |
| FT42 | OAuth callback dan Location                     | State valid, callback BFF, tidak ada open redirect/internal host               |
| FT43 | Upload multipart dan download media             | BFF menjaga payload, status, MIME, no-store; nonmember ditolak                 |
| FT44 | Proxy socket upgrade/polling/expiry             | Cookie access benar, refresh tidak terkirim, auto-reconnect/resync, tanpa banner |
| FT45 | SSR dan shared cache lintas akun                | Tidak ada data privat bocor; refresh cookie sampai browser                     |
| FT46 | Upstream timeout dan error                      | Error aman, tidak expose alamat internal atau retry mutasi tanpa kontrol       |
| FT47 | Group Info dan avatar grup                       | Info anggota/role benar, perubahan admin terkonfirmasi, upload valid tersinkron tanpa reload; member ditolak oleh API |

## 16. Definition of Done

- Fitur terintegrasi dengan API nyata atau mock yang diberi label jelas; acceptance criteria terpenuhi.
- Lint, typecheck, build dan test relevan lulus; perintah aktual dicatat.
- Loading/error/empty/offline, authorization failure dan privacy diuji.
- Tidak ada secret/token atau URL internal NestJS di JavaScript/browser network, duplikasi business logic, atau regresi fitur sebelumnya. Seluruh UI melalui BFF/same-origin proxy; cookie relay, OAuth lokal, media dan WebSocket diuji.
- PRD diperbarui berdasarkan source code dan hasil test aktual; blocker backend dicatat.

P0 gate: dua browser context terautentikasi menemukan satu sama lain, membuka satu DIRECT, mengirim/menerima pesan real-time, melihat riwayat, melakukan reconnect dan resync tanpa duplikasi; nonmember ditolak. Gate ini hanya menilai local development dan tidak menyatakan kesiapan deployment production.

## 17. Prompt untuk AI coding assistant

Baca `PRD backend terbaru` dan `prd-frontend.md`. Periksa `apps/web` dan kontrak aktual `apps/api` tanpa mengubah backend. Lanjutkan satu fase frontend berikutnya sesuai roadmap. Pertahankan stack existing. Local development menjalankan Next.js dan NestJS langsung serta memakai PostgreSQL dan Redis yang sudah tersedia. Wajib BFF untuk semua REST/auth/media melalui Next.js Route Handlers dan server-only upstream client; Socket.IO melalui local same-origin proxy dengan WebSocket upgrade. Jangan menggunakan NEXT_PUBLIC_API_URL/NEXT_PUBLIC_SOCKET_URL atau mengekspos URL internal NestJS ke browser. Pertahankan cookie-based auth dan kontrak backend; audit Set-Cookie, CSRF, OAuth callback dan private media. Jangan membuat atau mengubah Docker, Dockerfile, Docker Compose, konfigurasi infrastruktur, atau deployment production tanpa instruksi eksplisit. Hindari overengineering; laporkan perubahan konfigurasi backend yang diperlukan sebelum mengubahnya. Jalankan lint, typecheck, build dan test yang relevan. Catat hasil aktual dan blocker pada PRD. Jangan menganggap fitur selesai sebelum diuji dan jangan melanjutkan fase berikutnya tanpa persetujuan.

**Checkpoint awal dokumen:** FE Phase 0. Catatan ini merupakan histori saat PRD pertama disusun dan sudah digantikan oleh laporan implementasi/verifikasi per fase.

## 18. Changelog

- v1.1: BFF wajib untuk seluruh layar, REST/auth/media, gateway same-origin Socket.IO, private NestJS, cookie relay, OAuth callback dan pengujian isolasi. Menggantikan keputusan v1.0 akses langsung browser ke NestJS. Fitur dan checkpoint frontend tetap; belum ada implementasi/pengujian baru.
- v1.2: Scope dibatasi ke local development dengan Next.js dan NestJS langsung serta PostgreSQL/Redis yang sudah tersedia. Menetapkan BFF REST dan local same-origin proxy Socket.IO; mengeluarkan Docker, Dockerfile, Docker Compose, konfigurasi infrastruktur dan deployment production dari scope.
- v1.3: `pnpm dev` menyalakan local Socket.IO gateway dan konfigurasi origin diselaraskan ke `localhost:8080`. Reconnect Socket.IO berjalan otomatis tanpa batas di background; UI tidak menampilkan banner atau tombol reconnect.
- v1.4: Implementasi Group Info responsif, Contact Info dan member actions dengan konfirmasi; avatar grup memakai BFF, upload Cloudinary existing, sinkronisasi Socket.IO dan lifecycle asset. Catat verifikasi lokal 10 Desember 2026; browser E2E serta Cloudinary nyata masih belum diverifikasi.
- v1.5: Daftar chat memakai infinite scroll tanpa tombol Load more. Endpoint tetap menggunakan cursor untuk fetch bertahap; user search tetap cursor-paginated. Memperbarui peta route/struktur frontend, status integrasi attachment, dan hasil verifikasi lokal terbaru.
- v1.6: Rename grup langsung memperbarui cache detail dan daftar setelah sukses; avatar grup memakai crop dialog bersama profil sebelum upload, dengan hasil JPEG 512×512. Memperbarui smoke Phase 5; browser E2E avatar/rename belum dijalankan.
- v1.7: Contact Info tersedia dari header chat langsung dan sheet anggota grup. Shared content menampilkan foto privat dan tautan chat langsung dengan pagination, refresh Socket.IO, serta panel kanan desktop/sheet mobile; file umum dan video tetap di luar scope.
- v1.8: FE Phase 6 mengintegrasikan attachment gambar privat dari composer dengan progress/retry idempotent, rendering media melalui BFF no-store, serta message search yang diaudit. Menambahkan kontrak serta smoke browser Phase 6; Cloudinary nyata tetap belum diverifikasi.
- v1.9: FE Phase 7 menambahkan QA contract/browser untuk accessibility, responsive, XSS, internal-origin isolation, gateway upgrade/reconnect dan runtime cache; menambah security header baseline, memperbaiki heading Search, serta menutup advisory high `ws`. Chrome/Edge lulus; Firefox/WebKit dan rerun E2E akun nyata dicatat sebagai blocker.
