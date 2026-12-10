# Product Requirements Document (PRD)

## Connectly — Backend & Real-Time Chat

| Informasi           | Detail                                            |
| ------------------- | ------------------------------------------------- |
| Versi dokumen       | 2.2 — Status implementasi terkini                 |
| Terakhir diperbarui | 10 Desember 2026                                  |
| Scope               | Backend saja (`apps/api`)                         |
| Arsitektur          | Modular monolith dalam monorepo                   |
| Checkpoint          | Phase 8 — Group Info, media, search dan notifikasi |
| Tahap berjalan      | Build/unit dan migration lokal terverifikasi; E2E Group Info/Cloudinary/staging terbuka |
| Target MVP          | Private chat teks 1-to-1, persisten dan real-time |
| Status pengujian    | 34/34 unit test terakhir lulus; E2E Group Info terbaru belum dijalankan |

> Dokumen ini meneruskan PRD Authentication tanggal 4 Desember 2026 (`prd.md`). Status implementasi dan hasil verifikasi dicatat pada roadmap per fase. Checklist `[x]` menandai checkpoint, sedangkan hasil pengujian dicatat secara eksplisit.

## 1. Ringkasan produk

Connectly adalah aplikasi komunikasi real-time yang memungkinkan pengguna terautentikasi menemukan pengguna lain, memulai percakapan, bertukar pesan, melihat riwayat percakapan, dan mengetahui status pesan. Backend menyediakan REST API untuk operasi data dan Socket.IO untuk komunikasi real-time. PostgreSQL merupakan sumber kebenaran data permanen, Redis menangani state sementara dan koordinasi real-time, sedangkan BullMQ menangani pekerjaan asynchronous yang tidak harus memblokir request utama.

### 1.1 Tujuan

- Menyediakan API autentikasi dan manajemen pengguna yang konsisten.
- Mendukung private chat yang aman, persisten, dan real-time.
- Mencegah percakapan dan pesan duplikat pada retry maupun request bersamaan.
- Memastikan hanya anggota percakapan yang dapat mengakses pesan.
- Menyediakan mekanisme sinkronisasi setelah koneksi terputus.
- Menjaga kode modular, type-safe, mudah diuji, dan dapat dikembangkan menjadi group chat tanpa membuat ulang seluruh model data.

### 1.2 Scope dan prioritas

| Prioritas     | Ruang lingkup                                                                                                                                                  |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing      | Authentication, OTP, session, Google OAuth, password recovery, infrastruktur backend                                                                           |
| P0 — MVP      | Profile, user search, DIRECT, text messages, cursor API, WebSocket auth, real-time delivery, reconnect/resync — implemented |
| P1            | Edit/delete/reply, read receipts, unread count, typing, presence, dan group chat — implemented |
| P2            | Image attachments, avatar upload, message search, notification inbox, Redis Socket.IO adapter — implemented; operational/staging verification remains |
| Di luar scope | Implementasi UI Next.js/React Native, desain UI/UX, voice/video call, E2EE, payment, microservices terpisah                                                    |

Backend menjadi upstream BFF web dan menyediakan kontrak REST/Socket.IO yang diimplementasikan di repository. TLS melindungi transport; aplikasi tidak mengklaim end-to-end encryption. P0/P1/P2 mengelompokkan fase produk; status implementasi aktual dicatat pada tabel dan fase di bawah.

## 2. Technology stack

| Teknologi                                                 | Tanggung jawab                                                                        | Status                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------- |
| NestJS, TypeScript                                        | REST API, modular architecture, gateway, business logic                               | Existing                        |
| PostgreSQL, Prisma ORM                                    | Data users, sessions, OAuth, conversations, messages, media, notifications            | Implemented                     |
| Redis                                                     | OTP, registration, rate limit, presence/typing, optional Socket.IO adapter            | Implemented                     |
| BullMQ, @nestjs/bullmq                                    | Email queue dan background jobs                                                       | Existing                        |
| Resend                                                    | Transactional email                                                                   | Existing                        |
| Argon2id, Node.js Crypto                                  | Password hashing, OTP HMAC, token hashing                                             | Existing design                 |
| JWT, Passport.js, Google OAuth/OIDC                       | Authentication                                                                        | Implemented                     |
| Pino / nestjs-pino                                        | Structured logging                                                                    | Existing                        |
| class-validator, class-transformer                        | DTO validation                                                                        | Existing                        |
| Swagger / OpenAPI                                         | REST documentation                                                                    | Existing                        |
| Socket.IO, @nestjs/websockets, @nestjs/platform-socket.io | Real-time chat                                                                        | Implemented                     |
| @socket.io/redis-adapter                                  | Broadcast lintas instance; opt-in melalui konfigurasi                                | Implemented; staging operational check pending |
| Cloudinary                                                | Avatar publik dan attachment gambar privat                                            | Server integration implemented; real service smoke pending |
| Jest, Supertest, socket.io-client                         | Unit, integration, HTTP dan WebSocket E2E testing                                     | Existing test tooling           |
| pnpm                                                      | Package manager                                                                       | Existing                        |

Gunakan Redis client yang sudah ada di repository (ioredis atau node-redis). Jangan menambah client baru untuk operasi aplikasi tanpa alasan; koneksi BullMQ dan socket adapter dikelola sesuai kebutuhan masing-masing. Jangan mengubah stack atau memecah menjadi microservices pada MVP.

## 3. Baseline Authentication (existing)

Auth Module sudah tersedia. Pertahankan arsitektur serta endpoint yang telah berfungsi; detail registrasi dan OTP tetap mengikuti controller, DTO, dan PRD auth sebelumnya.

| Capability                                                   | Status checkpoint                                                               |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Register lokal, Argon2id, pending registration Redis         | Implemented; see auth module and E2E records                                  |
| BullMQ auth/mail queue, Resend, verifikasi email, resend OTP | Implemented; real provider verification is environment-dependent              |
| Login lokal, JWT access/refresh, session management          | Implemented; access and refresh session cookies                                |
| Google OAuth, forgot/reset password, logout                  | Implemented; provider-backed live smoke remains separate from mocked tests    |
| Guard, refresh rotation, revocation, account linking         | Implemented; auth controllers/services and session tests are in repository       |
| Rate limiting, CSRF, automated regression tests              | Implemented for applicable HTTP/socket operations; see phase test records         |

Kontrak integrasi chat dengan auth saat ini:

- Gunakan identitas dari guard/token yang tervalidasi (`sub` / user ID dan session ID bila tersedia), bukan `userId` kiriman client.
- API web memakai HttpOnly access cookie; perubahan state dilindungi `SessionCsrfGuard` dan header `X-CSRF-Protection`. Tidak ada kontrak mobile/bearer dalam scope project saat ini.
- Refresh token tidak digunakan untuk mengautentikasi event chat. Refresh berlangsung pada endpoint auth yang sudah ada.
- Guard HTTP dan gateway memeriksa sesi aktif; gateway memutus koneksi saat token kedaluwarsa atau sesi dicabut. Adapter Redis tersedia opsional untuk penyebaran event antar-instance.
- Jangan mengembalikan password hash, refresh token hash, OTP, atau OAuth token dalam response chat/profil publik.
- `/auth/me` digunakan untuk validasi sesi; jangan membuat endpoint profil sendiri yang menduplikasi fungsi tanpa kebutuhan.
- `GET /auth/google/status` mengembalikan `linked` dan `hasPassword`; linking memakai `POST /auth/google/link` dengan konfirmasi password lokal. Callback sukses kembali ke path `/profile` pada origin frontend.

## 4. Arsitektur sistem

```mermaid
flowchart TD
    C[Authenticated API client] -->|HTTP| REST[NestJS REST Controllers]
    C <-->|Socket.IO| GW[Chat Gateway]
    REST --> AU[Auth Guard / existing Auth Module]
    GW --> WA[WebSocket Auth]
    WA --> AU
    REST --> U[Users Service]
    REST --> V[Conversations Service]
    REST --> M[Messages Service]
    GW --> V
    GW --> M
    U --> P[Prisma Service]
    V --> P
    M --> P
    P --> DB[(PostgreSQL)]
    M -->|After commit| RT[Chat Event Publisher]
    RT --> GW
    GW -->|presence/typing| R[(Redis)]
    GW -. optional multi-instance .-> AD[Redis Socket.IO Adapter]
    AD --> R
    P -->|dispatch pending jobs| Q[BullMQ Notification Queue]
    Q --> W[Notification Worker]
```

Keputusan utama pada implementasi saat ini:

- REST dan WebSocket berbagi business logic service yang sama; jangan membuat dua jalur penyimpanan pesan yang berbeda.
- P0 mengirim pesan melalui event Socket.IO `message:send`; REST digunakan untuk conversation, profile, dan history. HTTP send endpoint opsional bila dibutuhkan, harus memanggil service yang sama.
- Pesan harus berhasil commit ke PostgreSQL sebelum ACK sukses atau event broadcast diterbitkan.
- BullMQ tidak dipakai sebagai jalur utama penyimpanan setiap pesan. Gunakan untuk notifikasi, processing attachment, atau maintenance yang terpisah.
- Single-instance berjalan tanpa adapter; `CHAT_REDIS_ADAPTER_ENABLED=true` mengaktifkan adapter Redis untuk broadcast lintas instance.
- Tidak ada jaminan exactly-once delivery lintas jaringan. Gunakan idempotency key, ACK dan resync berbasis database untuk mencapai efek penyimpanan satu kali dan pemulihan pesan.
- Jika commit berhasil tetapi broadcast gagal, data tetap tersimpan. Client dapat resync; transactional outbox dapat ditambahkan jika reliabilitas event yang lebih tinggi dibutuhkan.

## 5. Database design & ERD

Pertahankan model Auth (`User`, `OAuthAccount`, `Session`) sesuai schema lokal. Tambahkan relasi chat pada User; jangan membuat tabel user baru.

