//! Hardware-accelerated Windows Graphics Capture (WGC) 60fps screen capturer.
//!
//! Uses `IGraphicsCaptureItemInterop` + `Direct3D11CaptureFramePool::CreateFreeThreaded`
//! with a D3D11 CPU-readable staging texture. Automatically respects
//! `WDA_EXCLUDEFROMCAPTURE` (so ClickVideo's invisible teleprompter & HUD never appear
//! in recordings) and captures occluded windows cleanly. Falls back gracefully to
//! GDI BitBlt when WGC is unavailable or restricted (e.g. elevated windows).

use crate::capture::PhysicalRect;
use crate::session::CaptureTarget;

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use windows::core::Interface;
    use windows::Foundation::TypedEventHandler;
    use windows::Graphics::Capture::{
        Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
    };
    use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
    use windows::Graphics::DirectX::DirectXPixelFormat;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_FEATURE_LEVEL_11_0};
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
        D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE,
        D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
    };
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::Graphics::Gdi::{MonitorFromRect, HMONITOR, MONITOR_DEFAULTTONEAREST};
    use windows::Win32::System::WinRT::Direct3D11::{
        CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
    };
    use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

    pub fn is_supported() -> bool {
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        GraphicsCaptureSession::IsSupported().unwrap_or(false)
    }

    pub struct WgcSession {
        device: ID3D11Device,
        context: ID3D11DeviceContext,
        pool: Direct3D11CaptureFramePool,
        session: GraphicsCaptureSession,
        latest: Arc<Mutex<Option<(Vec<u8>, u32, u32)>>>,
        closed: Arc<AtomicBool>,
        crop_origin: (i32, i32),
        crop_rect: Option<PhysicalRect>,
    }

    impl WgcSession {
        pub fn start(target: &CaptureTarget) -> Result<Self, String> {
            if !is_supported() {
                return Err("Windows Graphics Capture is not supported on this OS.".to_string());
            }

            let mut d3d_device: Option<ID3D11Device> = None;
            let mut d3d_context: Option<ID3D11DeviceContext> = None;
            let feature_levels = [D3D_FEATURE_LEVEL_11_0];
            unsafe {
                D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_HARDWARE,
                    Default::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    Some(&feature_levels),
                    D3D11_SDK_VERSION,
                    Some(&mut d3d_device),
                    None,
                    Some(&mut d3d_context),
                )
                .map_err(|e| format!("D3D11CreateDevice failed: {e}"))?;
            }
            let device = d3d_device.ok_or_else(|| "D3D11 device missing".to_string())?;
            let context = d3d_context.ok_or_else(|| "D3D11 context missing".to_string())?;
            let dxgi_device: IDXGIDevice = device
                .cast()
                .map_err(|e| format!("Cast IDXGIDevice failed: {e}"))?;
            let inspectable = unsafe {
                CreateDirect3D11DeviceFromDXGIDevice(&dxgi_device)
                    .map_err(|e| format!("CreateDirect3D11DeviceFromDXGIDevice failed: {e}"))?
            };
            let winrt_device: IDirect3DDevice = inspectable
                .cast()
                .map_err(|e| format!("Cast IDirect3DDevice failed: {e}"))?;

            let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
                .map_err(|e| format!("IGraphicsCaptureItemInterop unavailable: {e}"))?;

            let (item, crop_origin, crop_rect) = match target {
                CaptureTarget::Window { hwnd, .. } => {
                    let h = HWND(*hwnd as *mut core::ffi::c_void);
                    let item: GraphicsCaptureItem = unsafe {
                        interop
                            .CreateForWindow(h)
                            .map_err(|e| format!("WGC CreateForWindow failed: {e}"))?
                    };
                    (item, (0, 0), None)
                }
                CaptureTarget::Display { rect, .. } => {
                    let hmon = monitor_for_rect(*rect);
                    let item: GraphicsCaptureItem = unsafe {
                        interop
                            .CreateForMonitor(hmon)
                            .map_err(|e| format!("WGC CreateForMonitor failed: {e}"))?
                    };
                    (item, (rect.x, rect.y), None)
                }
                CaptureTarget::Region { rect } => {
                    let hmon = monitor_for_rect(*rect);
                    let mon_origin = monitor_origin(hmon);
                    let item: GraphicsCaptureItem = unsafe {
                        interop
                            .CreateForMonitor(hmon)
                            .map_err(|e| format!("WGC CreateForMonitor failed: {e}"))?
                    };
                    (item, mon_origin, Some(*rect))
                }
            };

            let item_size = item
                .Size()
                .map_err(|e| format!("WGC item size failed: {e}"))?;
            if item_size.Width <= 0 || item_size.Height <= 0 {
                return Err("WGC capture item reported zero size.".to_string());
            }

            let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
                &winrt_device,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                2,
                item_size,
            )
            .map_err(|e| format!("WGC CreateFreeThreaded failed: {e}"))?;

            let session = pool
                .CreateCaptureSession(&item)
                .map_err(|e| format!("WGC CreateCaptureSession failed: {e}"))?;
            // Best-effort borderless capture on Windows 11 21H2+
            let _ = session.SetIsBorderRequired(false);
            let _ = session.SetIsCursorCaptureEnabled(true);

            let latest: Arc<Mutex<Option<(Vec<u8>, u32, u32)>>> = Arc::new(Mutex::new(None));
            let closed = Arc::new(AtomicBool::new(false));
            let dev_clone = device.clone();
            let ctx_clone = context.clone();
            let latest_clone = Arc::clone(&latest);
            let closed_clone = Arc::clone(&closed);

            let handler = TypedEventHandler::<Direct3D11CaptureFramePool, windows::core::IInspectable>::new(
                move |pool_opt, _| {
                    if closed_clone.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    let Ok(pool_ref) = pool_opt.ok() else {
                        return Ok(());
                    };
                    if let Ok(frame) = pool_ref.TryGetNextFrame() {
                        if let Ok(surface) = frame.Surface() {
                            if let Ok(access) = surface.cast::<IDirect3DDxgiInterfaceAccess>() {
                                if let Ok(tex) = unsafe { access.GetInterface::<ID3D11Texture2D>() } {
                                    if let Ok(captured) = read_texture_bgra(&dev_clone, &ctx_clone, &tex) {
                                        if let Ok(mut guard) = latest_clone.lock() {
                                            *guard = Some(captured);
                                        }
                                    }
                                }
                            }
                        }
                        let _ = frame.Close();
                    }
                    Ok(())
                },
            );
            pool.FrameArrived(&handler)
                .map_err(|e| format!("WGC FrameArrived failed: {e}"))?;
            session
                .StartCapture()
                .map_err(|e| format!("WGC StartCapture failed: {e}"))?;

            // Wait briefly for the first frame so we fail fast to GDI if WGC yields nothing.
            let wait_start = Instant::now();
            while wait_start.elapsed() < Duration::from_millis(600) {
                if latest.lock().ok().and_then(|g| g.as_ref().map(|_| ())).is_some() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(12));
            }
            if latest.lock().ok().and_then(|g| g.as_ref().map(|_| ())).is_none() {
                closed.store(true, Ordering::SeqCst);
                let _ = session.Close();
                let _ = pool.Close();
                return Err("WGC did not deliver an initial frame in time.".to_string());
            }

            Ok(Self {
                device,
                context,
                pool,
                session,
                latest,
                closed,
                crop_origin,
                crop_rect,
            })
        }

        pub fn latest_rgba_scaled(&self, dst_w: u32, dst_h: u32) -> Option<Vec<u8>> {
            let guard = self.latest.lock().ok()?;
            let (bgra, src_w, src_h) = guard.as_ref()?;
            let _ = (&self.device, &self.context);
            let crop = self.crop_rect.map(|r| {
                let cx = (r.x - self.crop_origin.0).max(0) as u32;
                let cy = (r.y - self.crop_origin.1).max(0) as u32;
                (cx, cy, r.width.max(1) as u32, r.height.max(1) as u32)
            });
            Some(bgra_to_rgba_crop_scale(bgra, *src_w, *src_h, crop, dst_w, dst_h))
        }
    }

    impl Drop for WgcSession {
        fn drop(&mut self) {
            self.closed.store(true, Ordering::SeqCst);
            let _ = self.session.Close();
            let _ = self.pool.Close();
        }
    }

    fn monitor_for_rect(rect: PhysicalRect) -> HMONITOR {
        let rc = RECT {
            left: rect.x,
            top: rect.y,
            right: rect.x + rect.width.max(1),
            bottom: rect.y + rect.height.max(1),
        };
        unsafe { MonitorFromRect(&rc, MONITOR_DEFAULTTONEAREST) }
    }

    fn monitor_origin(hmon: HMONITOR) -> (i32, i32) {
        use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO};
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if unsafe { GetMonitorInfoW(hmon, &mut info).as_bool() } {
            (info.rcMonitor.left, info.rcMonitor.top)
        } else {
            (0, 0)
        }
    }

    fn read_texture_bgra(
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        texture: &ID3D11Texture2D,
    ) -> Result<(Vec<u8>, u32, u32), String> {
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { texture.GetDesc(&mut desc) };
        let w = desc.Width;
        let h = desc.Height;
        if w == 0 || h == 0 {
            return Err("Empty D3D11 texture".to_string());
        }
        let mut staging_desc = desc;
        staging_desc.Usage = D3D11_USAGE_STAGING;
        staging_desc.BindFlags = 0;
        staging_desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        staging_desc.MiscFlags = 0;

        let mut staging: Option<ID3D11Texture2D> = None;
        unsafe {
            device
                .CreateTexture2D(&staging_desc, None, Some(&mut staging))
                .map_err(|e| format!("CreateTexture2D staging failed: {e}"))?;
        }
        let staging = staging.ok_or_else(|| "Staging texture missing".to_string())?;
        unsafe { context.CopyResource(&staging, texture) };

        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .map_err(|e| format!("Map staging texture failed: {e}"))?;
        }
        let row_bytes = (w as usize) * 4;
        let pitch = mapped.RowPitch as usize;
        let mut out = vec![0u8; row_bytes * (h as usize)];
        unsafe {
            let src_ptr = mapped.pData as *const u8;
            for y in 0..(h as usize) {
                let src_row = std::slice::from_raw_parts(src_ptr.add(y * pitch), row_bytes);
                out[y * row_bytes..(y + 1) * row_bytes].copy_from_slice(src_row);
            }
            context.Unmap(&staging, 0);
        }
        Ok((out, w, h))
    }
}

