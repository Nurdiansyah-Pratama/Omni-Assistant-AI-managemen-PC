# Aturan Build & Deploy Workspace (`omni-assistant` & `g-helper-omni`)

Setiap kali selesai melakukan build **Omni Assistant** maupun **G-Helper Omni Edition**, **WAJIB** mengikuti aturan berikut tanpa pengecualian:

1. **Hapus versi sebelumnya terlebih dahulu** (`.exe`, `.bak`, `.zip`, `.old`, `.tmp`, dan sisa artefak build lama) di:
   - Folder instalasi Omni Assistant: `%LOCALAPPDATA%\Programs\Omni Assistant\`
   - Folder rilis portable Omni: `release\`
   - Folder instalasi G-Helper Omni Edition: `%LOCALAPPDATA%\Programs\GHelper\`
   - Folder publish G-Helper (file `.zip`/`.bak`/`.config` sisa): `g-helper-omni\app\bin\x64\Release\net10.0-windows\win-x64\publish\`
2. **Pasang dan jalankan hanya biner versi terbaru**, serta perbarui entri versi Uninstall registry (`DisplayVersion`) agar sinkron.
3. **Gunakan skrip resmi** `scripts/deploy-latest.ps1` (atau `npm run deploy:omni`, `npm run deploy:ghelper`, `npm run deploy:all`) agar penghapusan versi lama, pemasangan versi terbaru, peluncuran ulang (`Win32_Process Create`), dan pengecekan health bridge (`127.0.0.1:38421` & `127.0.0.1:38422`) berjalan konsisten setiap saat.
