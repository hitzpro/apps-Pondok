# Catatan Pencapaian Fase 5 — Tahap 1 (Otomasi, Tagihan Pondok, Alumni & Kebijakan Dinamis) — Pondok TRX

Dokumen ini merupakan **checkpoint** resmi atas fitur-fitur prioritas **Fase 5 (Tahap Fungsional & Otomasi)** yang sudah selesai diimplementasikan dan diverifikasi untuk proyek **Pondok TRX**. Sesuai arahan, pemolesan desain UI/UX visual sengaja ditunda ke tahap akhir agar seluruh logika bisnis dan otomasi operasional pondok berjalan solid terlebih dahulu pada antarmuka wireframe hitam-putih yang bersih.

---

## 1. Apa yang Sudah Diselesaikan pada Tahap Ini

### A. Kebijakan Dinamis Pondok dari Web Admin (`/api/ops/policy`)
- **Berkas terkait:**
  - `packages/shared/src/index.ts` (`updateExtendedPolicySchema`)
  - `packages/db/src/store.ts` (`SystemPolicyRecord`)
  - `packages/domain/src/phase3.ts` (`approveUmkmSettlement`)
  - `apps/api-core/src/modules/ops.routes.ts`, `apps/api-core/src/modules/ledger.routes.ts`, `apps/api-core/src/modules/guardian.routes.ts`
  - `apps/web/src/components/OpsPhase5Panel.tsx`
- **Fungsi utama:**
  - Admin Keuangan & Pimpinan kini dapat mengubah aturan pondok langsung dari tab **12. Tagihan & Kebijakan**:
    - Identitas pondok (`pondokName`, `pondokAddress`)
    - Batas jajan harian default santri & batas atas pilihan wali (`guardianMaxDailyLimitRupiah`, hingga Rp 5.000.000 — langsung divalidasi dinamis di Portal Wali `/api/guardian/students/:studentId/daily-limit`)
    - Ambang *maker-checker* top-up & ambang transaksi besar
    - **Masa berlaku voucher ambil tunai UMKM** (`cashSettlementExpiryMinutes`, default 30 menit — langsung dibaca saat persetujuan settlement UMKM)
    - Pengaturan **jadwal rekap WA harian otomatis** (`autoDailyWaRecapEnabled` & `dailyWaRecapHourWib`)

### B. Manajemen Tagihan Rutin Pondok (SPP / Uang Makan / Asrama / Laundry)
- **Berkas terkait:**
  - `packages/db/migrations/0007_fase5_tagihan_alumni_kebijakan.sql` (tabel `tagihan_santri`)
  - `packages/db/src/store.ts` (`StudentBillRecord`, `studentBills`, akun sistem `acc_tagihan_pondok`)
  - `packages/domain/src/phase5.ts` (`createStudentBills`, `payStudentBill`)
  - `apps/api-core/src/modules/ops.routes.ts`, `apps/api-core/src/modules/guardian.routes.ts`
  - `apps/web/src/components/OpsPhase5Panel.tsx`, `apps/web/src/components/GuardianPortalPanel.tsx`
- **Fungsi utama:**
  - Staf/Admin Keuangan dapat menerbitkan tagihan massal untuk **seluruh santri aktif**, **per kelas**, atau **per santri tertentu** dengan nomor tagihan otomatis (`TAG-YYYYMMDD-...`), periode, dan jatuh tempo.
  - Pelunasan tagihan mendukung 3 jalur pembayaran yang tetap menjaga keseimbangan buku besar (*Golden Rule* selisih `Rp 0` melalui akun penampung `acc_tagihan_pondok`):
    1. **`DOMPET_SANTRI`** — dapat dibayar langsung oleh **Wali Santri dari Portal Orang Tua (`/ortu`)** maupun staf pondok (dengan isolasi kepemilikan anak `guardianId` yang ketat).
    2. **`TUNAI_LOKET`** — pencatatan pembayaran tunai langsung oleh wali di loket pondok (`acc_kas_pondok`).
    3. **`VA_TRANSFER`** — pencatatan pelunasan via transfer rekening bank pondok (`acc_bank_bsi`).
  - Mendukung pembatalan tagihan berstatus `BELUM_BAYAR` (`DIBATALKAN`) lengkap dengan jejak audit dan antrean notifikasi WA otomatis saat tagihan terbit maupun lunas.