#[cfg(target_os = "windows")]
pub use win_impl::{is_supported as is_wgc_supported, WgcSession};

#[cfg(not(target_os = "windows"))]
pub fn is_wgc_supported() -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
pub struct WgcSession;

#[cfg(not(target_os = "windows"))]
impl WgcSession {
    pub fn start(_target: &CaptureTarget) -> Result<Self, String> {
        Err("WGC is only available on Windows.".to_string())
    }
    pub fn latest_rgba_scaled(&self, _dst_w: u32, _dst_h: u32) -> Option<Vec<u8>> {
        None
    }
}

/// Converts a BGRA frame (optionally cropped to `(x, y, w, h)`) into an RGBA buffer
/// scaled to `(dst_w, dst_h)` using crisp nearest/box sampling.
pub fn bgra_to_rgba_crop_scale(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    crop: Option<(u32, u32, u32, u32)>,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    let dst_w = dst_w.max(2) as usize;
    let dst_h = dst_h.max(2) as usize;
    let mut out = vec![0u8; dst_w * dst_h * 4];
    if src_w == 0 || src_h == 0 || bgra.len() < (src_w as usize) * (src_h as usize) * 4 {
        return out;
    }
    let (cx, cy, cw, ch) = match crop {
        Some((x, y, w, h)) => {
            let x = x.min(src_w - 1);
            let y = y.min(src_h - 1);
            let w = w.min(src_w - x).max(1);
            let h = h.min(src_h - y).max(1);
            (x as usize, y as usize, w as usize, h as usize)
        }
        None => (0, 0, src_w as usize, src_h as usize),
    };
    let sw = src_w as usize;
    for dy in 0..dst_h {
        let sy = cy + (dy * ch) / dst_h;
        let dst_row = dy * dst_w * 4;
        let src_row = sy * sw * 4;
        for dx in 0..dst_w {
            let sx = cx + (dx * cw) / dst_w;
            let si = src_row + sx * 4;
            let di = dst_row + dx * 4;
            out[di] = bgra[si + 2];
            out[di + 1] = bgra[si + 1];
            out[di + 2] = bgra[si];
            out[di + 3] = 255;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bgra_to_rgba_crop_scale_swaps_channels_and_crops() {
        // 4x2 BGRA image where right half is red (B=0, G=10, R=240, A=255)
        let mut bgra = vec![0u8; 4 * 2 * 4];
        for y in 0..2 {
            for x in 0..4 {
                let i = (y * 4 + x) * 4;
                if x >= 2 {
                    bgra[i] = 10;     // B
                    bgra[i + 1] = 20; // G
                    bgra[i + 2] = 240; // R
                    bgra[i + 3] = 255;
                } else {
                    bgra[i] = 200;    // B
                    bgra[i + 1] = 30; // G
                    bgra[i + 2] = 5;  // R
                    bgra[i + 3] = 255;
                }
            }
        }
        let cropped = bgra_to_rgba_crop_scale(&bgra, 4, 2, Some((2, 0, 2, 2)), 2, 2);
        assert_eq!(cropped.len(), 2 * 2 * 4);
        assert_eq!(&cropped[0..4], &[240, 20, 10, 255]);
    }
}
