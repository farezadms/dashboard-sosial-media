# Dashboard Pengaturan Sosial Media — Stasiun Geofisika Saumlaki

Aplikasi internal berbasis Python Flask untuk bantu ngatur jadwal, preview, unggah otomatis, dan pantau insight Instagram Stasiun Geofisika Saumlaki. Waktu acuan yang dipakai di aplikasi ini **WIT (UTC+9)**.

## Fitur Utama
* **Kalender Konten & Arsip:** Atur jadwal Feed, Carousel, dan Story tanpa batas slot per hari. Klik kanan di tanggal tertentu buat pasang atau hapus penanda hari penting, sedangkan tanggal yang sudah lewat otomatis jadi arsip (read-only).
* **Editor & Live Preview:** Pilih media dari folder lokal, cek tampilan Feed/Story sesuai rasio (`1:1`, `4:5`, `9:16`), cari lokasi dari preset/Meta ID yang disimpan, dan pakai rekomendasi tagar dari riwayat pemakaian.
* **Auto-Publish & Media Vault:** Menjalankan jadwal otomatis di latar belakang sesuai jam WIT. File media yang dipilih disalin sementara ke `data/media_vault/` agar tetap aman kalau folder asal dipindah, lalu dibersihkan otomatis setelah 24 jam terunggah.
* **Insight Instagram:** Tarik data postingan, Story aktif, dan metrik (views, reach, interaksi, ER) lewat Graph API, lengkap dengan filter, pengurutan, dan grafik tren.
* **Notifikasi Telegram (Opsional):** Bisa diaktifkan/dimatikan dari tab Config untuk reminder H-1 penanda kalender (10:00 & 19:00 WIT), status sukses/gagal auto-publish, dan peringatan masa berlaku token.

## Cara Menjalankan
1. Pastikan Python 3.10+ sudah terpasang di komputer.
2. Klik dua kali **`JALANKAN_APLIKASI.bat`** (script ini akan menyiapkan `venv` dan dependensi dari `requirements.txt` kalau belum ada, lalu menyalakan server di `http://127.0.0.1:5050` dan membuka jendela aplikasinya).
3. Biarkan jendela server tetap terbuka selama aplikasi dipakai.

## Konfigurasi Awal
Buka tab **Config** di dalam aplikasi lalu isi:
* Instagram Account ID dan Access Token Graph API (klik **Cek API IG** untuk memastikan koneksi).
* Folder media default dan username tampilan di preview.
* Pengaturan Telegram (Bot Token, Chat ID, template pesan, dan toggle aktif/nonaktif) bila ingin memakai pengingat.
* Daftar lokasi favorit beserta Meta Location ID jika ingin dipakai saat unggah.

## Struktur Folder & File Sensitif
* Kode utama berada di `app.py`, `templates/`, `static/`, dan `requirements.txt`.
* Folder **`data/`** (isi token, konfigurasi, jadwal, penanda, dan cache media), **`.env`**, **`venv/`**, serta folder skrip **`GITHUB/`** sudah masuk `.gitignore` supaya tidak ikut ke-push ke GitHub[cite: 2, 6, 8, 9, 10, 11].

## Catatan Operasional
* Kualitas foto saat disiapkan untuk unggah disesuaikan agar tetap tajam (konversi JPEG baseline/RGB dengan batas ukuran aman untuk Graph API), dan rasio unggahan mengikuti pengaturan yang dipilih[cite: 8, 18].
* Kalau ada kendala token habis, izin akun, atau jadwal terlewat karena PC mati, cek ulang status API di tab **Config** lalu jalankan sinkronisasi manual di tab **Insight**[cite: 8, 13, 14].