### C. Kenaikan Kelas Massal & Kelulusan / Pengembalian Saldo Alumni
- **Berkas terkait:**
  - `packages/db/migrations/0007_fase5_tagihan_alumni_kebijakan.sql` (tabel `riwayat_kenaikan_kelas`)
  - `packages/domain/src/phase5.ts` (`promoteStudentsClass`, `graduateAndRefundStudent`)
  - `apps/api-core/src/modules/ops.routes.ts`
  - `apps/web/src/components/OpsPhase5Panel.tsx`
- **Fungsi utama:**
  - **Naik Kelas Massal (`POST /api/ops/promote-class`):** Memindahkan seluruh santri aktif dari satu kelas asal ke kelas tujuan dalam sekali klik tanpa input ulang data.
  - **Kelulusan / Mutasi Keluar + Refund Saldo (`POST /api/ops/graduate-student`):** Mengubah status santri menjadi `LULUS`, `KELUAR`, atau `PINDAH`, mengunci kartu RFID/biometrik aktifnya, serta mengembalikan sisa saldo dompet santri secara resmi melalui `KAS_PONDOK` atau `REKENING_BANK` (`REFUND_ALUMNI`) sehingga saldo santri bersih menjadi `Rp 0` dan *Golden Rule* tetap seimbang.

### D. Background Worker, Multi-Provider WA Gateway & Backup Snapshot JSON
- **Berkas terkait:**
  - `.env.example` (`DISABLE_BACKGROUND_WORKER`, `WA_GATEWAY_PROVIDER`, `WA_GATEWAY_API_KEY`)
  - `apps/api-core/src/waGateway.ts`
  - `apps/api-core/src/worker.ts`
  - `apps/api-core/src/app.ts` (hook `onReady` / `onClose`)
  - `apps/api-core/src/modules/phase3.routes.ts`, `apps/api-core/src/modules/ops.routes.ts`
  - `packages/domain/src/phase5.ts` (`queueDailyWaRecapBatch`)
  - `apps/web/src/components/OpsPhase5Panel.tsx`
- **Fungsi utama:**
  - **Background Worker berkala (setiap 60 detik di mode non-test):**
    1. Menyapu otomatis voucher ambil tunai UMKM yang melewati batas `cashSettlementExpiryMinutes` dan mengembalikan nominalnya ke saldo hak UMKM.
    2. Menjadwalkan rekap belanja harian WhatsApp secara otomatis & idempoten pada jam WIB yang ditetapkan di kebijakan pondok (`dailyWaRecapHourWib`).
    3. Mengirim dan mencoba ulang (*retry* maksimal 3 kali) antrean pesan WhatsApp saat `WA_GATEWAY_WEBHOOK_URL` aktif, lalu menyimpan state terbaru ke PostgreSQL bila aktif.
    4. Tersedia tombol eksekusi manual (**Jalankan Pemeliharaan Sekarang** & **Paksa Rekap WA Hari Ini**) dari panel **12. Tagihan & Kebijakan**.
  - **Adapter Multi-Provider WhatsApp (`waGateway.ts`):** Mendukung format payload **`generic`**, **`fonnte`**, **`wablas`**, dan **`meta`** (WhatsApp Cloud API) dengan verifikasi URL eksternal.
  - **Ekspor Backup JSON (`GET /api/ops/backup-snapshot`):** Admin/Operator dapat mengunduh cadangan lengkap state aplikasi (`pondok-trx-backup-YYYY-MM-DD.json`) kapan saja, dan snapshot versi 5 otomatis menyimpan & memulihkan `studentBills`, `workerState`, `acc_tagihan_pondok`, serta kebijakan `BigInt`.

