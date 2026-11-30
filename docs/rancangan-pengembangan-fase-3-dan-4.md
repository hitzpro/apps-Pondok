# Catatan Pencapaian Fase 3 & Rancangan Pengembangan Fase 4 — Pondok TRX

Dokumen ini merangkum seluruh fitur dan penyempurnaan operasional yang sudah selesai dibangun pada **Fase 3** (termasuk penyesuaian alur realistis pondok & UMKM), serta daftar pekerjaan untuk **Fase 4** menuju sistem siap produksi.

---

## 1. Apa yang Sudah Diselesaikan di Fase 3 (Commit Ketiga)

Pada Fase 3, seluruh fondasi operasional harian untuk kasir UMKM, verifikasi santri, pencairan dana, dompet kegiatan, dan notifikasi wali sudah lengkap dan teruji.

### A. Cetak Struk Thermal (58mm / 80mm & ESC/POS Langsung)
- **Komponen terkait:** `apps/web/src/receiptPrint.ts`, `PosPanel.tsx`, `SettlementPanel.tsx`.
- Mendukung cetak struk transaksi belanja santri, penjualan tunai non-santri, bukti pencairan UMKM, serta rekap Tutup Shift kasir.
- Tersedia pilihan lebar kertas **58mm** dan **80mm**, opsi tampilkan/sembunyikan sisa saldo santri di struk (menjaga privasi saat antre), serta dukungan cetak langsung **ESC/POS via WebSerial** di Chrome/Edge desktop maupun dialog cetak standar browser.

### B. Verifikasi Biometrik Ganda (Sidik Jari & Kartu RFID/NFC)
- **Modul terkait:** `apps/api-core/src/modules/biometric.routes.ts`, `apps/api-core/src/modules/pos.routes.ts`, `PinPanel.tsx`, `StudentDisplayScreen.tsx`, `PosPanel.tsx`, `apps/web/src/biometric.ts`.
- Mendukung 3 opsi metode selain PIN 4-digit:
  1. **Sidik Jari / Wajah Perangkat (`WEBAUTHN_PASSKEY`)** untuk perangkat ber-sensor/tablet.
  2. **USB Fingerprint Scanner (`USB_FINGERPRINT`)** di meja kasir/loket.
  3. **Kartu RFID/NFC Santri (`NFC_RFID_CARD`)** sebagai cadangan fisik.
- Pendaftaran (*enrollment*) dan pencabutan biometrik wajib persetujuan dua orang (Wali Kelas/Admin → Staf Keuangan kedua).
- Secret/token biometrik disimpan dalam bentuk hash HMAC-SHA256 (`BIOMETRIC_PEPPER`), otomatis terkunci jika salah 3x berturut-turut, namun **PIN 4-digit tetap bisa dipakai** sebagai cadangan agar santri tetap terlayani.

### C. Pencairan Hak UMKM Real-Time (Tanpa Tutup Shift) & Timer 30 Menit Cash
- **Modul terkait:** `packages/domain/src/phase3.ts`, `apps/api-core/src/modules/phase3.routes.ts`, `SettlementPanel.tsx`.
- **Tidak perlu klik Tutup Shift untuk tarik dana:** Saldo hak UMKM bertambah real-time setiap transaksi santri berhasil, sehingga UMKM bisa mencairkan uang kapan saja sebelum loket tutup meskipun warung masih buka sampai malam.
- **Kontrol Maker-Checker:** Pengajuan oleh pihak UMKM/Staf disetujui oleh Admin/Staf Keuangan kedua (atau Pimpinan).
- **2 Metode Pencairan:**
  1. **Transfer Rekening Bank (`REKENING_BANK`):** Begitu disetujui, saldo hak UMKM langsung berkurang dan berstatus selesai tanpa batas waktu antre loket.
  2. **Cash Tunai di Loket (`KAS_PONDOK`):** Begitu disetujui Keuangan, status menjadi `SIAP_DIAMBIL`, terbit **Surat Bukti Digital** (`AMB-XXXXXX`), dan berjalan hitung mundur **30 menit**. Jika lewat 30 menit tidak diambil di loket, status otomatis menjadi `KADALUWARSA` (`sweepExpiredCashSettlements`) dan saldo kembali utuh untuk diajukan ulang.

