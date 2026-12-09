use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, ColorType, ImageBuffer, ImageFormat, Rgba};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

pub const DEFAULT_MAX_CAPTURE_WIDTH: u32 = 1920;
pub const DEFAULT_JPEG_QUALITY: u8 = 86;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl PhysicalRect {
    pub fn is_valid(&self) -> bool {
        self.width > 0 && self.height > 0
    }

    pub fn contains_point(&self, px: i32, py: i32) -> bool {
        self.is_valid()
            && px >= self.x
            && py >= self.y
            && px < self.x + self.width
            && py < self.y + self.height
    }

    /// Maps an absolute physical screen coordinate into normalized 0..1 coordinates
    /// inside this capture rectangle (supports negative multi-monitor origins).
    pub fn normalize_point(&self, px: i32, py: i32) -> (f64, f64) {
        let w = (self.width.max(1)) as f64;
        let h = (self.height.max(1)) as f64;
        let nx = ((px - self.x) as f64 / w).clamp(0.0, 1.0);
        let ny = ((py - self.y) as f64 / h).clamp(0.0, 1.0);
        ((nx * 100_000.0).round() / 100_000.0, (ny * 100_000.0).round() / 100_000.0)
    }
}

pub fn fit_capture_dimensions(width: u32, height: u32, max_width: u32) -> (u32, u32) {
    let w = width.max(1);
    let h = height.max(1);
    if max_width == 0 || w <= max_width {
        return (w, h);
    }
    let ratio = max_width as f64 / w as f64;
    let out_h = ((h as f64) * ratio).round().max(1.0) as u32;
    (max_width, out_h)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: String,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub is_primary: bool,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTarget {
    pub hwnd: u64,
    pub pid: u32,
    pub title: String,
    pub app_name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub elevated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTargetsSnapshot {
    pub virtual_screen: PhysicalRect,
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<WindowTarget>,
}

#[derive(Debug, Clone)]
pub struct PointWindowInfo {
    pub hwnd: u64,
    pub pid: u32,
    pub app_name: String,
    pub window_title: String,
}

/// Encodes an RGBA frame into WebP (scaling down proportionally to `max_width`)
/// and returns `(data_url, out_width, out_height)`.
pub fn encode_rgba_to_webp_data_url(
    rgba: Vec<u8>,
    width: u32,
    height: u32,
    max_width: u32,
) -> Result<(String, u32, u32), String> {
    let (scaled_rgba, out_w, out_h) = resize_rgba_if_needed(rgba, width, height, max_width)?;
    let data_url = encode_exact_rgba_to_webp_data_url(&scaled_rgba, out_w, out_h)?;
    Ok((data_url, out_w, out_h))
}

pub fn resize_rgba_if_needed(
    rgba: Vec<u8>,
    width: u32,
    height: u32,
    max_width: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    let (out_w, out_h) = fit_capture_dimensions(width, height, max_width);
    if out_w == width && out_h == height {
        if rgba.len() != (width as usize) * (height as usize) * 4 {
            return Err("Invalid RGBA buffer size for screenshot".to_string());
        }
        return Ok((rgba, width, height));
    }
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(width, height, rgba)
        .ok_or_else(|| "Invalid RGBA buffer size for screenshot".to_string())?;
    let resized = image::imageops::resize(&img, out_w, out_h, FilterType::Triangle);
    Ok((resized.into_raw(), out_w, out_h))
}

pub fn encode_exact_rgba_to_webp_data_url(
    rgba: &[u8],
    width: u32,
    height: u32,
) -> Result<String, String> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(width, height, rgba.to_vec())
        .ok_or_else(|| "Invalid RGBA buffer size for WebP encoding".to_string())?;
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::WebP)
        .map_err(|e| format!("Failed to encode WebP frame: {e}"))?;
    Ok(format!(
        "data:image/webp;base64,{}",
        BASE64.encode(out.into_inner())
    ))
}