---

## 2. Daftar Item Fase 5 yang Belum Dikerjakan (Antrean Tahap Berikutnya)

Sesuai prioritas yang disepakati, item berikut masih berada di daftar antrean selanjutnya:
1. **Upgrade Desain UI/UX Visual Produksi & PWA** (tata letak visual final, tema/logo pondok, tampilan ramah sentuhan mobile/tablet).
2. **Adapter Bank VA / Payment Gateway Resmi (SNAP BI / Midtrans / Xendit)** sesuai vendor yang dipilih pondok.
3. **Kueri SQL Relasional Penuh (`SELECT ... FOR UPDATE`)** untuk skala transaksi serentak yang sangat besar (saat ini persistensi snapshot `pondok_runtime_state` tetap dipakai karena aman dan stabil).
4. **Local Hardware Bridge** (pendamping scanner sidik jari USB SDK Windows & bridge printer thermal untuk iPad Safari).
5. **Object Storage Foto (S3/MinIO) & Paket Docker Compose + HTTPS Reverse Proxy** untuk server produksi akhir.

---

## 3. Verifikasi & Pengujian Otomatis

Seluruh pemeriksaan setelah implementasi Fase 5 Tahap 1 lulus dengan hasil bersih:
- **Typecheck (`npm run typecheck`):** Lulus (`0` error di seluruh workspace).
- **Unit & Integration Tests (`npm test`):** **5 file tes / 19 pengujian lulus 100%**, meliputi:
  - `packages/domain/src/ledger.test.ts` (8 tes)
  - `apps/api-core/src/modules/pos.test.ts` (2 tes)
  - `apps/api-core/src/modules/fase3.test.ts` (3 tes)
  - `apps/api-core/src/modules/fase4.test.ts` (3 tes)
  - `apps/api-core/src/modules/fase5.test.ts` (3 tes: kebijakan dinamis & expiry settlement worker, tagihan rutin & pembayaran wali/loket dengan Golden Rule = 0, kenaikan kelas + kelulusan/refund alumni + backup snapshot & round-trip hidrasi `BigInt`).
- **Build & Lint (`compile_applet` & `lint_applet`):** Build sukses dan lint `0` error.
- **Pemeriksaan Live Server:** `/`, `/ortu`, `/api/health`, dan `/api/health/db` merespons `200 OK`.

---

## 4. Daftar File Baru & Diubah pada Fase 5 Tahap 1 (Panduan Sinkronisasi ke `C:\Users\Administrator\Documents\SIM-DM`)

- **Konfigurasi & Shared**
  - `.env.example`
  - `packages/shared/src/index.ts`
- **Database (`packages/db`)**
  - `packages/db/migrations/0007_fase5_tagihan_alumni_kebijakan.sql` *(baru)*
  - `packages/db/src/store.ts`
- **Domain (`packages/domain`)**
  - `packages/domain/src/phase3.ts`
  - `packages/domain/src/phase5.ts` *(baru)*
  - `packages/domain/src/index.ts`
- **Backend (`apps/api-core`)**
  - `apps/api-core/src/app.ts`
  - `apps/api-core/src/waGateway.ts` *(baru)*
  - `apps/api-core/src/worker.ts` *(baru)*
  - `apps/api-core/src/modules/ops.routes.ts` *(baru)*
  - `apps/api-core/src/modules/ledger.routes.ts`
  - `apps/api-core/src/modules/guardian.routes.ts`
  - `apps/api-core/src/modules/phase3.routes.ts`
  - `apps/api-core/src/modules/fase4.test.ts`
  - `apps/api-core/src/modules/fase5.test.ts` *(baru)*
- **Frontend (`apps/web`)**
  - `apps/web/src/App.tsx`
  - `apps/web/src/components/OpsPhase5Panel.tsx` *(baru)*
  - `apps/web/src/components/GuardianPortalPanel.tsx`
- **Dokumentasi (`docs`)**
  - `docs/catatan-pencapaian-fase-5.md` *(baru — dokumen ini)*