```mermaid
erDiagram
    User ||--o{ OAuthAccount : has
    User ||--o{ Session : has
    User ||--o{ ConversationMember : joins
    Conversation ||--o{ ConversationMember : contains
    User ||--o{ Message : sends
    User ||--o{ Notification : receives
    Conversation ||--o{ Message : contains
    Message o|--o{ Message : replies_to
    Message ||--o{ Attachment : has
    Message ||--o{ Notification : triggers
    User {
        uuid id PK
        varchar name
        varchar username UK
        varchar email UK
        text avatar
        datetime emailVerifiedAt
    }
    Conversation {
        uuid id PK
        enum type "DIRECT or GROUP"
        string directKey UK "nullable for group"
        string name "nullable"
        text avatar "nullable; public group avatar URL"
        uuid avatarAssetId FK "nullable; unique"
        bigint lastSequence
        datetime lastMessageAt "nullable"
        datetime createdAt
        datetime updatedAt
    }
    ConversationMember {
        uuid id PK
        uuid conversationId FK
        uuid userId FK
        enum role
        bigint lastReadSequence
        bigint joinedAfterSequence
        bigint clearedThroughSequence "nullable"
        boolean archived
        datetime joinedAt
        datetime leftAt "nullable when active"
    }
    Message {
        uuid id PK
        uuid conversationId FK
        uuid senderId FK
        uuid clientMessageId
        bigint sequence
        enum type "TEXT or IMAGE"
        text content "nullable for attachments/deleted"
        uuid replyToId FK "nullable"
        datetime createdAt
        datetime editedAt "nullable"
        datetime deletedAt "nullable"
        boolean notificationPending
    }
    Attachment {
        uuid id PK
        uuid messageId FK
        uuid assetId FK "nullable"
        string mimeType
        int sizeBytes
        int width
        int height
    }
    MediaAsset {
        uuid id PK
        string publicId UK
        boolean restricted
        enum state
        datetime cleanupAfter "nullable"
    }
    Notification {
        uuid id PK
        uuid messageId FK
        uuid userId FK
        datetime createdAt
        datetime readAt "nullable"
    }
```

ERD merangkum model aktual. Attachment menyimpan metadata dan relasi asset, bukan object key langsung. Group, role ADMIN/MEMBER, membership visibility/archive, edit/delete/reply, image, notifikasi dan media asset sudah ada dalam schema. Model Prisma singular dipetakan ke tabel snake_case.

### 5.1 Conversation

| Field                | Tipe PostgreSQL / Prisma | Aturan                                                                                        |
| -------------------- | ------------------------ | --------------------------------------------------------------------------------------------- |
| id                   | UUID / String @db.Uuid   | PK                                                                                            |
| type                 | enum                     | DIRECT atau GROUP; keduanya tersedia                                                          |
| directKey            | Text?                    | Unique; pasangan dua UUID user diurutkan secara canonical dan digabung dengan delimiter tetap |
| name                 | Text?                    | Null untuk DIRECT, nama wajib saat group dibuat                                               |
| avatar, avatarAssetId | Text?, UUID?              | Avatar grup publik; asset dikelola melalui lifecycle `MediaAsset`, null secara default        |
| lastSequence         | BigInt                   | Default 0; counter monotonik per conversation                                                 |
| lastMessageAt        | Timestamptz?             | Untuk daftar percakapan; diupdate bersama penyimpanan pesan                                   |
| createdAt, updatedAt | Timestamptz              | Audit timestamp                                                                               |

Aturan DIRECT: dua anggota berbeda, tidak boleh chat diri sendiri, satu pasangan hanya memiliki satu conversation. `directKey` dihitung di server menggunakan UUID yang dinormalisasi dan diurutkan, bukan input client. Unique constraint mencegah duplikasi saat kedua user memulai chat bersamaan. Buat conversation dan dua member dalam satu transaksi; pada konflik unique ambil conversation existing yang sah, bukan membuat row baru. Gunakan CHECK migration untuk mewajibkan directKey pada DIRECT dan null pada GROUP. Jumlah anggota DIRECT dijaga oleh service dan larangan mutasi anggota DIRECT; constraint biasa lintas row tidak cukup. Jika perlu jaminan DB tambahan, evaluasi trigger atau model pasangan eksplisit.

### 5.2 ConversationMember

| Field            | Tipe         | Aturan                            |
| ---------------- | ------------ | --------------------------------- |
| id               | UUID         | PK                                |
| conversationId   | UUID         | FK conversation                   |
| userId           | UUID         | FK user                           |
| role                    | enum         | ADMIN atau MEMBER; tidak ada OWNER. DIRECT memakai MEMBER. |
| lastReadSequence        | BigInt       | Default 0; read pointer            |
| joinedAt                | Timestamptz  | Waktu masuk                        |
| leftAt                  | Timestamptz? | Null saat aktif; diisi saat keluar |
| joinedAfterSequence     | BigInt       | Batas riwayat yang terlihat saat join/rejoin |
| clearedThroughSequence  | BigInt?      | Batas pesan yang dihapus dari daftar untuk akun |
| archived                | Boolean      | Status arsip per akun              |

- Unique `(conversationId, userId)`; index `(userId, conversationId)` untuk daftar chat.
- Semua operasi conversation/message memerlukan membership aktif. ID conversation yang sulit ditebak bukan otorisasi.
- Akses riwayat group dibatasi oleh `joinedAfterSequence`; saat rejoin, riwayat dari periode keanggotaan terdahulu tidak dibuka kembali.

### 5.3 Message

| Field                    | Tipe         | Aturan                                                                                           |
| ------------------------ | ------------ | ------------------------------------------------------------------------------------------------ |
| id                       | UUID         | PK                                                                                               |
| conversationId, senderId | UUID         | FK; sender dari autentikasi                                                                      |
| clientMessageId          | UUID         | ID idempotency yang dibuat client                                                                |
| sequence                 | BigInt       | Urutan stabil di dalam conversation                                                              |
| type                     | enum         | TEXT dan IMAGE; file umum tidak didukung                                                         |
| content                  | Text?        | TEXT wajib nonblank, maksimum awal 4.000 karakter; null untuk tombstone/attachment sesuai aturan |
| replyToId                | UUID?        | P1; harus merujuk pesan dari conversation yang sama                                              |
| createdAt                | Timestamptz  | Server-generated                                                                                 |
| editedAt, deletedAt      | Timestamptz? | P1; soft delete menghasilkan tombstone                                                           |

Constraint/index:

- `@@unique([conversationId, sequence])` untuk urutan dan history cursor.
- `@@unique([conversationId, senderId, clientMessageId])` untuk retry idempotent.
- Tambahkan index `senderId` hanya jika query/cleanup membutuhkannya.
- Pilih kebijakan FK untuk deletion secara eksplisit; MVP tidak menyediakan hard-delete akun atau conversation. Jangan menghapus seluruh histori pengguna secara tidak sengaja melalui cascade.
- Pertimbangkan composite FK `(conversationId, senderId)` menuju membership untuk integritas referensial jika cocok dengan schema; membership aktif tetap divalidasi di service.
- BigInt diserialisasi sebagai string desimal di REST, Socket.IO, dan log JSON, tidak langsung dikirim sebagai JS BigInt.

### 5.4 Message read status (P1)

Gunakan `lastReadSequence` per member sebagai sumber read receipt dan unread count untuk MVP lanjutan, bukan satu row `message_reads` per pesan per anggota. Status pesan dibaca oleh penerima apabila pointer penerima mencapai sequence pesan. Pointer hanya bergerak maju; server menolak sequence di luar conversation/rentang yang sah. Jika produk nantinya membutuhkan timestamp baca per pesan/per user, tabel `message_reads` dapat dievaluasi. Pendekatan pointer adalah pilihan desain baru untuk mengurangi jumlah row.

### 5.5 Migration policy

- Inspect `prisma/schema.prisma` dan migration existing sebelum menambah model.
- Jangan rename/reset tabel auth hanya untuk menyamakan contoh ini.
- Gunakan migration development, inspect SQL hasil generate, lalu `prisma validate` dan `prisma generate`.
- Tambahkan CHECK/constraint native lewat migration SQL jika Prisma schema tidak mengekspresikannya.
- Gunakan transaction untuk operasi multi-row; jangan melakukan network call ke Redis/Socket.IO/provider dalam transaksi DB.

## 6. Functional requirements & acceptance criteria

### 6.1 Users Module (P0, implemented)

| ID   | Requirement     | Acceptance criteria                                                                                                                                        |
| ---- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U-01 | Current profile | User terautentikasi dapat melihat profil sendiri lewat endpoint existing `/auth/me` atau `/users/me` jika memang dibutuhkan; tidak ada secret/hash         |
| U-02 | Update profile  | PATCH mengubah display name, username, atau keduanya. Konflik username mengembalikan 409. |
| U-03 | Search users    | Prefix username saja, case-insensitive, minimal 2 karakter, cursor pagination, mengecualikan akun sendiri dan akun belum terverifikasi. |
| U-04 | Public profile  | Detail user berisi `id`, `name`, `username`, dan `avatar`. |
| U-05 | Update avatar   | Implemented P2; upload terautentikasi, tipe dan ukuran tervalidasi, asset lifecycle Cloudinary; tidak menerima URL arbitrary untuk server-side fetch       |

Untuk P0, hanya tampilkan user yang telah terverifikasi dan berhak menggunakan aplikasi sesuai aturan auth aktual. Jika pencarian nanti perlu berdasarkan email, putuskan aturan privasi dan hindari enumeration; tidak termasuk default MVP. Query menggunakan Prisma dengan parameter, tidak merangkai SQL dari input. Awali dengan index/strategi pencarian sederhana; optimasi trigram/full-text setelah pengukuran.

### 6.2 Conversations Module (P0)