/// Encodes an RGBA buffer into compact lossy JPEG (`quality` 60..95).
/// Compared to pure-Rust lossless WebP, q=86 JPEG is 60-80% smaller for desktop UI screenshots.
pub fn encode_exact_rgba_to_jpeg_data_url(
    rgba: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<String, String> {
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() != expected {
        return Err("Invalid RGBA buffer size for JPEG encoding".to_string());
    }
    let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
    for px in rgba.chunks_exact(4) {
        rgb.push(px[0]);
        rgb.push(px[1]);
        rgb.push(px[2]);
    }
    let mut buf = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut buf, quality.clamp(50, 96));
    encoder
        .encode(&rgb, width, height, ColorType::Rgb8.into())
        .map_err(|e| format!("Failed to encode JPEG frame: {e}"))?;
    Ok(format!("data:image/jpeg;base64,{}", BASE64.encode(buf)))
}

/// Default compact frame encoder used by desktop recording and OCR write-back.
pub fn encode_rgba_for_storage(rgba: &[u8], width: u32, height: u32) -> Result<String, String> {
    encode_exact_rgba_to_jpeg_data_url(rgba, width, height, DEFAULT_JPEG_QUALITY)
}

#[cfg(target_os = "windows")]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use windows::core::{BOOL, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
        EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, ReleaseDC, SelectObject,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
        HMONITOR, MONITORINFO, MONITORINFOEXW, SRCCOPY,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetAncestor, GetCursorPos, GetSystemMetrics, GetWindowLongW, GetWindowRect,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetWindowDisplayAffinity, WindowFromPoint, GA_ROOT, GWL_EXSTYLE, SM_CXVIRTUALSCREEN,
        SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WDA_EXCLUDEFROMCAPTURE,
        WS_EX_TOOLWINDOW,
    };

    struct ScreenDcGuard(HDC);
    impl Drop for ScreenDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = ReleaseDC(None, self.0);
                }
            }
        }
    }

    struct MemDcGuard(HDC);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteDC(self.0);
                }
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(self.0 .0));
                }
            }
        }
    }

    pub fn set_window_exclude_from_capture(hwnd_raw: isize) -> Result<(), String> {
        let hwnd = HWND(hwnd_raw as *mut c_void);
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }
            .map_err(|e| format!("SetWindowDisplayAffinity failed: {e}"))
    }

    pub fn get_virtual_screen_rect() -> PhysicalRect {
        unsafe {
            let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let width = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let height = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
            PhysicalRect {
                x,
                y,
                width,
                height,
            }
        }
    }

    pub fn get_cursor_position() -> Option<(i32, i32)> {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_ok() {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
    }

    fn read_window_rect(hwnd: HWND) -> Option<PhysicalRect> {
        unsafe {
            let mut rect = RECT::default();
            let dwm_ok = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut rect as *mut RECT as *mut c_void,
                size_of::<RECT>() as u32,
            )
            .is_ok();
            if !dwm_ok && GetWindowRect(hwnd, &mut rect).is_err() {
                return None;
            }
            let pr = PhysicalRect {
                x: rect.left,
                y: rect.top,
                width: rect.right - rect.left,
                height: rect.bottom - rect.top,
            };
            if pr.is_valid() {
                Some(pr)
            } else {
                None
            }
        }
    }

    pub fn get_window_rect_live(hwnd_raw: u64) -> Option<PhysicalRect> {
        let hwnd = HWND(hwnd_raw as usize as *mut c_void);
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return None;
            }
        }
        read_window_rect(hwnd)
    }

    fn read_window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            let written = GetWindowTextW(hwnd, &mut buf);
            if written <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..written as usize])
                .trim()
                .to_string()
        }
    }

    /// Returns `(app_name, elevated_hint)` for a process ID.
    fn query_process_name(pid: u32) -> (String, bool) {
        if pid == 0 {
            return (String::new(), false);
        }
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return (String::new(), true);
            };
            let mut buf = vec![0u16; 512];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || size == 0 {
                return (String::new(), false);
            }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            let name = std::path::Path::new(&full)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            (name, false)
        }
    }

    pub fn window_info_at_point(px: i32, py: i32) -> Option<PointWindowInfo> {
        unsafe {
            let child = WindowFromPoint(POINT { x: px, y: py });
            if child.is_invalid() {
                return None;
            }
            let root = GetAncestor(child, GA_ROOT);
            let target = if root.is_invalid() { child } else { root };
            let mut pid = 0u32;
            GetWindowThreadProcessId(target, Some(&mut pid));
            let (app_name, _) = query_process_name(pid);
            let window_title = read_window_title(target);
            Some(PointWindowInfo {
                hwnd: target.0 as usize as u64,
                pid,
                app_name,
                window_title,
            })
        }
    }

    pub fn list_monitors() -> Vec<MonitorInfo> {
        unsafe extern "system" fn enum_proc(
            hmonitor: HMONITOR,
            _hdc: HDC,
            _rect: *mut RECT,
            lparam: LPARAM,
        ) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<MonitorInfo>);
            let mut info: MONITORINFOEXW = zeroed();
            info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            if GetMonitorInfoW(hmonitor, &mut info as *mut MONITORINFOEXW as *mut MONITORINFO)
                .as_bool()
            {
                let r = info.monitorInfo.rcMonitor;
                let width = r.right - r.left;
                let height = r.bottom - r.top;
                let is_primary = (info.monitorInfo.dwFlags & 1) != 0;
                let mut dpi_x = 96u32;
                let mut dpi_y = 96u32;
                let _ = GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
                let scale_factor = ((dpi_x as f64) / 96.0 * 100.0).round() / 100.0;
                let idx = list.len() + 1;
                let name = if is_primary {
                    format!("显示器 {idx} · 主屏 ({width}×{height})")
                } else {
                    format!("显示器 {idx} ({width}×{height})")
                };
                list.push(MonitorInfo {
                    id: format!("display_{idx}"),
                    name,
                    x: r.left,
                    y: r.top,
                    width,
                    height,
                    is_primary,
                    scale_factor,
                });
            }
            BOOL::from(true)
        }

        let mut monitors: Vec<MonitorInfo> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                None,
                None,
                Some(enum_proc),
                LPARAM(&mut monitors as *mut Vec<MonitorInfo> as isize),
            );
        }
        // Put primary monitor first for nicer UX.
        monitors.sort_by(|a, b| b.is_primary.cmp(&a.is_primary));
        monitors
    }

    pub fn list_windows() -> Vec<WindowTarget> {
        struct EnumCtx {
            self_pid: u32,
            out: Vec<WindowTarget>,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam.0 as *mut EnumCtx);
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return BOOL::from(true);
            }
            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if (ex_style & WS_EX_TOOLWINDOW.0) != 0 {
                return BOOL::from(true);
            }
            let mut cloaked: u32 = 0;
            let _ = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut c_void,
                size_of::<u32>() as u32,
            );
            if cloaked != 0 {
                return BOOL::from(true);
            }

            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 || pid == ctx.self_pid {
                return BOOL::from(true);
            }

            let title = read_window_title(hwnd);
            if title.is_empty() {
                return BOOL::from(true);
            }
            let Some(rect) = read_window_rect(hwnd) else {
                return BOOL::from(true);
            };
            if rect.width < 120 || rect.height < 80 {
                return BOOL::from(true);
            }

            let (app_name, elevated) = query_process_name(pid);
            // Skip Windows desktop shell background host windows.
            if app_name.eq_ignore_ascii_case("ApplicationFrameHost.exe") && title == "Program Manager"
            {
                return BOOL::from(true);
            }
            if title == "Program Manager" {
                return BOOL::from(true);
            }

            ctx.out.push(WindowTarget {
                hwnd: hwnd.0 as usize as u64,
                pid,
                title,
                app_name,
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                elevated,
            });
            BOOL::from(true)
        }

        let mut ctx = EnumCtx {
            self_pid: std::process::id(),
            out: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(
                Some(enum_proc),
                LPARAM(&mut ctx as *mut EnumCtx as isize),
            );
        }
        ctx.out
    }

    #[link(name = "user32")]
    extern "system" {
        fn PrintWindow(hwnd: *mut c_void, hdc_blt: *mut c_void, n_flags: u32) -> i32;
    }

    /// Captures a specific window surface via `PrintWindow(PW_RENDERFULLCONTENT)` so
    /// DWM / hardware-accelerated or partially occluded windows render cleanly.
    pub fn capture_window_surface_rgba(hwnd_val: u64) -> Result<(Vec<u8>, u32, u32), String> {
        if hwnd_val == 0 {
            return Err("Invalid window handle".to_string());
        }
        unsafe {
            let hwnd = HWND(hwnd_val as *mut c_void);
            let mut wr = RECT::default();
            if GetWindowRect(hwnd, &mut wr).is_err() {
                return Err("GetWindowRect failed".to_string());
            }
            let w = wr.right - wr.left;
            let h = wr.bottom - wr.top;
            if w <= 0 || h <= 0 {
                return Err("Window has zero dimensions".to_string());
            }

            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return Err("GetDC(screen) failed".to_string());
            }
            let _screen_guard = ScreenDcGuard(screen_dc);

            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                return Err("CreateCompatibleDC failed".to_string());
            }
            let _mem_guard = MemDcGuard(mem_dc);

            let bitmap = CreateCompatibleBitmap(screen_dc, w, h);
            if bitmap.is_invalid() {
                return Err("CreateCompatibleBitmap failed".to_string());
            }
            let _bmp_guard = BitmapGuard(bitmap);

            let old_obj = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
            // PW_RENDERFULLCONTENT = 0x0000_0002 (Windows 8.1+ DWM composition capture).
            let ok = PrintWindow(hwnd.0, mem_dc.0, 2) != 0;
            if !ok {
                let _ = SelectObject(mem_dc, old_obj);
                return Err("PrintWindow(PW_RENDERFULLCONTENT) failed".to_string());
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..zeroed()
                },
                ..zeroed()
            };

            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                h as u32,
                Some(pixels.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            let _ = SelectObject(mem_dc, old_obj);

            if lines == 0 {
                return Err("GetDIBits returned 0 scanlines".to_string());
            }

            let mut non_black_samples = 0usize;
            let stride = ((w as usize * h as usize) / 128).max(1);
            for (idx, px) in pixels.chunks_exact_mut(4).enumerate() {
                px.swap(0, 2);
                px[3] = 255;
                if idx % stride == 0 && (px[0] > 2 || px[1] > 2 || px[2] > 2) {
                    non_black_samples += 1;
                }
            }
            if non_black_samples == 0 {
                return Err("PrintWindow returned blank black frame".to_string());
            }
            Ok((pixels, w as u32, h as u32))
        }
    }

    pub fn capture_rect_rgba(rect: PhysicalRect) -> Result<(Vec<u8>, u32, u32), String> {
        if !rect.is_valid() {
            return Err("Capture rectangle must have positive width and height".to_string());
        }
        let w = rect.width;
        let h = rect.height;

        unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return Err("GetDC(None) failed".to_string());
            }
            let _screen_guard = ScreenDcGuard(screen_dc);

            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                return Err("CreateCompatibleDC failed".to_string());
            }
            let _mem_guard = MemDcGuard(mem_dc);

            let bitmap = CreateCompatibleBitmap(screen_dc, w, h);
            if bitmap.is_invalid() {
                return Err("CreateCompatibleBitmap failed".to_string());
            }
            let _bmp_guard = BitmapGuard(bitmap);

            let old_obj = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
            let blt_res = BitBlt(
                mem_dc,
                0,
                0,
                w,
                h,
                Some(screen_dc),
                rect.x,
                rect.y,
                SRCCOPY | CAPTUREBLT,
            );
            if let Err(err) = blt_res {
                let _ = SelectObject(mem_dc, old_obj);
                return Err(format!("BitBlt failed: {err}"));
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h, // top-down DIB
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..zeroed()
                },
                ..zeroed()
            };

            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                h as u32,
                Some(pixels.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            let _ = SelectObject(mem_dc, old_obj);

            if lines == 0 {
                return Err("GetDIBits returned 0 scanlines".to_string());
            }

            // Convert BGRA -> RGBA with full alpha.
            for px in pixels.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            Ok((pixels, w as u32, h as u32))
        }
    }
}

