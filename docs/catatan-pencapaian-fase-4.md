# Catatan Pencapaian Fase 4 (Siap Produksi & Portal Orang Tua) — Pondok TRX

Dokumen ini merangkum seluruh fitur, penyempurnaan sistem, konfigurasi produksi, serta daftar berkas yang telah diselesaikan dan diverifikasi pada **Fase 4** (Commit Keempat) untuk proyek **Pondok TRX**.

---

## 1. Apa yang Sudah Diselesaikan di Fase 4

Pada Fase 4, sistem melampaui tahap pilot lokal menjadi aplikasi siap pakai untuk operasional harian pondok, pemantauan orang tua/wali santri secara mandiri, pelaporan yayasan, serta penyimpanan persisten lintas-restart.

### A. Persistensi Data PostgreSQL Lintas-Restart
- **Berkas terkait:**
  - `packages/db/migrations/0006_fase4_portal_ortu_persistensi.sql`
  - `packages/db/src/schema/index.ts`
  - `packages/db/src/store.ts`
  - `packages/db/src/pgPersistence.ts`
  - `apps/api-core/src/app.ts`, `apps/api-core/src/server.ts`
- **Fungsi utama:**
  - Menambahkan tabel `pondok_runtime_state` untuk menyimpan snapshot transaksi, ledger (`BigInt`), akun pengguna, antrean WA, serta dompet kegiatan ke PostgreSQL menggunakan kueri terparameterisasi dan transaksi (`BEGIN ... COMMIT`).
  - Saat server dinyalakan dan `DATABASE_URL` terisi, state langsung dipulihkan (*hydrate*) dari PostgreSQL; setiap request mutasi (`POST`/`PATCH`/`PUT`/`DELETE`) dan saat server dimatikan otomatis melakukan penyimpanan ulang (*write-through* & *flush*).
  - Jika `DATABASE_URL` belum diisi (misalnya saat uji coba cepat/lokal), sistem tetap berjalan lancar dalam mode *in-memory* dan statusnya terlihat jelas pada `/api/health/db`.

### B. Portal Orang Tua / Wali Santri (`WALI_SANTRI` & Rute `/ortu`)
- **Berkas terkait:**
  - `packages/shared/src/index.ts`
  - `apps/api-core/src/modules/guardian.routes.ts`
  - `apps/api-core/src/modules/auth.routes.ts`
  - `apps/api-core/src/modules/master.routes.ts`
  - `apps/web/src/components/GuardianPortalPanel.tsx`
  - `apps/web/src/components/UsersPanel.tsx`
  - `apps/web/src/App.tsx`
- **Fungsi utama:**
  - **Peran khusus `WALI_SANTRI`:** Admin Keuangan dapat membuat akun untuk orang tua dan menautkannya ke data wali pada tab **9. Pengguna & RBAC** (`guardianId`). Saat wali login, tampilan langsung mengarah ke halaman khusus **Portal Orang Tua** tanpa menampilkan tab internal staf/kasir.
  - **Akun uji coba bawaan (Data Pilot):** Tersedia akun **`wali.hendra`** (password: **`PilotPondok2026!`**) yang terhubung ke data Ahmad Zaki (`wal_2026001`). Admin Keuangan & Pimpinan juga dapat meninjau portal ini kapan saja melalui tab **Portal Wali** atau tombol **Buka `/ortu`**.
  - **Fitur untuk Orang Tua:**
    1. Melihat **saldo dompet anak**, **sisa limit jajan harian**, riwayat jajan di UMKM, riwayat top-up, dan status pembayaran **Dompet Kegiatan**.
    2. Mengajukan **Top-Up Transfer Virtual Account** (`POST /api/guardian/topup-transfer`) lengkap dengan nomor VA santri dan kode unik 3 digit. Selama `PAYMENT_SIMULATOR_ENABLED` aktif, tersedia tombol simulasi pembayaran lunas (`POST /api/guardian/topup-transfer/:id/simulate-paid`) untuk pengujian.
    3. Mengatur **Batas Jajan Harian** anak secara mandiri dalam rentang kebijakan pondok (`Rp 5.000` s.d. `Rp 500.000`).
    4. **Bekukan / Aktifkan Kartu & Biometrik Sementara** jika kartu tertinggal atau hilang (`POST /api/guardian/students/:studentId/toggle-biometric-lock`), disertai notifikasi WhatsApp otomatis ke wali dan tetap mengizinkan penggunaan PIN sebagai cadangan terkontrol.
  - **Isolasi Data Antar-Wali:** Setiap akses ke data anak, top-up VA, batas harian, dan penguncian kartu divalidasi di server agar wali hanya dapat mengakses santri yang tertaut dengan `guardianId` miliknya.