| ID   | Requirement                | Acceptance criteria                                                                                                                      |
| ---- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| C-01 | Create direct conversation | User memilih recipient yang valid dan bukan dirinya; satu DIRECT dan dua member dibuat atomik; existing pair dikembalikan jika sudah ada |
| C-02 | List conversations         | Hanya conversation milik user; preview pesan terakhir, peserta lawan, waktu, cursor; urutan aktivitas terbaru                            |
| C-03 | Conversation detail        | Hanya member aktif dapat membaca; nonmember tidak memperoleh metadata                                                                    |
| C-04 | Concurrent create          | Dua request paralel untuk pasangan sama menghasilkan satu DIRECT dan dua member tanpa duplikasi                                          |
| C-05 | Group conversation         | Implemented P1; create group, nama/avatar, role ADMIN/MEMBER, add/remove/leave dengan otorisasi; DIRECT tidak dapat diubah menjadi GROUP |

### 6.3 Messages Module (P0)

| ID   | Requirement       | Acceptance criteria                                                                                                                                               |
| ---- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M-01 | Send text message | Member aktif dapat mengirim text nonblank, maksimum 4.000 karakter, tersimpan dengan sender dari auth                                                             |
| M-02 | Idempotency       | Retry `clientMessageId` yang sama dalam conversation oleh sender yang sama tidak membuat pesan baru; payload yang berbeda dengan ID sama ditolak sebagai conflict |
| M-03 | Message history   | Hanya member aktif; cursor pagination stabil berdasarkan sequence; default 30, maksimum 100 pesan                                                                 |
| M-04 | Message order     | Sequence unik dan meningkat per conversation meskipun beberapa sender mengirim bersamaan                                                                          |
| M-05 | Edit message      | P1; hanya pemilik pesan yang memenuhi kebijakan edit; `editedAt` diperbarui dan event disiarkan                                                                   |
| M-06 | Delete message    | P1; hanya pemilik sesuai kebijakan, soft delete; broadcast tombstone, tidak mengembalikan isi lama pada read API                                                  |
| M-07 | Reply             | P1; reply harus dalam conversation sama; pesan yang dihapus tidak membocorkan isi lama                                                                            |

### 6.4 Real-Time Chat (P0)

| ID    | Requirement               | Acceptance criteria                                                                                                                                                                                 |
| ----- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RT-01 | Socket authentication     | Handshake tanpa access token valid ditolak; identitas diikat pada socket server-side                                                                                                                |
| RT-02 | Socket rooms              | User room di-join oleh server setelah auth; join conversation room hanya setelah membership check; room bukan pengganti otorisasi operasi                                                           |
| RT-03 | Send/receive              | ACK sukses hanya setelah DB commit; anggota online menerima `message:new`; sender juga dapat menerima event pada perangkat lainnya                                                                  |
| RT-04 | Reconnect & resync        | Setelah reconnect user dapat fetch pesan `afterSequence` dari DB, menghapus duplikasi berdasarkan message ID dan mengisi gap                                                                        |
| RT-05 | Token expiry & revocation | Socket tidak terus menerima/mengirim data tanpa batas setelah token expired; disconnect atau reauth sesuai kebijakan, reconnect memakai access token baru; revocation ditangani sesuai kontrak auth |
| RT-06 | Unauthorized access       | Forged senderId/room join, conversation ID milik orang lain, dan socket tidak valid tidak menghasilkan data atau perubahan DB                                                                       |

### 6.5 Presence, typing dan receipts (P1)

| ID   | Requirement      | Acceptance criteria                                                                                                                                  |
| ---- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-01 | Typing indicator | Event transient, tidak disimpan di PostgreSQL, expired otomatis (target 5–10 detik), hanya untuk member                                              |
| P-02 | Online/offline   | Status didasarkan pada koneksi aktif yang belum expired; logout/disconnect satu socket tidak membuat user offline jika perangkat lain masih aktif    |
| P-03 | Last seen        | Simpan timestamp aktivitas terakhir sesuai kebijakan privasi; presence tidak dibroadcast global tanpa batas                                          |
| P-04 | Mark as read     | Pointer monotonik dan valid; event `message:read` diperuntukkan member percakapan                                                                    |
| P-05 | Unread count     | Hitung pesan setelah pointer baca yang relevan, bukan sekadar `lastSequence - lastReadSequence` jika ada pesan sendiri/deleted/gap/aturan visibility |

### 6.6 Attachment, search dan notification (P2)

| ID   | Requirement        | Acceptance criteria                                                                                                                    |
| ---- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| A-01 | Attachment         | Upload terotorisasi, allowlist MIME dan validasi isi/ukuran, object storage, akses file mengikuti membership; bersihkan orphan upload  |
| A-02 | Message search     | Cari hanya conversation yang boleh diakses, pagination, tidak mengembalikan isi pesan yang terhapus                                    |
| N-01 | Notification queue | Background job setelah pesan commit, payload minimal ID, retry dan idempotency; kegagalan notifikasi tidak menghapus pesan             |
| S-01 | Horizontal scale   | Redis adapter untuk broadcast antar instance; connection policy, sticky sessions jika memakai long polling, shared presence, load test |

## 7. REST API contract (rancangan)

Semua endpoint chat/users membutuhkan autentikasi. Gunakan global prefix/version yang sudah diterapkan repository; path di bawah relatif terhadap base API. Format response mengikuti kontrak existing. HTTP 404 untuk resource yang tidak boleh diketahui nonmember adalah kebijakan awal (jaga konsistensi).

| Method | Endpoint                                                  | Fase     | Status utama                                   |
| ------ | --------------------------------------------------------- | -------- | ---------------------------------------------- |
| GET    | `/auth/me` (existing, verifikasi)                         | P0       | 200, 401                                       |
| GET    | `/users/me` (opsional jika belum ada ekuivalen)           | P0       | 200, 401                                       |
| PATCH  | `/users/me`                                               | P0       | 200, 400, 401                                  |
| GET    | `/users/search?q=andi&limit=20&cursor=...`                | P0       | 200, 400, 401, 429                             |
| GET    | `/users/:id`                                              | P0       | 200, 401, 404                                  |
| POST   | `/conversations/direct`                                   | P0       | 201 baru / 200 existing, 400, 401, 404, 429    |
| GET    | `/conversations?limit=20&cursor=...`                      | P0       | 200, 401                                       |
| GET    | `/conversations/:id`                                      | P0       | 200, 401, 404                                  |
| GET    | `/conversations/:id/messages?before=...&limit=30`         | P0       | 200, 400, 401, 404                             |
| GET    | `/conversations/:id/messages?afterSequence=...&limit=100` | P0       | 200, 400, 401, 404                             |
| POST   | `/conversations/:id/messages`                             | P0       | 201 baru / 200 replay, 400, 401, 403, 404, 409 |
| PATCH  | `/conversations/:id/messages/:messageId`                  | P1       | 200, 400, 401, 403/404                         |
| DELETE | `/conversations/:id/messages/:messageId`                  | P1       | 200, 401, 403/404                              |
| POST   | `/conversations/:id/read`                                 | P1       | 200, 400, 401, 404                             |
| POST   | `/conversations/group`                                    | P1       | 201, 400, 401, 429                             |
| PATCH  | `/conversations/:id`                                      | P1 group | 200, 400, 401, 403/404                         |
| PATCH  | `/conversations/:id/avatar`                              | P1 group | 200, 400, 401, 403/404, 413, 415, 503          |
| POST   | `/conversations/:id/members`                              | P1 group | 200, 400, 401, 403/404, 409                    |
| PATCH  | `/conversations/:id/members/:userId`                      | P1 group | 200, 400, 401, 403/404, 409                    |
| DELETE | `/conversations/:id/members/:userId`                      | P1 group | 200, 401, 403/404                              |
| POST   | `/conversations/:id/leave`                                | P1 group | 200, 401, 404, 409                             |
| PATCH  | `/users/me/avatar`                                        | P2       | 200, 400, 401, 413, 415                        |
| POST   | `/conversations/:id/attachments`                          | P2       | 201, 400, 401, 404, 413, 415                   |
| GET    | `/conversations/:id/attachments/:attachmentId`            | P2       | 200, 401, 404, 503                             |
| GET    | `/conversations/direct/:recipientId/shared`                | P2       | 200, 400, 401, 404                              |
| GET    | `/notifications?before=...&limit=30`                      | P2       | 200, 400, 401                                  |
| PATCH  | `/notifications/:id/read`                                 | P2       | 200, 401, 404                                  |
| GET    | `/conversations/:id/messages/search?q=...`                | P2       | 200, 400, 401, 404                             |

### 7.1 Create direct conversation

Request:

```json
{
  "recipientId": "5bffab29-5be5-4f44-9f15-48f397449190"
}
```

Response (contoh, bukan hasil runtime):

```json
{
  "success": true,
  "message": "Conversation ready",
  "data": {
    "id": "60c426d4-7cef-4b55-82a7-b15a3cf0432d",
    "type": "DIRECT",
    "created": true
  }
}
```

### 7.2 Group avatar

`PATCH /conversations/:id/avatar` menerima `multipart/form-data` field `file` dan header CSRF yang sama seperti mutasi grup. Hanya anggota aktif dengan role ADMIN yang dapat mengganti avatar. Format gambar statis JPEG, PNG, atau WebP, batas awal 2 MiB; backend memeriksa konten dengan pipeline `ImageStorageService` yang sama dengan avatar profil, lalu mengirim asset publik ke folder Cloudinary avatar. URL dan `avatarAssetId` baru diaktifkan dalam transaksi setelah row grup dikunci dan role/membership diperiksa ulang. Asset avatar lama ditandai `DELETING` pada transaksi tersebut dan dibersihkan oleh lifecycle media existing. Perubahan yang berhasil memancarkan `group:updated`; detail/list mengembalikan avatar untuk semua anggota aktif. Jika role dicabut selama upload, transaksi akhir menolak perubahan dan asset staged akan kedaluwarsa melalui cleanup.

### 7.3 Message data contract

