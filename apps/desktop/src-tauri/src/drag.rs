use crate::workspace::sanitize_id_segment;
use serde_json::Value;
use std::fs;
use std::path::{Component, Path, PathBuf};

fn find_project_dir(workspace_dir: &Path, project_id: &str) -> Result<Option<PathBuf>, String> {
    let clean = sanitize_id_segment(project_id)?;
    if !workspace_dir.is_dir() {
        return Ok(None);
    }
    let direct = workspace_dir.join(&clean);
    if direct.is_dir()
        && (direct.join("project.json").is_file() || direct.join("session.json").is_file())
    {
        return Ok(Some(direct));
    }
    let entries = fs::read_dir(workspace_dir).map_err(|e| format!("Failed to read workspace: {e}"))?;
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        for name in ["project.json", "session.json"] {
            let file = dir.join(name);
            if !file.is_file() {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&file) {
                if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                    if parsed.get("projectId").and_then(Value::as_str) == Some(clean.as_str())
                        || parsed.get("id").and_then(Value::as_str) == Some(clean.as_str())
                    {
                        return Ok(Some(dir));
                    }
                }
            }
        }
    }
    Ok(None)
}

/// Resolves an exported deliverable or cover asset strictly inside `<projectDir>/{exports,covers}/`.
pub fn resolve_safe_export_file(
    workspace_dir: &Path,
    project_id: &str,
    src: &str,
) -> Result<PathBuf, String> {
    let normalized = src.trim().replace('\\', "/");
    if !(normalized.starts_with("exports/") || normalized.starts_with("covers/")) {
        return Err("Only exported deliverables and covers can be dragged or revealed.".to_string());
    }
    let rel = Path::new(&normalized);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("Asset path must stay inside the project workspace.".to_string());
    }
    let project_dir = find_project_dir(workspace_dir, project_id)?
        .ok_or_else(|| "Project not found in workspace.".to_string())?;
    let canon_project = fs::canonicalize(&project_dir)
        .map_err(|e| format!("Failed to resolve project directory: {e}"))?;
    let candidate = project_dir.join(rel);
    if !candidate.is_file() {
        return Err("Exported file was not found on disk.".to_string());
    }
    let canon_target = fs::canonicalize(&candidate)
        .map_err(|e| format!("Failed to resolve exported file: {e}"))?;
    if !canon_target.starts_with(&canon_project) {
        return Err("Exported file escapes the project directory.".to_string());
    }
    Ok(canon_target)
}

pub fn reveal_file_in_explorer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let display = path.to_string_lossy().replace("\\\\?\\", "");
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{display}"))
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        return Ok(());
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Ok(())
    }
}