#[cfg(target_os = "windows")]
pub fn list_capture_targets() -> CaptureTargetsSnapshot {
    CaptureTargetsSnapshot {
        virtual_screen: win::get_virtual_screen_rect(),
        monitors: win::list_monitors(),
        windows: win::list_windows(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn list_capture_targets() -> CaptureTargetsSnapshot {
    CaptureTargetsSnapshot {
        virtual_screen: PhysicalRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
        monitors: Vec::new(),
        windows: Vec::new(),
    }
}

#[cfg(target_os = "windows")]
pub fn get_virtual_screen_rect() -> PhysicalRect {
    win::get_virtual_screen_rect()
}

#[cfg(not(target_os = "windows"))]
pub fn get_virtual_screen_rect() -> PhysicalRect {
    PhysicalRect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    }
}

#[cfg(target_os = "windows")]
pub fn get_cursor_position() -> Option<(i32, i32)> {
    win::get_cursor_position()
}

#[cfg(not(target_os = "windows"))]
pub fn get_cursor_position() -> Option<(i32, i32)> {
    None
}

#[cfg(target_os = "windows")]
pub fn get_window_rect_live(hwnd: u64) -> Option<PhysicalRect> {
    win::get_window_rect_live(hwnd)
}

#[cfg(not(target_os = "windows"))]
pub fn get_window_rect_live(_hwnd: u64) -> Option<PhysicalRect> {
    None
}

#[cfg(target_os = "windows")]
pub fn window_info_at_point(px: i32, py: i32) -> Option<PointWindowInfo> {
    win::window_info_at_point(px, py)
}

#[cfg(not(target_os = "windows"))]
pub fn window_info_at_point(_px: i32, _py: i32) -> Option<PointWindowInfo> {
    None
}

#[cfg(target_os = "windows")]
pub fn set_window_exclude_from_capture(hwnd: isize) -> Result<(), String> {
    win::set_window_exclude_from_capture(hwnd)
}

#[cfg(not(target_os = "windows"))]
pub fn set_window_exclude_from_capture(_hwnd: isize) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn capture_rect_rgba_scaled(
    rect: PhysicalRect,
    max_width: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    let (rgba, w, h) = win::capture_rect_rgba(rect)?;
    resize_rgba_if_needed(rgba, w, h, max_width)
}

/// Captures a target window using DWM `PrintWindow(PW_RENDERFULLCONTENT)` when
/// `prefer_window_surface` is true (capturing occluded/hardware-accelerated windows cleanly),
/// with automatic fallback to GDI `BitBlt` for popups, menus, or incompatible DirectX apps.
#[cfg(target_os = "windows")]
pub fn capture_window_or_rect_rgba_scaled(
    hwnd: Option<u64>,
    rect: PhysicalRect,
    max_width: u32,
    prefer_window_surface: bool,
) -> Result<(Vec<u8>, u32, u32), String> {
    if prefer_window_surface {
        if let Some(h) = hwnd.filter(|v| *v != 0) {
            if let Ok((rgba, w, h_px)) = win::capture_window_surface_rgba(h) {
                return resize_rgba_if_needed(rgba, w, h_px, max_width);
            }
        }
    }
    capture_rect_rgba_scaled(rect, max_width)
}

#[cfg(not(target_os = "windows"))]
pub fn capture_window_or_rect_rgba_scaled(
    _hwnd: Option<u64>,
    _rect: PhysicalRect,
    _max_width: u32,
    _prefer_window_surface: bool,
) -> Result<(Vec<u8>, u32, u32), String> {
    Err("Screen capture is only supported on Windows in this build".to_string())
}

#[cfg(not(target_os = "windows"))]
pub fn capture_rect_rgba_scaled(
    _rect: PhysicalRect,
    _max_width: u32,
) -> Result<(Vec<u8>, u32, u32), String> {
    Err("Screen capture is only supported on Windows in this build".to_string())
}

#[cfg(target_os = "windows")]
pub fn capture_rect_to_webp_data_url(
    rect: PhysicalRect,
    max_width: u32,
) -> Result<(String, u32, u32), String> {
    let (rgba, w, h) = capture_rect_rgba_scaled(rect, max_width)?;
    let url = encode_exact_rgba_to_webp_data_url(&rgba, w, h)?;
    Ok((url, w, h))
}

#[cfg(not(target_os = "windows"))]
pub fn capture_rect_to_webp_data_url(
    _rect: PhysicalRect,
    _max_width: u32,
) -> Result<(String, u32, u32), String> {
    Err("Screen capture is only supported on Windows in this build".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn physical_rect_normalizes_negative_multi_monitor_coordinates() {
        // Secondary monitor located to the left of primary (-1920..0, 0..1080).
        let left_monitor = PhysicalRect {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
        };
        assert!(left_monitor.contains_point(-960, 540));
        assert!(!left_monitor.contains_point(10, 540));

        let (nx, ny) = left_monitor.normalize_point(-960, 540);
        assert!((nx - 0.5).abs() < 1e-5);
        assert!((ny - 0.5).abs() < 1e-5);

        let (clamped_x, clamped_y) = left_monitor.normalize_point(-3000, 2000);
        assert_eq!(clamped_x, 0.0);
        assert_eq!(clamped_y, 1.0);
    }

    #[test]
    fn fit_capture_dimensions_preserves_aspect_and_caps_width() {
        assert_eq!(fit_capture_dimensions(1280, 720, 1920), (1280, 720));
        assert_eq!(fit_capture_dimensions(3840, 2160, 1920), (1920, 1080));
    }

    #[test]
    fn encodes_synthetic_rgba_to_valid_webp_data_url() {
        let rgba = vec![56, 189, 248, 255, 15, 23, 42, 255, 255, 255, 255, 255, 0, 0, 0, 255];
        let (url, w, h) = encode_rgba_to_webp_data_url(rgba, 2, 2, 1920).unwrap();
        assert_eq!((w, h), (2, 2));
        assert!(url.starts_with("data:image/webp;base64,"));
        let decoded = BASE64
            .decode(url.strip_prefix("data:image/webp;base64,").unwrap())
            .unwrap();
        assert_eq!(&decoded[0..4], b"RIFF");
        assert_eq!(&decoded[8..12], b"WEBP");
    }

    #[test]
    fn encodes_rgba_to_compact_jpeg_smaller_than_lossless_webp() {
        let w = 160u32;
        let h = 120u32;
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        let mut seed = 0x1234_5678u32;
        for y in 0..h {
            for x in 0..w {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let jitter = ((seed >> 24) & 0x3f) as u8;
                rgba.push(((x as u8).wrapping_add(jitter)) as u8);
                rgba.push(((y as u8).wrapping_add(jitter.wrapping_mul(2))) as u8);
                rgba.push((((x + y) as u8).wrapping_add(jitter)) as u8);
                rgba.push(255);
            }
        }
        let jpg_url = encode_rgba_for_storage(&rgba, w, h).unwrap();
        let webp_url = encode_exact_rgba_to_webp_data_url(&rgba, w, h).unwrap();
        assert!(jpg_url.starts_with("data:image/jpeg;base64,"));
        let decoded = BASE64
            .decode(jpg_url.strip_prefix("data:image/jpeg;base64,").unwrap())
            .unwrap();
        assert_eq!(&decoded[0..2], &[0xFF, 0xD8]);
        let roundtrip = image::load_from_memory(&decoded).unwrap();
        assert_eq!(roundtrip.width(), w);
        assert_eq!(roundtrip.height(), h);
        assert!(
            jpg_url.len() < webp_url.len(),
            "expected compact JPEG ({}) to be smaller than lossless WebP ({})",
            jpg_url.len(),
            webp_url.len()
        );
    }
}