Kirim pesan melalui `POST /conversations/:id/messages` dengan cookie access dan header `X-CSRF-Protection: 1`. Client mengirim `clientMessageId` UUID serta `content`; `senderId` selalu diambil dari sesi terautentikasi. Pesan baru merespons 201, sedangkan retry idempotent merespons 200 dengan pesan yang sama. Penggunaan ID yang sama dengan konten berbeda merespons 409 `MESSAGE_IDEMPOTENCY_CONFLICT`.

History dibaca melalui `GET /conversations/:id/messages?limit=30&before=<sequence>`. Catch-up memakai endpoint yang sama dengan `afterSequence=<sequence>`. Limit default 30 dan maksimum 100. Respons berisi `{ items, nextCursor, hasMore }`; gunakan `nextCursor` sebagai `before` atau `afterSequence` sesuai arah query. Sequence selalu diserialisasi sebagai string.

```json
{
  "id": "df9893e7-e4b2-4dd2-9480-c88b3c52eeea",
  "conversationId": "60c426d4-7cef-4b55-82a7-b15a3cf0432d",
  "clientMessageId": "08d82ed8-07ec-4673-9dcf-86d7708ec7c7",
  "senderId": "d807965c-73cb-49ba-96ab-af16f4b0e5ec",
  "sequence": "42",
  "type": "TEXT",
  "content": "Halo, apa kabar?",
  "createdAt": "2026-12-07T06:00:00.000Z"
}
```

### 7.4 Pagination & resync

- Message history: sort `sequence DESC`, cursor exclusive `sequence < before`, fetch `limit + 1`, return `items`, `nextCursor`, `hasMore`; tanpa cursor ambil pesan terbaru.
- Catch-up: sort `sequence ASC`, filter `sequence > afterSequence`, lanjutkan dengan `nextCursor` hingga habis. `before` dan `afterSequence` tidak boleh digunakan bersamaan. Semua sequence scoped ke conversation; parse string integer secara aman.
- Conversation list: sort `lastMessageAt DESC NULLS LAST`, `createdAt DESC`, `id DESC`; cursor opaque membawa tuple yang sesuai. Karena aktivitas conversation dapat berubah selama pagination, deduplikasi ID dan refetch daftar terbaru saat resync. Gunakan query/index yang cocok dengan ordering aktual.
- User search: cursor eksklusif menggunakan username unik, dengan sorting username ASC.
- Jangan mengembalikan daftar pesan tak terbatas atau memakai offset untuk histori chat yang terus bertambah.

### 7.5 Error handling

```json
{
  "success": false,
  "statusCode": 409,
  "code": "MESSAGE_IDEMPOTENCY_CONFLICT",
  "message": "Message ID already used with different content",
  "timestamp": "2026-12-07T06:00:00.000Z",
  "path": "/conversations/.../messages"
}
```

Gunakan error code stabil, jangan bocorkan stack trace, SQL, token, atau isi pesan pihak lain. Periksa filter HTTP existing agar field `code` diteruskan dengan aman. WebSocket menggunakan error/ACK contract sendiri, bukan mengasumsikan HTTP Exception Filter otomatis menangani gateway.

## 8. Socket.IO event contract

Backend menggunakan namespace `/chat` dan path standar Socket.IO `/socket.io/`. Handshake memerlukan origin frontend yang diizinkan dan cookie `accessToken` dengan sesi aktif.

| Event                                | Arah                                 | Payload utama                                                     | Fase  |
| ------------------------------------ | ------------------------------------ | ----------------------------------------------------------------- | ----- |
| `conversation:join`                  | Client -> server                     | conversationId                                                    | P0    |
| `conversation:leave`                 | Client -> server                     | conversationId (keluar room, bukan keluar membership)             | P0    |
| `message:send`                       | Client -> server                     | conversationId, clientMessageId, content, replyToId opsional (P1) | P0/P1 |
| `message:new`                        | Server -> client                     | persisted message                                                 | P0    |
| `conversation:updated`               | Server -> client                     | conversationId, lastMessageAt, lastSequence                       | P0    |
| `message:edit` / `message:updated`   | Client -> server / server -> client  | conversationId, messageId, content / pesan hasil edit             | P1    |
| `message:delete` / `message:deleted` | Client -> server / server -> client  | conversationId, messageId / tombstone                             | P1    |
| `message:mark-read` / `message:read` | Client -> server / server -> client  | conversationId, sequence / conversationId, userId, sequence       | P1    |
| `typing:start` / `typing:stop`       | Client -> server                     | conversationId                                                    | P1    |
| `typing:updated`                     | Server -> client                     | conversationId, userId, isTyping                                  | P1    |
| `presence:get`                       | Client -> server                     | conversationId / ACK berisi snapshot presence lawan chat          | P1    |
| `presence:updated`                   | Server -> client                     | userId, status, lastSeenAt (bila diizinkan)                       | P1    |
| `group:updated`                      | Server -> anggota aktif              | conversationId; ambil ulang detail setelah perubahan info/avatar, membership atau role, termasuk promosi otomatis | P1 |
| `group:membership-revoked`           | Server -> user yang aksesnya dicabut | conversationId; hapus data group dari tampilan/cache              | P1    |

Contoh `message:send`:

```json
{
  "conversationId": "60c426d4-7cef-4b55-82a7-b15a3cf0432d",
  "clientMessageId": "08d82ed8-07ec-4673-9dcf-86d7708ec7c7",
  "content": "Halo, apa kabar?"
}
```

ACK sukses: `{ "success": true, "data": { ...persistedMessage } }`.
ACK gagal: `{ "success": false, "code": "CONVERSATION_NOT_FOUND", "message": "Conversation not found" }`.

Aturan room: `user:{userId}` server-managed untuk semua socket pengguna; `conversation:{conversationId}` khusus member yang join. Broadcast `message:new`/conversation update ke user rooms anggota aktif agar user tetap mendapat pesan saat tidak membuka conversation; gunakan mekanisme union atau pilih satu kanal untuk menghindari emit ganda ke socket yang sama. Room conversation digunakan untuk typing/subscription yang sesuai. Validasi membership per operasi; saat group membership dicabut, keluarkan semua socket terkait dan cegah akses history/broadcast berikutnya. CORS/origin dan credential handshake harus disesuaikan dengan auth cookie; jangan menaruh token di query URL.

## 9. Alur business logic utama

### 9.1 Membuat private conversation

```mermaid
sequenceDiagram
    participant C as Authenticated Client
    participant A as Conversations Service
    participant D as PostgreSQL
    C->>A: POST /conversations/direct {recipientId}
    A->>D: Validate recipient eligibility
    A->>A: Canonical pair key
    A->>D: Transaction: conversation + two members
    alt Unique conflict on pair
        D-->>A: Existing pair
        A->>D: Read existing conversation
    else New pair
        D-->>A: Commit conversation
    end
    A-->>C: Conversation ID
```

### 9.2 Mengirim pesan

```mermaid
sequenceDiagram
    participant S as Sender
    participant G as Chat Gateway
    participant M as Messages Service
    participant D as PostgreSQL
    participant R as Recipient sockets
    S->>G: message:send (clientMessageId)
    G->>G: Authenticate and validate DTO
    G->>M: send(userId, payload)
    M->>D: Begin transaction; lock/update conversation
    M->>D: Check active membership and existing clientMessageId
    alt Existing identical message
        D-->>M: Existing message; no new sequence
        M-->>G: Existing message
        G-->>S: Success ACK (replay)
    else New message
        M->>D: Increment lastSequence; insert message; update lastMessageAt
        D-->>M: Commit
        M-->>G: Persisted message
        G-->>S: Success ACK
        G-->>R: message:new (after commit)
    end
```

Transaction mengunci row conversation atau memakai update counter atomik, sehingga nomor urut unik; cek idempotency kembali setelah memperoleh lock. Pada P1, perubahan membership harus diserialisasi dengan operasi terkait atau memakai strategi locking yang setara. Jika payload retry berbeda, return conflict. Jangan menjalankan broadcast di dalam transaction. Counter per conversation adalah trade-off sederhana untuk MVP, dapat menjadi hotspot pada group sangat aktif; ukur sebelum mengoptimalkan.

### 9.3 Reconnect

1. Client reconnect dengan access token valid, server join kembali user room.
2. Client dapat meminta history setelah sequence terakhir yang diketahui dan refetch daftar conversation.
3. Event real-time yang tiba selama fetch digabung berdasarkan ID dan sequence, sehingga tidak ada duplikasi; jangan hanya mengandalkan event untuk riwayat.
4. ACK yang hilang dapat diatasi dengan mengirim ulang `clientMessageId` yang sama.
5. Untuk Phase 6, ambil ulang halaman history yang masih ditampilkan dan detail/list conversation. Catch-up `afterSequence` hanya menemukan pesan baru karena edit/delete mempertahankan sequence. Terapkan tombstone sebagai perubahan final dan gunakan `editedAt` untuk mengurutkan edit; merge read receipt per anggota dengan sequence maksimum.
6. Setelah join ulang, panggil `presence:get` untuk setiap percakapan DIRECT yang sedang ditampilkan.

## 10. Redis dan BullMQ

Pertahankan auth keys existing (`auth:register:*`, `auth:otp:*`, dan lainnya). Jangan menaruh riwayat chat hanya di Redis.

| Redis data                       | Fungsi                                           | TTL awal / fase                      |
| -------------------------------- | ------------------------------------------------ | ------------------------------------ |
| `chat:presence:user:{userId}`    | Sorted set socket aktif dengan expiry per socket | TTL 60 detik, heartbeat 20 detik; implemented |
| `chat:rate:*`                    | Pembatas send/join/search, create dan media       | Window sesuai operasi; implemented   |
| Socket.IO Redis adapter channels | Pub/sub antar instance                           | Opt-in melalui konfigurasi; implemented |