#[cfg(target_os = "windows")]
pub fn start_native_file_drag(path: &Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{fence, AtomicU32, Ordering};
    use windows::core::{BOOL, GUID, HRESULT, IUnknown, IUnknown_Vtbl, Interface, PCWSTR};
    use windows::Win32::Foundation::{
        DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, E_NOINTERFACE, E_POINTER,
        HWND, S_OK,
    };
    use windows::Win32::System::Com::{CoTaskMemFree, IDataObject};
    use windows::Win32::System::Ole::{
        DoDragDrop, IDropSource, IDropSource_Vtbl, OleInitialize, OleUninitialize, DROPEFFECT,
        DROPEFFECT_COPY,
    };
    use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::UI::Shell::{IShellFolder, SHBindToParent, SHParseDisplayName};

    #[repr(C)]
    struct SimpleDropSource {
        vtbl: *const IDropSource_Vtbl,
        ref_count: AtomicU32,
    }

    unsafe extern "system" fn query_interface(
        this: *mut c_void,
        iid: *const GUID,
        interface: *mut *mut c_void,
    ) -> HRESULT {
        if interface.is_null() {
            return E_POINTER;
        }
        if iid.is_null() {
            *interface = std::ptr::null_mut();
            return E_NOINTERFACE;
        }
        let target = &*iid;
        if *target == IUnknown::IID || *target == IDropSource::IID {
            add_ref(this);
            *interface = this;
            S_OK
        } else {
            *interface = std::ptr::null_mut();
            E_NOINTERFACE
        }
    }

    unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
        let obj = &*(this as *const SimpleDropSource);
        obj.ref_count.fetch_add(1, Ordering::Relaxed) + 1
    }

    unsafe extern "system" fn release(this: *mut c_void) -> u32 {
        let obj = &*(this as *const SimpleDropSource);
        let prev = obj.ref_count.fetch_sub(1, Ordering::Release);
        if prev == 1 {
            fence(Ordering::Acquire);
            drop(Box::from_raw(this as *mut SimpleDropSource));
            0
        } else {
            prev.saturating_sub(1)
        }
    }

    unsafe extern "system" fn query_continue_drag(
        _this: *mut c_void,
        fescapepressed: BOOL,
        grfkeystate: MODIFIERKEYS_FLAGS,
    ) -> HRESULT {
        if fescapepressed.as_bool() {
            return DRAGDROP_S_CANCEL;
        }
        if (grfkeystate.0 & MK_LBUTTON.0) == 0 {
            return DRAGDROP_S_DROP;
        }
        S_OK
    }

    unsafe extern "system" fn give_feedback(
        _this: *mut c_void,
        _dweffect: DROPEFFECT,
    ) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }

    static SIMPLE_DROP_SOURCE_VTBL: IDropSource_Vtbl = IDropSource_Vtbl {
        base__: IUnknown_Vtbl {
            QueryInterface: query_interface,
            AddRef: add_ref,
            Release: release,
        },
        QueryContinueDrag: query_continue_drag,
        GiveFeedback: give_feedback,
    };

    let clean_path = path.to_string_lossy().replace("\\\\?\\", "");
    let wide: Vec<u16> = std::ffi::OsStr::new(&clean_path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let ole_ok = OleInitialize(None).is_ok();
        let outcome = (|| -> Result<(), String> {
            let mut pidl = std::ptr::null_mut();
            SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None)
                .map_err(|e| format!("SHParseDisplayName failed: {e}"))?;
            if pidl.is_null() {
                return Err("Could not resolve shell item for drag".to_string());
            }
            let mut child_pidl = std::ptr::null_mut();
            let parent_res: windows::core::Result<IShellFolder> =
                SHBindToParent(pidl, Some(&mut child_pidl));
            let res = (|| -> Result<(), String> {
                let parent = parent_res.map_err(|e| format!("SHBindToParent failed: {e}"))?;
                let child_list = [child_pidl as *const _];
                let data_object: IDataObject = parent
                    .GetUIObjectOf(HWND::default(), &child_list, None)
                    .map_err(|e| format!("GetUIObjectOf(IDataObject) failed: {e}"))?;
                let raw_drop_source = Box::into_raw(Box::new(SimpleDropSource {
                    vtbl: &SIMPLE_DROP_SOURCE_VTBL,
                    ref_count: AtomicU32::new(1),
                }));
                let drop_source = IDropSource::from_raw(raw_drop_source as *mut c_void);
                let mut effect = DROPEFFECT(0);
                let _ = DoDragDrop(&data_object, &drop_source, DROPEFFECT_COPY, &mut effect);
                Ok(())
            })();
            CoTaskMemFree(Some(pidl as *const c_void));
            res
        })();
        if ole_ok {
            OleUninitialize();
        }
        outcome
    }
}

#[cfg(not(target_os = "windows"))]
pub fn start_native_file_drag(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn resolves_only_exports_and_covers_inside_project() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("clickvideo-drag-{nanos}"));
        let proj = root.join("proj_drag");
        fs::create_dir_all(proj.join("exports")).unwrap();
        fs::create_dir_all(proj.join("covers/renders")).unwrap();
        fs::create_dir_all(proj.join("frames")).unwrap();
        fs::write(proj.join("project.json"), serde_json::to_vec(&json!({ "projectId": "proj_drag" })).unwrap()).unwrap();
        fs::write(proj.join("exports/demo.mp4"), b"mp4").unwrap();
        fs::write(proj.join("covers/renders/16x9.png"), b"png").unwrap();
        fs::write(proj.join("frames/step.png"), b"frame").unwrap();

        assert!(resolve_safe_export_file(&root, "proj_drag", "exports/demo.mp4").is_ok());
        assert!(resolve_safe_export_file(&root, "proj_drag", "covers/renders/16x9.png").is_ok());
        assert!(resolve_safe_export_file(&root, "proj_drag", "frames/step.png").is_err());
        assert!(resolve_safe_export_file(&root, "proj_drag", "project.json").is_err());
        assert!(resolve_safe_export_file(&root, "proj_drag", "exports/../project.json").is_err());
        assert!(resolve_safe_export_file(&root, "../escape", "exports/demo.mp4").is_err());

        let _ = fs::remove_dir_all(root);
    }
}
