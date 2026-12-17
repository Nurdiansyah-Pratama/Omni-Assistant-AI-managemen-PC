//! 100% Native Win32 Screen Capture (GDI BitBlt -> JPEG Base64 in <40ms, ZERO PowerShell!)
//! + Native Win32 Clipboard UTF-16 Text Reader.

use std::io::Cursor;

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;

#[cfg(windows)]
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
    GetDeviceCaps, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DESKTOPHORZRES, DESKTOPVERTRES, DIB_RGB_COLORS, SRCCOPY,
};
#[cfg(windows)]
use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
#[cfg(windows)]
use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

pub struct CapturedScreen {
    pub width: u32,
    pub height: u32,
    pub jpeg_base64: String,
}

/// Capture primary display natively via Win32 GDI, downscale cleanly to <= 1280px wide,
/// and encode compact JPEG Base64 (~60-140 KB) ready for Multimodal Vision APIs.
pub fn capture_primary_screen_jpeg_b64() -> Result<CapturedScreen, String> {
    #[cfg(windows)]
    unsafe {
        let hdc_screen = GetDC(None);
        if hdc_screen.is_invalid() {
            return Err("Gagal mengakses HDC layar Windows.".to_string());
        }

        // Physical resolution (e.g. 2880x1800 on 200% DPI OLED) so screenshots aren't cropped!
        let mut w = GetDeviceCaps(Some(hdc_screen), DESKTOPHORZRES);
        let mut h = GetDeviceCaps(Some(hdc_screen), DESKTOPVERTRES);
        if w <= 0 || h <= 0 {
            w = GetSystemMetrics(SM_CXSCREEN);
            h = GetSystemMetrics(SM_CYSCREEN);
        }
        if w <= 0 || h <= 0 {
            ReleaseDC(None, hdc_screen);
            return Err("Resolusi layar utama tidak terbaca.".to_string());
        }

        let hdc_mem = CreateCompatibleDC(Some(hdc_screen));
        if hdc_mem.is_invalid() {
            ReleaseDC(None, hdc_screen);
            return Err("Gagal membuat CompatibleDC.".to_string());
        }

        let hbm = CreateCompatibleBitmap(hdc_screen, w, h);
        if hbm.is_invalid() {
            let _ = DeleteDC(hdc_mem);
            ReleaseDC(None, hdc_screen);
            return Err("Gagal membuat CompatibleBitmap.".to_string());
        }

        let old = SelectObject(hdc_mem, hbm.into());
        let blit_ok = BitBlt(hdc_mem, 0, 0, w, h, Some(hdc_screen), 0, 0, SRCCOPY).is_ok();
        SelectObject(hdc_mem, old);

        let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // top-down DIB
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };

        let lines = if blit_ok {
            GetDIBits(
                hdc_mem,
                hbm,
                0,
                h as u32,
                Some(bgra.as_mut_ptr() as *mut _),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };

        let _ = DeleteObject(hbm.into());
        let _ = DeleteDC(hdc_mem);
        ReleaseDC(None, hdc_screen);

        if !blit_ok || lines == 0 {
            return Err("Gagal menyalin piksel layar via Win32 GDI.".to_string());
        }

        // Fast nearest/box downscale to max 1280px wide while converting BGRA -> RGB24
        let sw = w as usize;
        let sh = h as usize;
        let (dw, dh) = if sw > 1280 {
            let scale = 1280.0 / (sw as f64);
            (1280usize, ((sh as f64) * scale).round().max(1.0) as usize)
        } else {
            (sw, sh)
        };

        let mut rgb = vec![0u8; dw * dh * 3];
        for y in 0..dh {
            let sy = (y * sh) / dh;
            let src_row = sy * sw * 4;
            let dst_row = y * dw * 3;
            for x in 0..dw {
                let sx = (x * sw) / dw;
                let si = src_row + sx * 4;
                let di = dst_row + x * 3;
                rgb[di] = bgra[si + 2];     // R
                rgb[di + 1] = bgra[si + 1]; // G
                rgb[di + 2] = bgra[si];     // B
            }
        }

        let mut jpeg_bytes = Vec::with_capacity(96_000);
        {
            let mut enc = JpegEncoder::new_with_quality(Cursor::new(&mut jpeg_bytes), 78);
            enc.encode(&rgb, dw as u32, dh as u32, image::ExtendedColorType::Rgb8)
                .map_err(|e| format!("Gagal encode JPEG screenshot: {e}"))?;
        }

        Ok(CapturedScreen {
            width: w as u32,
            height: h as u32,
            jpeg_base64: base64::engine::general_purpose::STANDARD.encode(&jpeg_bytes),
        })
    }

    #[cfg(not(windows))]
    {
        Err("Screen capture hanya didukung di Windows.".to_string())
    }
}

/// Native Win32 UTF-16 clipboard text reader (CF_UNICODETEXT = 13).
pub fn read_clipboard_text() -> String {
    #[cfg(windows)]
    unsafe {
        if OpenClipboard(None).is_err() {
            return String::new();
        }
        let mut result = String::new();
        if let Ok(handle) = GetClipboardData(13u32) {
            let hglobal = windows::Win32::Foundation::HGLOBAL(handle.0);
            let ptr = GlobalLock(hglobal) as *const u16;
            if !ptr.is_null() {
                let mut len = 0usize;
                while len < 16_384 && *ptr.add(len) != 0 {
                    len += 1;
                }
                let slice = std::slice::from_raw_parts(ptr, len);
                result = String::from_utf16_lossy(slice).trim().chars().take(8000).collect();
                let _ = GlobalUnlock(hglobal);
            }
        }
        let _ = CloseClipboard();
        result
    }
    #[cfg(not(windows))]
    {
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verify_native_screen_capture_jpeg() {
        let cap = capture_primary_screen_jpeg_b64().expect("capture primary screen");
        assert!(cap.width > 0 && cap.height > 0);
        assert!(cap.jpeg_base64.len() > 1000);
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&cap.jpeg_base64)
            .expect("valid base64");
        assert_eq!(&decoded[0..2], &[0xFF, 0xD8]); // JPEG SOI
    }
}