Presence harus menangani banyak koneksi per user, crash worker, dan timeout heartbeat. Gunakan operasi atomik bila perlu; jangan memakai satu boolean online yang dihapus tiap disconnect. State Redis tidak dijadikan bukti keanggotaan conversation. Jika Redis gagal, tetapkan fail-safe untuk rate limit/security dan graceful degradation untuk presence.

Typing dilacak per socket di proses API dengan TTL 8 detik. Presence menggunakan lease Redis yang diperbarui server, dan PostgreSQL menyimpan waktu terakhir socket terpantau. Jika proses berhenti mendadak, snapshot mengabaikan lease yang kedaluwarsa dan memakai aktivitas terakhir yang tercatat. Snapshot atau broadcast presence dibatasi ke lawan chat yang berbagi percakapan DIRECT, dengan `lastSeenAt: null` saat online.

Queue `auth` dan `mail` tetap existing. Queue `notifications` sudah dipakai setelah pesan tersimpan; payload job mengidentifikasi message/recipient tanpa membawa token atau isi pesan. Worker dan inbox memakai ID job yang stabil, retry, serta memeriksa ulang keanggotaan/visibilitas ketika notifikasi dibaca. Redis untuk BullMQ memerlukan konfigurasi persistensi dan `noeviction` yang sesuai; verifikasi konfigurasi tersebut pada staging.

## 11. Struktur backend saat ini

```text
apps/api/
├── prisma/
│   ├── schema.prisma
│   └── migrations/
├── src/
│   ├── infrastructure/
│   │   ├── health.controller.ts
│   │   ├── prisma/
│   │   ├── redis/               # termasuk optional Socket.IO adapter
│   │   ├── queue/
│   │   ├── storage/             # Cloudinary and image lifecycle
│   │   └── logger/
│   ├── modules/
│   │   ├── auth/
│   │   ├── mail/
│   │   ├── users/               # profile, search, avatar
│   │   ├── conversations/
│   │   ├── messages/            # text, media attachments, search
│   │   ├── chat/                # gateway, presence, typing and rate limits
│   │   └── notifications/       # inbox and worker
│   ├── app.module.ts
│   └── main.ts
├── test/
├── .env.example
├── prisma7.config.ts
└── package.json
```

Folder presence/typing tetap berada dalam `modules/chat`; controller attachment dan pencarian berada dalam `modules/messages`; group service/controller berada dalam `modules/conversations`. Hindari circular dependency: service data tidak mengimpor gateway, dan publisher event dipisahkan dari gateway. Gunakan struktur ini sebagai gambaran kode aktual, bukan target refactor.

## 12. Environment & security requirements

Pertahankan `.env` existing. Berikut variabel chat/media yang benar-benar dibaca oleh implementasi (credential Cloudinary/DB/Redis tidak diisi di dokumen):

```dotenv
# FRONTEND_URL harus sama dengan origin browser/gateway lokal.
FRONTEND_URL=http://localhost:8080
CHAT_PRESENCE_TTL_SECONDS=60
CHAT_HEARTBEAT_SECONDS=20
CHAT_TYPING_TTL_SECONDS=8
CHAT_REDIS_ADAPTER_ENABLED=false
CHAT_REDIS_CHANNEL_PREFIX=chatly:socket.io
CLOUDINARY_FOLDER_MODE=dynamic
CLOUDINARY_AVATAR_FOLDER=chatly/avatars
CLOUDINARY_CHAT_FOLDER=chatly/messages/images
UPLOAD_AVATAR_MAX_SIZE=2097152
UPLOAD_CHAT_IMAGE_MAX_SIZE=5242880
```

`CHAT_REDIS_ADAPTER_ENABLED` bersifat opt-in dan default off. Batas message/search/rate limit dikonfigurasi pada DTO/service, bukan melalui `CHAT_MAX_MESSAGE_LENGTH`, `CHAT_MESSAGE_PAGE_SIZE`, `CHAT_SEND_RATE_LIMIT`, `CHAT_USER_SEARCH_MIN_LENGTH`, atau `CHAT_ALLOWED_ORIGINS`.

| Area           | Requirement                                                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication | JWT signature/expiry/issuer/audience sesuai auth contract; gunakan guard yang konsisten                                                                  |
| Authorization  | Cek active membership di service untuk setiap read/write; sender ID server-derived; ownership untuk edit/delete                                          |
| WebSocket      | Validate handshake origin untuk browser, credential/cookie policy, event DTO, payload limit, rate limit dan token expiry; origin bukan satu-satunya auth |
| HTTP           | HTTPS/WSS production, CORS allowlist, CSRF defense untuk cookie-based state-changing request, cookie secure/HttpOnly sesuai auth                         |
| Privacy        | Hanya field profil publik; jangan log message body, password, OTP, token, cookie, attachment private URL                                                 |
| Input          | Maksimum text/payload, DTO whitelist; plain text message, jangan memperlakukan sebagai HTML tepercaya                                                    |
| Abuse          | Rate limit per user dan IP untuk search/create/send/join; batas awal 30 send/menit per user, sesuaikan dengan pengukuran; limit koneksi dan event typing |
| Data integrity | Unique constraints, transaction, idempotency, sequence ordering, safe foreign keys                                                                       |
| Storage        | Backup PostgreSQL, restore test; akses attachment privat atau signed URL berumur pendek                                                                  |
| Error handling | Error generik untuk resource tidak boleh diakses; jangan expose stack/SQL                                                                                |

Sebelum public production, tentukan juga kebijakan block/report, moderation, retensi data, account deletion dan privacy presence. MVP internal tidak mengklaim kebijakan tersebut telah tersedia.

## 13. Non-functional requirements

| Area            | Target awal / cara ukur                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Latency         | Usulan p95 ACK send pesan <= 300 ms dan p95 REST history <= 500 ms pada environment load-test yang sama region; bukan hasil benchmark |
| Load baseline   | Usulan 100 socket concurrent, 10 pesan/detik selama 10 menit dengan data representatif; ukur error rate, p95, CPU, RAM dan koneksi DB |
| Durability      | ACK sukses hanya setelah DB commit; restart backend tidak menghilangkan pesan yang telah tersimpan                                    |
| Consistency     | Retry/concurrency tidak menghasilkan duplicate direct conversation atau duplicate message                                             |
| Recovery        | Reconnect + history catch-up memulihkan pesan yang terlewat; tidak menjanjikan exactly-once network delivery                          |
| Scalability     | Satu instance dahulu; DB connection pooling sesuai env aktual; adapter Redis dan load balancer P2 setelah kebutuhan terukur           |
| Observability   | Structured logs dengan request/event correlation ID, latency, status, jumlah socket, error dan queue failure; tanpa konten privat     |
| Maintainability | DTO typed, modular dependency, API docs, lint/typecheck/build, test otomatis; hindari overengineering                                 |

Target numerik merupakan asumsi awal yang perlu disetujui dan diukur. Catat konfigurasi hardware, DB, dataset dan tool saat benchmark; jangan mengklaim SLA production tanpa bukti.

## 14. Development roadmap & progress tracker

### Phase 0 — Existing infrastructure

- [x] PostgreSQL, Prisma schema auth dan migration
- [x] PrismaModule, ConfigModule, RedisModule
- [x] Pino logger, Global Validation Pipe, Global Exception Filter, Swagger
- [x] BullMQ QueueModule, mail module, email delivery
- [ ] Jalankan lint/build dan smoke test untuk baseline aktual

### Phase 1 — Authentication (checkpoint selesai)

- [x] Auth Module — selesai menurut konfirmasi pengembang
- [ ] Audit kontrak auth existing untuk integrasi HTTP dan WebSocket
- [ ] Catat hasil regression test auth (register, OTP, login, refresh, logout, OAuth, reset password)

### Phase 2 — Users Module (IN PROGRESS, P0)

- [x] Inspect Prisma User dan endpoint `/auth/me` existing
- [x] Buat UsersModule, UsersService, UsersController
- [x] Reuse AccessTokenGuard dan identitas `request.user.profile.id` existing (current-user decorator tidak tersedia)
- [x] Buat UpdateProfileDto, SearchUsersDto dan public select yang mengekspos `id`, `name`, `username`, `avatar`
- [x] PATCH `/users/me` dengan CSRF guard dan hanya mengubah nama
- [x] GET `/users/search` dengan pencarian case-insensitive dan cursor pagination
- [x] GET `/users/:id` untuk profil publik terverifikasi
- [x] Jalankan Users E2E untuk validation, authorization dan privacy (26/26 API E2E lulus pada PostgreSQL dan Redis uji terisolasi)
- [x] Perbarui dokumentasi Swagger dan checklist berdasarkan hasil aktual

Implementasi Users Module memakai limit pencarian Redis awal 30 request/user dan 120 request/IP per 60 detik. Redis key memakai HMAC agar identitas tidak tersimpan langsung sebagai bagian key. Schema User belum memiliki status akun; eligibility saat ini dibatasi pada `emailVerifiedAt IS NOT NULL`. Unit test memeriksa validasi DTO, query/select privat, dan rate limit. Users E2E pada `apps/api/test/registration.e2e-spec.ts` dijalankan bersama regression API pada PostgreSQL dan Redis uji terisolasi; seluruh 26 tes lulus.

Migrasi `20261210120500_user_username` mengisi akun lama dengan `user_` diikuti UUID akun tanpa tanda hubung, kemudian menerapkan NOT NULL, format lowercase, dan UNIQUE. Login Google untuk akun baru membuat username acak dengan format yang sama. Login Google berikutnya mempertahankan username yang sudah tersimpan. OTP membawa username pilihan hingga akun dibuat. PostgreSQL menentukan pemenang jika beberapa permintaan memakai username yang sama, dan API mengembalikan 409 untuk konflik.

Pencarian memakai Prisma `startsWith` terhadap username yang dinormalisasi dan indeks PostgreSQL `varchar_pattern_ops`. Garis bawah dicocokkan sebagai karakter literal. Redis tetap digunakan untuk rate limiting.

