# Catatan & Rancangan Pengembangan — Pondok TRX (Baseline Fase 1 → Fase Lanjutan)

Dokumen ini mencatat posisi fondasi sistem **Pondok TRX** yang sudah berhasil dibangun pada fase awal, serta daftar rencana pengembangan bertahap untuk tahap berikutnya.

---

## 1. Ringkasan Fondasi yang Sudah Berjalan (Fase Awal)

Sampai tahap ini, alur inti operasional sudah terpasang dan diuji di lingkungan simulasi/pilot:

- **Keamanan Akses & Peran (RBAC + 2FA TOTP + Audit Log)**
  - Pembagian peran: `ADMIN_KEUANGAN`, `STAF_KEUANGAN`, `WALI_KELAS` (Ustadz), `UMKM` (Kasir), `PIMPINAN`, dan `OPERATOR_TEKNIS`.
  - Wajib 2FA TOTP untuk akun keuangan/teknis, sesi cookie `HttpOnly`, perlindungan CSRF, penguncian akun saat salah password berulang, serta pencatatan Audit Log.
- **Data Master Santri, Foto, & Impor Massal**
  - Pengelolaan Tahun Ajaran, Kelas, Wali Murid, Santri, dan Unit UMKM.
  - Upload foto santri langsung (JPG/PNG/WebP terkompresi) maupun via URL di setiap baris data santri, lengkap dengan pencarian dan paginasi per 10 data.
  - Impor massal santri via **Upload File Excel (`.xlsx`) / `.csv`** maupun **Input CSV Manual**, beserta unduhan template.
- **Buku Besar Ganda (*Double-Entry Ledger*) & Top-Up Virtual Account**
  - Setiap perubahan saldo dicatat berpasangan (`DEBIT == KREDIT`) dan bersifat *append-only* (pembetulan wajib lewat *reversal* dua orang).
  - Nomor Virtual Account (VA) tetap per santri + simulasi webhook bank otomatis (`POST /api/webhooks/bank-va`), dengan opsi unggah mutasi manual sebagai cadangan.
- **Alur PIN 4-Digit Santri (Ustadz → Santri → Staf Keuangan)**
  - Santri maju satu per satu dan menginput PIN 4-digit pilihannya sendiri melalui layar aman di HP Ustadz (`WALI_KELAS`), dengan validasi anti-PIN lemah dan penyimpanan hash HMAC-SHA256.
  - Staf Keuangan / Admin berbeda memverifikasi dan mengaktifkan PIN, lalu Ustadz otomatis menerima notifikasi beserta daftar santri yang sudah aktif siap bertransaksi.
- **Kasir UMKM Terpisah (`/kasir` & `/layar-santri`)**
  - Kasir bekerja di `/kasir` (pencarian nama santri per kelas, kunci unit UMKM, kategori pembeli tunai non-santri lewat dropdown, void cepat ≤ 5 menit, dan preview layar pembeli *real-time*).
  - Layar pembeli `/layar-santri` terhubung ke komputer kasir memakai **PIN koneksi 6-digit** tanpa perlu login staf, dengan **Mode Komputer** dan **Mode iPad / Tablet**.

---

## 2. Rancangan Pengembangan Tahap Berikutnya

### 1. Integrasi Biometrik (Opsi Verifikasi Selain PIN 4-Digit)
- **Tujuan:** Mempercepat antrean di kantin/koperasi dan menjadi opsi bagi santri yang sering lupa PIN.
- **Opsi Metode:**
  - **Sidik Jari (USB Fingerprint Scanner)** di meja kasir komputer, atau
  - **Wajah / Kamera Tablet** pada rute `/layar-santri` (mode iPad/tablet), atau
  - **Kartu RFID/NFC Santri** sebagai opsi cadangan fisik bila sidik jari gagal terbaca (misal tangan basah/berdebu).