### D. Tutup Shift / Tutup Hari Kasir POS
- **Modul terkait:** `PosPanel.tsx`, `apps/api-core/src/modules/pos.routes.ts`.
- Kotak **Tutup Shift** diposisikan khusus untuk rekap akhir hari saat warung benar-benar tutup di malam hari (menghitung kecocokan uang fisik di laci vs omzet tunai sistem + cetak rekap shift).

### E. Top-Up Loket Fokus Tunai
- **Modul terkait:** `TopupPanel.tsx`, `apps/api-core/src/modules/topup.routes.ts`.
- UI tab Top-Up Loket difokuskan untuk penerimaan **setoran tunai (cash)** di loket pondok (top-up transfer nantinya dipindah ke Panel Orang Tua pada Fase 4), sementara jalur simulasi VA & mutasi bank di backend tetap tersedia untuk kebutuhan pengujian.

### F. Dompet Kegiatan & Iuran Santri (Mini Dashboard + Penarikan Tanpa SPJ)
- **Modul terkait:** `KegiatanWaPanel.tsx`, `packages/domain/src/phase3.ts`, `apps/api-core/src/modules/phase3.routes.ts`.
- Form pembuatan dompet kegiatan terpisah dari tampilan detail agar tidak membingungkan.
- Tersedia **Detail Dompet Kegiatan** yang menampilkan:
  - Daftar seluruh santri sasaran lengkap dengan status **SUDAH BAYAR / BELUM BAYAR** dan filter pencarian.
  - Tombol **Bayar via PIN** langsung dari HP Ustadz (dengan keypad sentuh aman, santri cukup masukkan PIN 4-digit) maupun **Bayar Tunai** dan **Dana Subsidi Pondok**.
  - Rincian setoran santri dan buku besar jurnal kegiatan.
- **Alur Penarikan Dana ke Panitia (Realistis Tanpa SPJ/Struk):**
  1. Panitia datang ke Ustadz → Ustadz mengajukan penarikan yang merujuk langsung ke dompet kegiatan terkait (`MENUNGGU_KEUANGAN`).
  2. Pihak Keuangan mengecek detail saldo & status dompet kegiatan tersebut lalu menyetujui & mencairkan (`DICAIRKAN`).
  3. Ustadz menyerahkan uang ke panitia dan klik **Sudah Dikasih ke Panitia (Selesai)** (`SELESAI`) — proses selesai tanpa perlu unggah struk belanja/SPJ.

### G. Antrean Notifikasi WhatsApp Wali Santri
- **Modul terkait:** `whatsapp_outbox` di `packages/domain/src/phase3.ts`, `phase3.routes.ts`, `KegiatanWaPanel.tsx`.
- Sistem otomatis memasukkan pesan ke antrean (`TERJADWAL`) saat terjadi Top-Up masuk, transaksi besar, pembayaran iuran kegiatan, maupun aktivasi/reset PIN & biometrik.
- Pemrosesan antrean mendukung webhook `WA_GATEWAY_WEBHOOK_URL` (atau simulasi kirim lokal jika URL belum diisi).

### H. Mode Lokal Fleksibel (2FA Disimpan, Tidak Dihapus) & Migrasi SQL
- Variabel `.env` baru `ENABLE_TOTP_2FA=false` membuat penggunaan lokal/pilot tidak wajib membuka Google Authenticator setiap login, namun kode 2FA tetap utuh tersimpan untuk diaktifkan kembali saat online/produksi.
- Skema migrasi SQL sudah disiapkan hingga:
  - `packages/db/migrations/0003_fase3_biometric_settlement_outbox.sql`
  - `packages/db/migrations/0004_ralat_settlement_kolektif.sql`
  - `packages/db/migrations/0005_realistic_settlement_kolektif.sql`