**Verifikasi username, 10 Desember 2026.** ESLint pada file backend yang diubah, typecheck, build, dan 9 unit test Users lulus. Suite E2E PostgreSQL/Redis terisolasi lulus 41/41. Skenario mencakup registrasi dan OTP, konflik username, prefix literal dan cursor, privasi hasil, pembaruan profil, login Google dengan provider simulasi, pemulihan sesi, serta pesan Socket.IO. Search mengembalikan `id`, `name`, `username`, dan `avatar` (bukan hanya id/name/avatar). Migrasi pada database development lokal mengisi username unik pada 3 akun lama; pengecekan sebelum dan sesudah menunjukkan ID, nama, dan email tetap sama.

### Phase 3 — Conversation schema & service (P0)

- [x] Tambahkan enum/model Conversation, ConversationMember, Message ke Prisma
- [x] Tambahkan relasi User, unique constraints, FK, indexes, CHECK migration
- [x] Migration, generate client dan validate existing auth compatibility
- [x] Buat ConversationsModule, controller, service dan DTO
- [x] Implementasi canonical directKey dan transaksi create/get DIRECT
- [x] List conversations, detail, membership check, pagination
- [x] Integration test concurrency dan unauthorized access

Phase 3 selesai pada 7 Desember 2026. Migration diterapkan ke PostgreSQL uji terisolasi dan `prisma migrate status` melaporkan schema up to date. Validasi fase tersebut: 26/26 API E2E, 22/22 unit test, build, TypeScript, dan ESLint lulus.

### Phase 4 — Messages Module (P0)

- [x] Buat MessagesModule, service dan DTO
- [x] Implementasi send service, sequence counter, idempotency, transaction
- [x] History endpoint dengan before cursor
- [x] Catch-up endpoint/query dengan afterSequence
- [x] Test persistensi, concurrency, ordering, retry, invalid input
- [x] HTTP endpoint untuk send agar client API dapat mengirim pesan tanpa Socket.IO

Phase 4 selesai pada 7 Desember 2026. Implementasi memakai transaksi PostgreSQL untuk menaikkan sequence, menyimpan pesan dan memperbarui `lastMessageAt`; unique constraint idempotency menangani retry bersamaan. E2E pada layanan uji terisolasi lulus 28/28, unit test lulus 29/29 (9 suite), serta build, TypeScript, ESLint, Prisma validate dan migration status lulus. Phase 5 (Socket.IO/realtime) belum dikerjakan.

### Phase 5 — Real-time chat (P0)

- [x] Install package Socket.IO NestJS yang kompatibel dengan versi repository
- [x] ChatModule dan ChatGateway
- [x] WebSocket handshake authentication, expiry, disconnect/reconnect
- [x] User room dan authorized conversation rooms
- [x] `message:send`, ACK, `message:new`, `conversation:updated`
- [x] Broadcast setelah commit, duplicate handling, reconnect/resync
- [x] E2E test memakai socket.io-client (dua user, beberapa socket, nonmember)
- [x] Rate limiting, payload limits, redaksi logging, load-test baseline
- [x] P0 acceptance gate: private chat siap digunakan oleh client API

Phase 5 selesai pada 7 Desember 2026. ChatGateway memakai autentikasi cookie access, verifikasi JWT dan sesi aktif, allowlist origin `FRONTEND_URL`, disconnect pada expiry dan pencabutan sesi, serta pemeriksaan sesi per event. Logout/reset password memutus socket terkait dalam proses API yang sama; distribusi pencabutan lintas instance dan Redis Socket.IO adapter tetap Phase 8. Batas awal: koneksi 20/IP/menit, join 60/user/menit, send 30/user/menit, dan payload Socket.IO maksimum 16 KiB. Gateway tidak mencatat payload atau token.

Validasi akhir: 29/29 API E2E, 29/29 unit test (9 suite), build, TypeScript, ESLint, Prisma validate dan migration status lulus; production startup smoke 1/1 lulus. Uji beban smoke terisolasi pada satu instance mencatat 12 send paralel: total 128.2 ms, p50 95.9 ms, p95 126.8 ms. Ini baseline lokal, bukan target produksi. Frontend/API perlu konfigurasi `FRONTEND_URL` yang cocok dan deployment same-site dengan cookie access `SameSite=Lax`; koneksi ditolak jika origin hilang/tidak cocok. Cara koneksi dan contoh event dicatat di `docs/progress.txt`.

### Phase 6 — Messaging improvements (P1)

- [x] Reply, edit, soft delete/tombstone
- [x] Read receipt dan unread count
- [x] Typing indicator
- [x] Presence multi-device dan last seen
- [x] Testing update/read races, disconnect dan expiry

Kontrak implementasi Phase 6:

- `PATCH /conversations/:id/messages/:messageId` menerima `{ content }`. `DELETE` pada path yang sama mengembalikan tombstone dan dapat diulang. Resource di luar izin pemanggil mengembalikan 404; edit pesan yang sudah dihapus mengembalikan 409. Tombstone tetap muncul pada posisi sequence semula dengan `content: null`. Objek `replyTo` berisi `id`, `senderId`, dan `deletedAt` dari target.
- `POST /conversations/:id/read` menerima `{ sequence: "42" }`. Sequence harus merujuk pesan di conversation tersebut. Request yang lebih lama mengembalikan pointer terkini. List/detail conversation mengembalikan `readPointers: [{ userId, sequence }]` dan `unreadCount` untuk pemanggil. Pesan sendiri dan tombstone dikecualikan dari hitungan.
- `typing:start` dan `typing:stop` memerlukan join conversation room terlebih dahulu. Event `typing:updated` diterima lawan chat yang sedang join.
- Mutation pesan melalui socket memakai batas gabungan 30 send/edit/delete per user per menit. Typing memiliki batas terpisah 120 event per user per menit.

Verifikasi 8 Desember 2026: 31/31 HTTP/WebSocket E2E dan 30/30 unit test lulus. Build, typecheck, startup smoke (1/1), Prisma validate, serta deploy/status migration pada PostgreSQL dan Redis terisolasi lulus. E2E mencakup edit/delete yang bersamaan, retry atas row lama dan tombstone, read pointer paralel, otorisasi, disconnect multi-device, dan snapshot presence setelah lease kedaluwarsa. Lint default lulus untuk file Phase 6. Lint seluruh API lulus dengan override `endOfLine: auto` karena file lama di checkout Windows memakai CRLF.

### Phase 7 — Group chat (P1)

- [x] Create/update group, role ADMIN/MEMBER
- [x] Add/remove members, leave, dan promosi otomatis admin pengganti
- [x] Tentukan visibility history saat join/rejoin
- [x] Membership revocation pada sockets dan service
- [x] Test role, concurrency, read receipts dan permission boundary
- [x] Endpoint avatar grup dengan otorisasi admin dan cleanup asset

Group menerima sampai 100 anggota aktif. Nama 1–100 karakter setelah trim. `POST /conversations/group` menerima `{ name, memberIds }`, dan pembuat menjadi ADMIN. Grup dapat memiliki beberapa ADMIN. ADMIN dapat mengubah nama, menambah akun terverifikasi, mengeluarkan anggota, serta mengubah role menjadi ADMIN atau MEMBER. MEMBER dapat membaca info dan memakai chat. Semua anggota aktif dapat keluar. Penambahan anggota aktif, pengeluaran anggota yang sudah tidak aktif, dan pengaturan role ke nilai yang sama mengembalikan `changed: false`.

Detail/list grup menyertakan profil publik setiap anggota (`id`, `name`, `username`, `avatar`, `role`) dan avatar grup (`avatar`, null bila belum diunggah). Contact Info memakai data publik ini. Aksi Message memakai `POST /conversations/direct` dengan `recipientId` dan memakai ulang percakapan yang sudah tersedia. `PATCH /conversations/:id/avatar` menggunakan upload gambar publik Cloudinary existing, dengan batas 2 MiB serta validasi format dan isi file yang sama seperti avatar profil. Hanya ADMIN aktif yang boleh mengganti avatar. API memeriksa role sebelum upload dan memeriksanya lagi sesudah upload di bawah row lock sebelum transaksi mengaktifkan asset, memperbarui URL/asset ID dan menandai asset lama untuk cleanup. Perubahan yang commit memancarkan `group:updated` kepada seluruh anggota aktif. Access denied, membership revoke saat upload, dan file invalid tidak mengubah avatar yang tersimpan.

Grup dengan anggota aktif harus memiliki minimal satu ADMIN. Menurunkan role admin terakhir menghasilkan HTTP 409. Saat admin terakhir keluar, anggota aktif dengan `joinedAt` terlama dipromosikan dalam transaksi yang sama. Jika waktu sama, gunakan ID membership sebagai penentu. Grup kosong boleh tanpa admin. Mutasi memegang lock row percakapan sebelum membaca izin atau mengubah membership. Setelah commit, `group:updated` memicu refetch bagi anggota aktif termasuk admin baru. Akun yang keluar atau dikeluarkan menerima `group:membership-revoked`.

Migrasi `20261210120600_group_admin_roles` memetakan peran pembuat lama ke ADMIN, menghapus batas unik admin lama, dan memakai kolom membership existing. Grup lama yang masih beranggota tanpa admin diperbaiki dengan aturan pemilihan yang sama. Jalankan migrasi dengan instance API versi lama dihentikan sebelum versi baru dijalankan.

Setiap join atau rejoin mencatat `joinedAfterSequence` dari sequence saat itu. Anggota hanya melihat pesan dengan sequence lebih tinggi selama keanggotaan aktif, termasuk pada history, catch-up, preview, cursor daftar, read receipt, dan hitungan unread. REST dan Socket.IO menyembunyikan referensi reply yang berada di luar akses penerima. Detail/list GROUP mengembalikan `myRole`, role setiap peserta, dan `joinedAfterSequence`. Saat menerima `group:membership-revoked`, client harus menghapus data group dari cache lokal. Setelah ditambahkan kembali, lakukan fetch ulang dan join room baru. Presence tetap dibatasi pada percakapan DIRECT.