- **Rancangan Teknis:**
  - Tambah tabel/store `biometrik_santri` (`student_id`, `biometric_type`, `template_hash_or_ref`, `status`, `enrolled_by_user_id`, `verified_by_user_id`).
  - Pendaftaran (*enrollment*) dan penghapusan biometrik tetap memakai prinsip konfirmasi dua orang (Ustadz/Loket + Staf Keuangan).
  - Data mentah sidik jari/wajah **tidak disimpan langsung sebagai gambar mentah di transaksi**; gunakan template/token terverifikasi yang dipetakan ke `student_id`.
  - Di `/layar-santri` & `/kasir`, tampilkan tombol pilih metode: **Pakai PIN 4-Digit** atau **Scan Biometrik**. Bila biometrik gagal 2x, otomatis alihkan ke PIN 4-digit.

### 2. Fitur Cetak Struk ke Printer Struk Thermal (58mm / 80mm)
- **Tujuan:** Memberikan bukti fisik transaksi kasir (belanja santri maupun tunai non-santri) serta bukti top-up/loket.
- **Opsi Jalur Cetak (Bertahap):**
  1. **Jalur Standar Browser (`@media print`):** Template struk khusus lebar kertas thermal 58mm/80mm yang langsung tercetak via driver printer Windows/macOS.
  2. **Cetak Langsung Tanpa Dialog (WebUSB / WebSerial ESC/POS):** Untuk Chrome/Edge desktop agar kasir cukup klik **Bayar → Langsung Cetak** ke printer thermal USB/Bluetooth tanpa popup dialog print berulang.
  3. **Print Bridge Lokal (Opsional untuk iPad):** Aplikasi kecil di PC kasir jika kasir memakai tablet/iPad namun printer thermal hanya tercolok via USB/LAN.
- **Isi Minimum Struk:**
  - Nama Pondok & Nama Unit UMKM + No. Struk (`lastReceipt.receiptNo`)
  - Tanggal & Jam WIB
  - Nama Santri & Kelas (opsi tampil/sembunyikan sisa saldo demi privasi antrean)
  - Nominal Belanja & Status (`LUNAS` / `VOID`)
  - Catatan kaki: *"Pembatalan salah ketik maksimal 5 menit di kasir."*

### 3. Aktivasi Penuh Database PostgreSQL (Menggantikan Store RAM)
- **Tujuan:** Agar seluruh data santri, akun admin, saldo dompet, foto, transaksi, dan konfigurasi terminal tetap tersimpan permanen saat server/komputer dimatikan atau di-restart.
- **Langkah Teknis:**
  - Hubungkan seluruh modul route (`auth`, `master`, `topup`, `pin`, `pos`, `ledger`, `audit`) ke koneksi `pg` / Drizzle ORM memakai skema SQL yang sudah disiapkan (`packages/db/migrations/0001_init.sql` dan `0002_fase2_va_pin_pos.sql`).
  - Tambah migrasi SQL baru untuk kolom/tabel tambahan terbaru (`pos_terminals`, `pin_reset_requests.kind`, `pending_pin_hmac`, `notified_ack_by_requester`).
  - Gunakan transaksi database (`BEGIN ... COMMIT` + row lock `SELECT ... FOR UPDATE`) untuk setiap mutasi saldo agar aman dari transaksi bersamaan (*race condition*).

### 4. Integrasi Bank / Payment Gateway Sungguhan (Production Cutover)
- **Tujuan:** Menggantikan tombol simulator VA menjadi aliran transfer VA nyata dari wali santri di bank (BSI, BRI, Mandiri, atau agregator seperti Midtrans/Xendit).
- **Langkah Teknis:**
  - Set `PAYMENT_SIMULATOR_ENABLED=false` pada lingkungan produksi sehingga endpoint `/api/topups/simulate-va` nonaktif total.
  - Pasang *secret key* webhook bank/payment gateway resmi di `.env` dan verifikasi tanda tangan HMAC/signature resmi penyedia.
  - Tambah halaman/tugas rekonsiliasi otomatis harian untuk mencocokkan total mutasi rekening bank terhadap total `TOPUP` pada ledger pondok.

