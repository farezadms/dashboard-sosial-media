# Rancangan Arsitektur Multi-Admin & Aplikasi Desktop (Roadmap Masa Depan)

> **Status Dokumen:** Draft / Rencana Pengembangan Lanjutan  
> **Proyek:** Dashboard Pengaturan Sosial Media – Stasiun Geofisika Saumlaki  
> **Fokus Saat Ini:** Pematangan fitur inti pada arsitektur lokal (Flask + JSON).  
> **Catatan:** Dokumen ini bersifat fleksibel dan dapat diubah sesuai kebutuhan operasional di masa depan.

---

## 1. Tujuan Utama
Mengembangkan aplikasi dari versi lokal (single-PC) menjadi sistem **terpusat namun tetap bisa bekerja offline (Hub-and-Spoke / Offline-First)**:
1. **PC Kantor** berfungsi sebagai server database pusat & pengeksekusi jadwal unggah otomatis.
2. **Laptop Admin (Admin 1, 2, 3, dst.)** menjalankan aplikasi desktop mandiri (`.exe` / `.app` / Linux) dan bisa mengakses sistem dari jaringan mana saja.
3. Jika **PC Kantor mati/offline**, admin tetap bisa bekerja di laptop masing-masing, lalu data otomatis tersinkronisasi saat PC Kantor menyala kembali.

---

## 2. Komponen Arsitektur

### A. PC Kantor (Server Pusat / Hub)
* **Database:** Migrasi dari `data/posts.json` ke **SQLite (`data/app.db`)** agar aman dari konflik penulisan (*race condition*) saat beberapa admin menyimpan jadwal secara bersamaan.
* **Media Vault Pusat:** Menyimpan file gambar/video yang diunggah dari laptop para admin.
* **Aturan Retensi Media (Tetap Sama):** Berkas media duplikat di *vault* otomatis dihapus jika sudah melewati **> 24 jam setelah berhasil terunggah** ke Instagram.
* **Mesin Auto-Publish Tunggal:** Hanya PC Kantor yang menjalankan *scheduler* publikasi ke Instagram Graph API (mencegah *double-post* dari beberapa laptop).

### B. Jembatan Jaringan (Akses dari Mana Saja)
Tanpa perlu IP Publik statis atau mengubah konfigurasi router kantor:
* **Opsi 1 – Tailscale (Direkomendasikan):** VPN privat terenkripsi (gratis hingga 100 perangkat). Cukup pasang di PC Kantor dan laptop admin, lalu login akun yang sama. PC Kantor mendapat alamat tetap (misal `http://100.x.x.x:5050`).
* **Opsi 2 – Cloudflare Tunnel:** Jika ingin diakses melalui domain HTTPS khusus tanpa perlu memasang aplikasi VPN di perangkat klien.

### C. Laptop Admin (Aplikasi Desktop Lintas OS)
* **Pembungkusan Aplikasi:** Menggunakan **PyInstaller + PyWebView** (tampil di jendela aplikasi sendiri tanpa tab browser dan tanpa jendela CMD).
* **Build Multi-OS Otomatis:** Memanfaatkan **GitHub Actions** di repository `dashboard-sosial-media` untuk menghasilkan installer/executable Windows (`.exe`), macOS (`.app`), dan Linux secara otomatis setiap kali ada rilis baru.

---

## 3. Alur Kerja Online & Offline (Offline-First)

| Kondisi PC Kantor | Indikator di Aplikasi Admin | Perilaku Sistem |
| :--- | :--- | :--- |
| **Menyala (Online)** | Hijau – *Terhubung ke Server Kantor* | Admin memilih media dari folder laptop -> saat klik **Simpan Jadwal**, data + file media langsung dikirim ke PC Kantor & kalender menarik update terbaru dari admin lain. |
| **Mati / Terputus (Offline)** | Oranye – *Mode Lokal* | Aplikasi otomatis beralih ke penyimpanan lokal di laptop admin. Semua perubahan masuk ke antrean sinkronisasi (`sync_queue`). |
| **Menyala Kembali (Recovery)** | Hijau – *Menyinkronkan...* | Aplikasi mendeteksi server pulih (ping berkala 15–30 detik) -> mengunggah seluruh jadwal & media yang tertunda di `sync_queue` ke PC Kantor -> membersihkan salinan lokal sesuai aturan > 24 jam. |

---

## 4. Keputusan Teknis yang Perlu Disepakati Nanti
*(Silakan ubah/centang opsi yang dipilih saat mulai implementasi)*

1. **Jika jam tayang tiba saat PC Kantor sedang mati:**
   - [ ] Tunggu PC Kantor menyala, baru dieksekusi otomatis oleh PC Kantor.
   - [ ] Izinkan laptop admin yang sedang menyala untuk mengambil alih publikasi (dengan kunci verifikasi agar tidak *double-post*).
2. **Penanganan konflik edit (2 admin mengedit postingan yang sama saat offline):**
   - [ ] *Last-write-wins* (perubahan terakhir berdasarkan timestamp WIT yang menang).
   - [ ] Tampilkan notifikasi konflik untuk dipilih manual oleh admin.

---

## 5. Roadmap Implementasi Bertahap
- [ ] **Tahap 1 – Pematangan Fitur Inti (Saat Ini):** Stabilisasi UI/UX, kalender, penanda, rekomendasi tagar, lokasi, dan alur publikasi IG.
- [ ] **Tahap 2 – Migrasi Database:** Pindah dari JSON ke SQLite + skrip migrasi otomatis agar data lama tidak hilang.
- [ ] **Tahap 3 – Mode Server & Client:** Tambahkan konfigurasi URL Server di menu Config, endpoint sinkronisasi (`sync_queue`), dan indikator status koneksi.
- [ ] **Tahap 4 – Packaging & Multi-OS:** Integrasi PyWebView + PyInstaller + workflow GitHub Actions untuk build `.exe`, `.app`, dan Linux.
- [ ] **Tahap 5 – Deployment Kantor:** Instalasi server di PC Kantor + setup Tailscale / Cloudflare Tunnel.

---

## 6. Catatan Perubahan & Ide Tambahan
*(Tambahkan catatan atau revisi ide di bawah ini kapan saja)*

- `2026-12-20`: Draft awal dibuat. Fokus sementara kembali ke pematangan software versi lokal.