Integrasi FE Phase 5 menambahkan `membershipJoinedAt` pada respons detail/list GROUP. Nilai ISO timestamp ini berasal dari `joinedAt` milik akun pemanggil. Client menggunakannya untuk memulai ulang thread setelah reconnect jika periode keanggotaan berubah dengan `joinedAfterSequence` yang sama. Perubahan ini memakai kolom yang sudah tersedia.

**Verifikasi 10 Desember 2026.** Pada PostgreSQL dan Redis terisolasi, 43/43 E2E HTTP/WebSocket, 31/31 unit test, lint, typecheck, build, Prisma validate, deploy/status 14 migrasi, dan startup smoke 1/1 lulus. E2E mencakup demosi, pengeluaran anggota, dan aksi keluar yang berjalan bersamaan, promosi admin, pencabutan pada dua socket dan lintas instance, serta regresi DIRECT dan real-time. Uji upgrade data lama memverifikasi konversi peran pembuat aktif dan nonaktif, perbaikan grup tanpa admin, serta data keanggotaan, riwayat, batas baca, dan status arsip yang utuh. Lint API memakai `endOfLine: auto` untuk checkout Windows.

**Group avatar dan Contact Info, 10 Desember 2026.** Migration `20261210130800_group_avatar` menambahkan URL dan relasi asset avatar grup. Build, typecheck, 34/34 unit test, deploy 15 migrasi pada PostgreSQL uji, dan 43/43 E2E API pada PostgreSQL dan Redis terisolasi lulus. E2E menggunakan Cloudinary simulasi untuk memverifikasi otorisasi upload, validasi file, penggantian asset, dan event Socket.IO. E2E chat langsung juga memverifikasi pemakaian ulang ID dan mempertahankan bentuk profil peserta DIRECT. Migrasi group-admin dan group-avatar sudah tercatat diterapkan pada database development lokal `chatly`. Upload ke Cloudinary asli masih menunggu verifikasi.

### Phase 8 — Advanced backend (P2)

- [x] Integrasi Cloudinary untuk avatar dan attachment gambar
- [x] Validasi gambar, kontrol akses, dan cleanup aset yatim
- [x] Pencarian pesan teks
- [x] Inbox notifikasi, BullMQ queue dan worker
- [x] Redis Socket.IO adapter dan verifikasi dua instance API
- [x] Uji backup/restore PostgreSQL lokal dan catatan deployment
- [] Smoke test Cloudinary development, pemulihan aset, dan verifikasi operasional di staging

**Kontrak media.** Kirim `multipart/form-data` dengan field `file` ke `PATCH /users/me/avatar` untuk avatar profil atau `PATCH /conversations/:id/avatar` untuk avatar grup. Keduanya memakai asset Cloudinary publik dan batas avatar 2 MiB. Gunakan `POST /conversations/:id/attachments` untuk mengunggah dan mengirim satu pesan `IMAGE` dalam satu request. Sertakan `clientMessageId` dan, jika perlu, `replyToId`. Request baru mengembalikan 201, retry identik 200, dan ID yang sama dengan payload berbeda 409. Pesan gambar tidak dapat diedit dan dapat dihapus menjadi tombstone. Gambar JPEG, PNG, dan WebP statis diproses ulang sebagai WebP tanpa metadata asal. Batas awal 5 MiB untuk chat. Konfigurasi dapat menurunkan batas tersebut. Video dan file umum berada di luar milestone gambar ini.

Avatar menggunakan URL publik. Attachment menyimpan ID aset dan metadata di PostgreSQL, sedangkan response dan event chat hanya menyertakan path baca API. Backend mengambil aset Cloudinary bertipe `authenticated` dan memeriksa akses sebelum serta sesudah mengambil gambar. Gambar tidak boleh disimpan di cache bersama. Aset upload sementara kedaluwarsa setelah satu jam. Worker cleanup juga menghapus avatar yang diganti dan aset dari pesan yang dihapus. Kegagalan cleanup akan dicoba lagi.

Contact Info mengambil foto atau tautan melalui `GET /conversations/direct/:recipientId/shared?kind=photos|links`. Endpoint memakai pasangan akun pemanggil dan kontak untuk mencari chat langsung yang sudah ada. Hasil berisi cursor sequence eksklusif dan metadata minimum, dengan maksimum 30 pesan per halaman. Pesan yang dihapus, disembunyikan, atau berada sebelum batas riwayat akun dikecualikan. Foto hanya menyertakan ID attachment aktif untuk dibaca lewat endpoint privat. Tautan HTTP(S) dinormalisasi tanpa melakukan fetch ke situs tujuan.

E2E API lulus 43/43 pada PostgreSQL dan Redis terisolasi. Pengujian media mencakup isolasi grup dan akun, paginasi tautan, foto yang disembunyikan, dan riwayat yang dibersihkan per akun. Cloudinary menggunakan simulasi.

Untuk key produksi, gunakan role API key `Media Library User` dan akses yang dibatasi pada folder avatar dan gambar chat. Folder role bawaan `Manager` mendukung pembuatan, pembacaan, dan penghapusan aset dan di-assign ke API key lewat Admin API. Pada mode `dynamic` (default), backend mengirim `asset_folder` saat upload. Untuk product environment legacy Fixed Folders, gunakan `CLOUDINARY_FOLDER_MODE=fixed`.

**Search dan notifikasi.** Pencarian memakai substring literal case-insensitive, dengan `q` minimal tiga karakter serta cursor `before`. Hasil hanya mencakup pesan `TEXT` yang terlihat dan belum dihapus. Akun migration PostgreSQL perlu izin mengaktifkan `pg_trgm` atau extension harus disiapkan oleh admin. Notifikasi memakai inbox aplikasi dan menyimpan ID tanpa isi pesan. Pesan dan penanda pekerjaan disimpan dalam transaksi yang sama. BullMQ mencoba ulang pekerjaan dengan ID yang sama, dan keanggotaan/visibilitas diperiksa kembali ketika inbox dibuka.

**Checklist staging.** Terapkan migration sebelum menjalankan API baru. Mulai dari satu instance dan uji upload avatar, upload/read gambar grup, pencabutan akses saat member keluar, serta cleanup pada Cloudinary development memakai secret yang sudah dirotasi. Untuk beberapa instance, set `CHAT_REDIS_ADAPTER_ENABLED=true` di semua node. Gunakan prefix Redis yang sama dalam satu deployment dan berbeda antar environment, Redis privat, serta WebSocket upgrade di load balancer. Aktifkan sticky session bila client masih mengizinkan long polling. Saat Pub/Sub terganggu, client perlu reconnect dan resync dari PostgreSQL.

Gunakan `/health/live` dan `/health/ready` untuk probe. Pantau HTTP 5xx, latensi upload dan fetch media, backlog notifikasi, kegagalan cleanup, dan koneksi Redis. Jadwalkan backup PostgreSQL dan uji restore ke DB terpisah. Verifikasi pemulihan aset Cloudinary secara terpisah karena backup PostgreSQL hanya mencakup metadata. Selesaikan uji trafik dan alerting di staging sebelum mengaktifkan deployment produksi.

**Verifikasi lokal.** 36/36 E2E HTTP/WebSocket dan 30/30 unit test lulus. Layanan Cloudinary dimock. Pengujian memakai PostgreSQL dan Redis terisolasi dan mencakup relay pesan/typing, pencabutan anggota serta logout pada dua instance. Backup dan restore PostgreSQL mengembalikan jumlah pesan, attachment, notifikasi, dan migration yang sama. Smoke test Cloudinary asli dan pengujian load balancer staging belum dijalankan.

Tidak ada persentase progress otomatis: bobot fitur tidak sama. Status baru harus ditentukan berdasarkan inspeksi repository dan pengujian. Fitur P1/P2 bukan penghalang untuk menyelesaikan P0.

## 15. Testing plan

Gunakan unit tests untuk business logic murni; integration tests dengan PostgreSQL/Redis test yang terisolasi untuk transaksi, constraints, dan race condition; HTTP E2E dengan Supertest; WebSocket E2E dengan socket.io-client. Mock layanan email/storage/notifikasi. Jangan memakai database production atau mengirim email sungguhan dari automated tests. Untuk expiry, gunakan konfigurasi test pendek atau manipulasi state fixture secara terkontrol; hindari wait yang panjang. Untuk concurrency test, jalankan Promise.all dan periksa jumlah row aktual, bukan hanya HTTP status.