### C. Koneksi WhatsApp Gateway & Rekap Pengeluaran Harian
- **Berkas terkait:**
  - `apps/api-core/src/modules/phase3.routes.ts`
  - `apps/web/src/components/KegiatanWaPanel.tsx`
- **Fungsi utama:**
  - Menambahkan tombol **Buat Rekap Harian WA** (`POST /api/notifications/whatsapp/daily-recap`) di tab **7. Kegiatan & WA**. Fitur ini idempoten per hari WIB (`REKAP_HARIAN_YYYY-MM-DD`) sehingga pemanggilan berulang di hari yang sama tidak mengirim pesan ganda.
  - Pengiriman antrean (`POST /api/notifications/whatsapp/process`) mendukung dua mode:
    1. **Mode Simulasi Lokal** jika `WA_GATEWAY_WEBHOOK_URL` kosong.
    2. **Mode Gateway Eksternal** jika `WA_GATEWAY_WEBHOOK_URL` diisi, dengan validasi alamat webhook di sisi server agar hanya menggunakan skema `http`/`https` ke host eksternal yang sah.

### D. Penyimpanan Foto Santri Opsional ke Disk
- **Berkas terkait:**
  - `.env.example` (`PHOTO_STORAGE_MODE=`)
  - `packages/shared/src/index.ts`
  - `apps/api-core/src/modules/master.routes.ts`
- **Fungsi utama:**
  - Mendukung variabel `PHOTO_STORAGE_MODE=disk` untuk menyimpan unggahan foto santri sebagai berkas terpisah di folder `uploads/photos/` dengan pengamanan batas direktori dan disajikan melalui `GET /api/media/photos/:filename`.
  - Jika `PHOTO_STORAGE_MODE` tidak diatur ke `disk`, sistem tetap memakai mode *inline* standar agar mudah diuji tanpa konfigurasi tambahan.

### E. Laporan Keuangan Yayasan, Ekspor Pembukuan & Kesiapan Produksi
- **Berkas terkait:**
  - `apps/api-core/src/modules/report.routes.ts`
  - `apps/web/src/components/ReportsPanel.tsx`
  - `apps/web/src/App.tsx`
- **Fungsi utama:**
  - Tab baru **11. Laporan & Yayasan** (`GET /api/reports/financial`) untuk Admin Keuangan, Staf Keuangan, dan Pimpinan menampilkan:
    - Status keseimbangan **Golden Rule** (Total Kewajiban vs Total Aset).
    - **Neraca Saldo (*Trial Balance*)** per jenis akun ledger.
    - **Arus Dana Kas Tunai Loket vs Rekening Bank** (top-up masuk, pencairan UMKM, dan penarikan kegiatan).
    - **Rekap Omzet & Sisa Hak per UMKM** serta **Rekap Dompet Kegiatan**.
    - **Daftar Periksa Kesiapan Produksi** (status PostgreSQL, simulator transfer VA, status 2FA TOTP, mode foto, dan WA Gateway).
  - Tersedia tombol **Ekspor Excel (.csv)** (format `;` UTF-8 siap buka di Microsoft Excel) serta tombol **Cetak PDF**.

### F. Perbaikan Tata Letak Kasir UMKM & Penyeragaman Judul
- **Berkas terkait:**
  - `apps/web/src/components/PosPanel.tsx`
  - `apps/web/src/components/AuthGate.tsx`
  - `apps/web/src/App.tsx`
- **Fungsi utama:**
  - Memperbaiki form **Tutup Shift / Rekap Hari Ini** di `PosPanel.tsx` menjadi tata letak 2 kolom berlabel rapi dengan tombol simpan selebar panel sehingga kolom nominal kas fisik dan catatan serah terima tidak terpotong.
  - Memperbarui judul halaman login dan header utama menjadi **Pondok TRX — Keuangan & Kantin Santri**.