- Pengujian otomatis (`npm test` — 13/13 tests di `ledger.test.ts`, `pos.test.ts`, `fase3.test.ts`), `tsc --noEmit`, build web, dan lint semuanya lulus tanpa error.

---

## 2. Daftar Pekerjaan untuk Fase 4 (Persiapan Produksi & Portal Orang Tua)

Berikut daftar target utama yang akan dikerjakan pada **Fase 4**:

### 1. Aktivasi Penuh Database PostgreSQL (Persistensi Permanen)
- Mengganti penyimpanan RAM (`memoryStore`) pada seluruh modul API (`auth`, `master`, `topup`, `pin`, `biometric`, `pos`, `phase3`, `ledger`, `audit`) menjadi query PostgreSQL/Drizzle ORM menggunakan migrasi `0001` s.d. `0005`.
- Menjalankan seluruh mutasi saldo dalam transaksi database (`BEGIN ... COMMIT` + row lock `SELECT ... FOR UPDATE`) agar aman dari race condition saat banyak kasir bertransaksi bersamaan.
- Memastikan seluruh data tetap tersimpan permanen saat komputer/server dimatikan atau di-restart.

### 2. Portal / Panel Khusus Orang Tua (Wali Santri)
- Menambahkan peran & halaman login khusus **Wali Santri** (atau akses terproteksi via kode wali).
- Fitur **Top-Up Transfer / Virtual Account** langsung dari panel orang tua (mengambil alih alur transfer yang sebelumnya disimulasikan di loket).
- Monitoring real-time untuk orang tua: saldo dompet anak, riwayat jajan per hari di UMKM, status pembayaran iuran kegiatan, dan pengaturan batas jajan harian (sesuai batas maksimal kebijakan pondok).

### 3. Integrasi Bank VA / Payment Gateway Sungguhan
- Menonaktifkan mode simulator (`PAYMENT_SIMULATOR_ENABLED=false`) untuk lingkungan produksi.
- Menyambungkan webhook resmi penyedia VA / Payment Gateway (misalnya BSI/BRI/Mandiri/Midtrans/Xendit) lengkap dengan validasi signature `BANK_WEBHOOK_SECRET` dan idempotensi mutasi.
- Rekonsiliasi otomatis harian antara laporan mutasi bank dan total `TOPUP` pada ledger pondok.

### 4. Koneksi WhatsApp Gateway Resmi & Rekap Terjadwal
- Mengaktifkan pengiriman otomatis `whatsapp_outbox` melalui API WhatsApp Gateway resmi (`WA_GATEWAY_WEBHOOK_URL`) lengkap dengan mekanisme retry jika koneksi internet pondok sempat terputus.
- Menambahkan rekap otomatis harian/mingguan pengeluaran santri ke WhatsApp wali.

### 5. Penguatan Keamanan Produksi & Penyimpanan Foto Terpisah
- Mengaktifkan kembali `ENABLE_TOTP_2FA=true` untuk akun admin/staf keuangan saat deployment online, plus konfigurasi `HTTPS` / cookie `Secure` / reverse proxy (`nginx` atau Caddy).
- Memindahkan penyimpanan foto santri dari base64 ke folder disk terproteksi atau Object Storage (S3/MinIO) agar database tetap ringan saat jumlah santri mencapai ribuan.
- Penjadwalan backup database harian terenkripsi.

### 6. Laporan Keuangan Yayasan & Ekspor Pembukuan
- Halaman laporan rekap bulanan untuk **Admin Keuangan & Pimpinan**: Neraca Saldo (*Trial Balance*), Arus Kas Tunai Loket vs Rekening Bank, Laporan Omzet & Pencairan per UMKM, serta ekspor ke `.xlsx` / `.csv` / cetak PDF.

### 7. Pemolesan UI/UX Produksi & Uji Ergonomi Lapangan
- Memperbaiki detail tata letak yang masih sempit di wireframe (misalnya lebar input form Tutup Shift di `PosPanel`) serta meningkatkan tampilan visual dari wireframe hitam-putih ke tema antarmuka produksi yang rapi, jelas dibaca di layar kasir, tablet `/layar-santri`, dan HP Ustadz/Wali.