| ID  | Skenario                                                         | Expected result                                                | Aktual |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------- | ------ |
| T01 | GET profil tanpa token                                           | 401                                                            | E2E lulus: 401 |
| T02 | Search pengguna dengan username valid                            | Hasil terbatas dan field publik (id/name/username/avatar)      | Unit dan E2E lulus |
| T03 | Search terlalu pendek / limit invalid                            | 400                                                            | Unit DTO lulus |
| T04 | Search exclude self dan akun ineligible                          | Tidak muncul                                                   | Unit filter dan E2E exclude-self lulus |
| T05 | Update nama sendiri                                              | 200; DB updated                                                | Unit dan E2E lulus |
| T06 | Update email/password via profile DTO                            | Ditolak atau field dilarang sesuai validation policy           | Unit DTO dan E2E extra-field lulus: 400 |
| T07 | Create DIRECT valid                                              | Satu conversation, dua members                                 | E2E lulus; row conversation dan 2 member diperiksa |
| T08 | Create DIRECT dengan diri sendiri                                | 400; tidak ada row baru                                        | E2E lulus: 400 |
| T09 | Create DIRECT recipient invalid                                  | 404                                                            | E2E lulus: 404 |
| T10 | Dua request create DIRECT paralel, termasuk urutan user terbalik | ID sama; satu conversation dan dua members                     | E2E Promise.all lulus; satu ID dan 2 member |
| T11 | List conversation user A                                         | Hanya milik A                                                  | E2E lulus |
| T12 | Nonmember membuka conversation atau history                      | 404; tidak ada data                                            | E2E lulus: keduanya 404 |
| T13 | Send message valid                                               | Pesan persisten; sequence meningkat; ACK sukses setelah commit | HTTP dan WebSocket E2E lulus; row/sequence diperiksa |
| T14 | Content kosong/terlalu panjang                                   | Validation error; tidak ada pesan baru                         | HTTP dan WebSocket E2E lulus: 400/INVALID_PAYLOAD |
| T15 | Client mencoba spoof senderId                                    | Ditolak atau diabaikan aman; sender dari auth                  | WebSocket E2E lulus: INVALID_PAYLOAD; tidak ada row |
| T16 | Retry clientMessageId sama, payload sama                         | ID pesan sama; hanya satu row                                  | HTTP dan WebSocket E2E lulus |
| T17 | Retry clientMessageId sama, payload berbeda                      | Conflict                                                       | E2E lulus: 409 MESSAGE_IDEMPOTENCY_CONFLICT |
| T18 | Dua send bersamaan dengan ID sama                                | Satu row; ACK konsisten                                        | E2E Promise.all lulus; status 200/201, satu row |
| T19 | Banyak send bersamaan dengan ID berbeda                          | Sequence unik; semua pesan sukses tersimpan tepat satu kali    | E2E 12 send paralel lulus; sequence 1..12 unik |
| T20 | Cursor history dengan pesan baru masuk                           | Tidak ada duplikasi/gap akibat paging ke pesan lama            | E2E paging descending dan catch-up ascending lulus |
| T21 | Handshake tanpa token / token invalid                            | Ditolak                                                        | WebSocket E2E lulus; missing dan invalid token ditolak |
| T22 | Join room milik user lain                                        | Error; tidak join atau menerima data                           | WebSocket E2E lulus: CONVERSATION_NOT_FOUND |
| T23 | A mengirim ke B online                                           | B menerima event; nonmember C tidak menerima                   | WebSocket E2E lulus; row commit diperiksa sebelum event |
| T24 | B offline saat A mengirim                                        | Pesan tetap persisten; B fetch saat reconnect                  | WebSocket/HTTP E2E lulus; catch-up menemukan pesan |
| T25 | ACK hilang, sender retry                                         | Tidak ada pesan duplikat                                       | WebSocket E2E lulus; ACK identik dan satu row |
| T26 | DB gagal saat send                                               | Error ACK; tidak broadcast sukses                              | E2E fault injection lulus: CHAT_UNAVAILABLE, row/event nol |
| T27 | Broadcast gagal setelah commit                                   | Pesan tetap bisa diambil saat resync                           | E2E fault injection lulus; ACK commit dan resync berhasil |
| T28 | Access token socket kedaluwarsa                                  | Tidak dapat lanjut tanpa reauth/reconnect valid                | WebSocket E2E lulus; socket diputus server |
| T29 | Revoked session mencoba chat                                     | Ditolak sesuai kebijakan revocation yang ditetapkan            | WebSocket E2E lulus; logout memutus semua socket sesi |
| T30 | Spam event / payload oversized                                   | Rate limit / rejection; server stabil                          | WebSocket E2E lulus: oversized ditolak dan quota menghasilkan RATE_LIMITED |
| T31 | Restart backend                                                  | Pesan tersimpan tetap tersedia                                 | E2E lulus; instance Nest baru membaca row yang sama |
| T32 | Dua perangkat user B terhubung                                   | Keduanya dapat menerima event yang relevan                     | WebSocket E2E lulus; dua socket user menerima event |
| T33 | P1: edit/delete pesan orang lain                                 | Ditolak; DB tidak berubah                                      | E2E otorisasi edit lulus; delete memakai pemeriksaan pemilik yang sama |
| T34 | P1: read pointer mundur atau sequence tidak valid                | Tidak memundurkan pointer; input invalid ditolak               | E2E lulus |
| T35 | P1: disconnect satu dari dua socket                              | User tetap online selama socket lain aktif                     | E2E lulus |
| T36 | P1: member group dikeluarkan                                     | Tidak dapat read/send/receive event baru                       | E2E lulus pada dua socket, termasuk race join/send |
| T37 | P2: attachment nonmember/invalid file                            | Ditolak; tidak bocor akses file                                | E2E lulus: 404/415/413 dan reauthorization read |
| T38 | P2: dua backend instances                                        | Broadcast lintas instance berfungsi; auth tetap diterapkan     | E2E lulus dengan Redis adapter pada dua instance |
| T39 | Perubahan role, pengeluaran, dan aksi keluar yang berjalan bersamaan | Grup aktif tetap memiliki admin, promosi pengganti terjadi dalam satu transaksi | E2E lulus untuk demosi ganda, pengeluaran antaradmin, dan aksi keluar paralel |
| T40 | Upload avatar grup, otorisasi, replacement dan asset cleanup     | Hanya ADMIN aktif dapat mengganti avatar; perubahan asset/event atomik | 3 unit test avatar lulus; skenario API E2E Cloudinary-mock ditambahkan, belum dijalankan |

Catat actual response, jumlah row, log yang sudah disanitasi, dan hasil test command. Expected result tidak boleh diperlakukan sebagai hasil aktual.

Verifikasi lokal 8 Desember 2026 menggunakan PostgreSQL `chatly_test` dan Redis DB 15 yang terisolasi: migration deploy 10/10 berhasil; unit 30/30 lulus; full HTTP/WebSocket E2E 37/37 lulus; build dan lint file E2E lulus. Suite mencakup fault injection DB/broadcast, offline resync, restart instance, invalid token, payload oversized, concurrency, row count, dan sequence aktual. Baseline 12 send WebSocket paralel pada run final mencatat total 507,7 ms, p50 297,6 ms, dan p95 506,7 ms. Redis test mengeluarkan peringatan bahwa eviction policy lokal `allkeys-lru`, bukan `noeviction`; konfigurasi staging tetap perlu diverifikasi.

## 16. Definition of Done

Sebuah fitur dianggap selesai apabila:

- Implementasi terdapat di repository dan acceptance criteria terpenuhi.
- Lint, typecheck/build, migration validation (bila relevan), serta test terkait berhasil.
- Auth dan fitur sebelumnya tidak mengalami regression.
- Validasi, authorization, error handling, dan data privacy diuji.
- Operasi concurrency dan retry yang relevan telah diuji secara nyata.
- Swagger/kontrak event dan `.env.example` diperbarui bila ada perubahan.
- Checklist PRD dan hasil test aktual dicatat; technical debt yang masih tersisa disebutkan.

P0 release gate: dua user terautentikasi dapat menemukan satu sama lain, membuat satu private conversation, mengirim/menerima pesan real-time, mengambil riwayat, dan memulihkan pesan setelah reconnect. Nonmember tidak boleh mengakses data chat. Release gate ini bukan pengganti security review atau deployment readiness untuk public production.

### Verifikasi lokal 8 Desember 2026

- `pnpm test --runInBand` lulus 30/30. Build, typecheck, dan lint backend berhasil. `prisma validate` berhasil dan `prisma migrate deploy` menerapkan 10/10 migrasi ke PostgreSQL test kosong. `pnpm test:startup` lulus 1/1 dengan `GET /health/ready` mengembalikan HTTP 200 dari hasil build.
- Skenario E2E `passes the P0 release gate from mutual discovery to reconnect and resync` memverifikasi pencarian timbal balik, pemakaian ulang ID DIRECT dari arah sebaliknya, pengiriman dan penerimaan via Socket.IO, riwayat HTTP, dan catch-up setelah reconnect. Nonmember ditolak saat join dan mendapat HTTP 404 untuk riwayat. PostgreSQL menyimpan tepat dua pesan untuk skenario ini.
- `pnpm test:e2e` lulus 38/38 dengan PostgreSQL dan Redis test terisolasi. Suite menjalankan regresi auth, otorisasi, validasi, konkurensi, idempotency, dan privasi sesuai cakupan aktual di bagian 15. Kuota registrasi, login, dan handshake untuk IP loopback direset antar-skenario karena semua klien test berbagi IP.
- `/docs-json` diperiksa untuk endpoint pencarian user, pembuatan DIRECT, dan riwayat pesan. Kontrak Socket.IO dicatat di bagian 8. Test memakai `AUTH_E2E_DATABASE_URL` dan `AUTH_E2E_REDIS_URL` yang sudah didukung suite.
- Verifikasi staging masih terbuka untuk Cloudinary development, pemulihan aset, dan load balancer WebSocket. Security review dan kesiapan deployment publik tetap dicatat terpisah.

## 17. Referensi teknis

- NestJS Modules: https://docs.nestjs.com/modules
- NestJS WebSocket Gateways: https://docs.nestjs.com/websockets/gateways
- NestJS WebSocket Guards: https://docs.nestjs.com/websockets/guards
- NestJS Testing: https://docs.nestjs.com/fundamentals/testing
- NestJS Rate Limiting: https://docs.nestjs.com/security/rate-limiting
- Prisma: https://www.prisma.io/docs
- Socket.IO: https://socket.io/docs/v4/
- Socket.IO Rooms: https://socket.io/docs/v4/rooms/
- Socket.IO Delivery Guarantees: https://socket.io/docs/v4/delivery-guarantees/
- Socket.IO Redis Adapter: https://socket.io/docs/v4/redis-adapter/
- Redis: https://redis.io/docs/latest/
- BullMQ: https://docs.bullmq.io/
- OWASP WebSocket Security Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html

---

**Checkpoint:** Backend Phase 8 tersedia. Database development lokal sudah menerapkan 15 migration; verifikasi E2E terisolasi terbaru, Cloudinary development, recovery asset dan staging tetap terbuka.