---

## 2. Daftar Periksa Konfigurasi Saat Deployment Produksi

Saat memindahkan aplikasi dari mode pilot/lokal ke server produksi pondok:
1. **Jalankan Migrasi SQL Berurutan** pada PostgreSQL:
   - `0001` s.d. `0005` (skema inti, POS, biometrik, settlement, dompet kolektif)
   - `packages/db/migrations/0006_fase4_portal_ortu_persistensi.sql`
2. **Atur Variabel `.env` Produksi:**
   - `DATABASE_URL=` diisi string koneksi PostgreSQL aktif.
   - `ENABLE_TOTP_2FA=true` untuk mengaktifkan kembali autentikasi 2 langkah (Google Authenticator) pada Admin & Staf Keuangan.
   - `PAYMENT_SIMULATOR_ENABLED=false` untuk menonaktifkan tombol simulasi pembayaran VA.
   - `BANK_WEBHOOK_SECRET=` diisi kunci rahasia unik webhook bank/payment gateway.
   - `WA_GATEWAY_WEBHOOK_URL=` diisi endpoint HTTPS resmi penyedia WhatsApp Gateway.
   - `PHOTO_STORAGE_MODE=disk` bila ingin menyimpan foto santri di disk terpisah (`uploads/photos/`).
   - `BIOMETRIC_PEPPER=` dan `PIN_PEPPER=` diisi string acak panjang yang dirahasiakan.

---

## 3. Verifikasi & Pengujian Otomatis

Seluruh pemeriksaan pada akhir Fase 4 lulus tanpa error:
- **Typecheck (`npm run typecheck`):** Lulus (`0` error di seluruh workspace).
- **Unit & Integration Tests (`npm test`):** **4 file tes / 16 pengujian lulus 100%**, meliputi:
  - `packages/domain/src/ledger.test.ts` (8 tes)
  - `apps/api-core/src/modules/pos.test.ts` (2 tes)
  - `apps/api-core/src/modules/fase3.test.ts` (3 tes)
  - `apps/api-core/src/modules/fase4.test.ts` (3 tes: Portal Orang Tua & isolasi anak antar-wali, idempotensi WA Daily Recap + keseimbangan Financial Report, serta round-trip snapshot `BigInt` & `WALI_SANTRI`).
- **Build & Lint (`compile_applet` & `lint_applet`):** Build sukses dan lint `0` error.
- **Pemeriksaan Live Server:** Halaman `/`, `/ortu`, `/api/health`, dan `/api/health/db` merespons `200 OK`.

---

## 4. Daftar File Baru & Diubah pada Fase 4 (Panduan Sinkronisasi ke `C:\Users\Administrator\Documents\SIM-DM`)

- **Konfigurasi & Shared**
  - `.env.example`
  - `packages/shared/src/index.ts`
- **Database (`packages/db`)**
  - `packages/db/migrations/0006_fase4_portal_ortu_persistensi.sql`
  - `packages/db/src/schema/index.ts`
  - `packages/db/src/store.ts`
  - `packages/db/src/pgPersistence.ts`
  - `packages/db/src/index.ts`
- **Backend (`apps/api-core`)**
  - `apps/api-core/src/app.ts`
  - `apps/api-core/src/server.ts`
  - `apps/api-core/src/plugins/auth.ts`
  - `apps/api-core/src/modules/auth.routes.ts`
  - `apps/api-core/src/modules/master.routes.ts`
  - `apps/api-core/src/modules/phase3.routes.ts`
  - `apps/api-core/src/modules/guardian.routes.ts`
  - `apps/api-core/src/modules/report.routes.ts`
  - `apps/api-core/src/modules/fase4.test.ts`
- **Frontend (`apps/web`)**
  - `apps/web/src/api.ts`
  - `apps/web/src/App.tsx`
  - `apps/web/src/components/AuthGate.tsx`
  - `apps/web/src/components/GuardianPortalPanel.tsx`
  - `apps/web/src/components/ReportsPanel.tsx`
  - `apps/web/src/components/KegiatanWaPanel.tsx`
  - `apps/web/src/components/UsersPanel.tsx`
  - `apps/web/src/components/PosPanel.tsx`
- **Dokumentasi (`docs`)**
  - `docs/catatan-pencapaian-fase-4.md`