### 5. Notifikasi WhatsApp Otomatis ke Wali Santri
- **Tujuan:** Transparansi dan ketenangan wali murid tanpa harus mengecek ke pondok.
- **Pemicu Notifikasi:**
  - Dana transfer VA masuk & saldo bertambah.
  - Transaksi di atas ambang batas besar (`largeTransactionThresholdRupiah`).
  - Notifikasi saat PIN baru santri aktif atau dibekukan karena salah input 3x.
  - Ringkasan pengeluaran harian/mingguan santri (terjadwal sore/malam WIB).
- **Rancangan Teknis:** Buat antrean pesan (*outbox queue* dengan *retry* dan *rate limit*) agar gangguan API WhatsApp tidak memperlambat proses pembayaran di kasir.

### 6. Settlement / Pencairan Hak UMKM & Tutup Buku Harian Kasir
- **Tujuan:** Memastikan uang hasil jualan kantin/koperasi dicairkan secara resmi dari kas/bank pondok ke pengelola UMKM sesuai aturan (`HARIAN` / `MINGGUAN`).
- **Langkah Teknis:**
  - Tambah fitur **Pengajuan & Verifikasi Settlement UMKM**: memindahkan saldo dari `HAK_UMKM` (Debit) dan `KAS_PONDOK` / `REKENING_BANK` (Kredit), lengkap dengan berita acara & tanda tangan digital dua pihak (UMKM + Keuangan).
  - Tambah laporan **Tutup Shift / Tutup Hari Kasir**: rekap total belanja santri, total tunai non-santri, transaksi void, dan selisih kas fisik laci.

### 7. Pengelolaan Dompet Kolektif & Uang Muka Kegiatan Pondok
- **Tujuan:** Mengaktifkan akun `DOMPET_KOLEKTIF`, `UANG_MUKA_KEGIATAN`, dan `PENGELUARAN_KEGIATAN` yang jenisnya sudah disiapkan di ledger untuk kebutuhan iuran kelas, ekskul, atau rihlah/kegiatan santri.

### 8. Penyimpanan Foto Terpisah (Object Storage / Disk) & Keandalan Produksi
- **Tujuan:** Jika jumlah santri mencapai ribuan, penyimpanan foto tidak membebani ukuran baris database utama.
- **Langkah Teknis:**
  - Simpan file foto santri ke Object Storage (S3/MinIO) atau folder upload lokal di luar direktori publik dengan akses terkontrol, lalu simpan path/key-nya di database.
  - Jadwalkan backup otomatis database harian yang terenkripsi serta monitoring kesehatan server (`/api/health` dan `/api/health/db`).

### 9. Penyempurnaan Tampilan UI/UX Produksi
- **Tujuan:** Setelah seluruh alur kerja dan uji lapangan dengan wireframe hitam-putih dinyatakan cocok oleh pihak pondok, tingkatkan desain visual antarmuka agar nyaman digunakan sehari-hari di komputer kasir, tablet `/layar-santri`, dan HP Ustadz.

---

## 3. Urutan Prioritas yang Disarankan

1. **Prioritas Utama (Agar Siap Pakai Nyata di Pondok):**
   - Persistensi penuh **PostgreSQL** (poin 3) + **Cetak Struk Thermal** (poin 2) + **Settlement Hak UMKM** (poin 6).
2. **Prioritas Menengah (Efisiensi Antrean & Komunikasi Wali):**
   - **Integrasi Biometrik / Kartu NFC** (poin 1) + **Notifikasi WhatsApp Wali** (poin 5) + **Bank VA Sungguhan** (poin 4).
3. **Prioritas Lanjutan (Skala Besar & Pemolesan):**
   - **Dompet Kegiatan** (poin 7) + **Storage Foto Terpisah** (poin 8) + **UI/UX Visual Final** (poin 9).
