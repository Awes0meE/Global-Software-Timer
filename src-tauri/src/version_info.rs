//! The `CompanyName` of an executable's version resource (v0.5.2). Read only
//! to tell two programs with the same file name apart; never stored.

/// The trimmed `CompanyName` of the executable at `path`, or `None` when the
/// path is not on a lettered local disk, the file is missing, or it carries
/// no company.
pub fn company_name(path: &str) -> Option<String> {
    let path = path.trim();
    if !crate::local_path::is_local_drive_path(path) || !is_local_disk(path) {
        return None;
    }
    read_company_name(path)
        .map(|company| company.trim().to_string())
        .filter(|company| !company.is_empty())
}

/// Whether the drive of a lettered path is a fixed or removable disk. A
/// mapped network drive (or a CD) is left alone: reading it can block for a
/// network timeout, and this runs inside a tracker tick.
#[cfg(windows)]
fn is_local_disk(path: &str) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    // From `Win32_System_WindowsProgramming`, not enabled for two constants.
    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;

    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let Some(root) = path.get(..3) else {
        return false;
    };
    let root = root.replace('/', "\\");
    let root: Vec<u16> = root.encode_utf16().chain(Some(0)).collect();
    // SAFETY: `root` is a NUL-terminated `X:\` that outlives the call.
    let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
    matches!(kind, DRIVE_REMOVABLE | DRIVE_FIXED)
}

#[cfg(not(windows))]
fn is_local_disk(_path: &str) -> bool {
    false
}

#[cfg(windows)]
fn read_company_name(path: &str) -> Option<String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }

    /// `count` UTF-16 units from `value`, read one by one whatever its alignment.
    fn units(value: *const c_void, count: usize) -> Vec<u16> {
        // SAFETY: the caller passes a pointer into the version block and a
        // count VerQueryValueW reported for it.
        (0..count)
            .map(|index| unsafe { value.cast::<u16>().add(index).read_unaligned() })
            .collect()
    }

    let file = wide(path);
    let mut handle = 0u32;
    // SAFETY: `file` is NUL-terminated and outlives the call.
    let size = unsafe { GetFileVersionInfoSizeW(file.as_ptr(), &mut handle) };
    if size == 0 {
        return None;
    }
    // u16 elements keep the block 2-byte aligned, as its UTF-16 text expects.
    let mut data = vec![0u16; (size as usize).div_ceil(2)];
    // SAFETY: `data` holds at least `size` bytes.
    let read =
        unsafe { GetFileVersionInfoW(file.as_ptr(), 0, size, data.as_mut_ptr().cast::<c_void>()) };
    if read == 0 {
        return None;
    }

    let query = |sub_block: &str| -> Option<(*const c_void, u32)> {
        let sub_block = wide(sub_block);
        let mut value: *mut c_void = std::ptr::null_mut();
        let mut length = 0u32;
        // SAFETY: `data` is the block GetFileVersionInfoW filled; the returned
        // pointer points into it and is only read while `data` lives.
        let found = unsafe {
            VerQueryValueW(
                data.as_ptr().cast::<c_void>(),
                sub_block.as_ptr(),
                &mut value,
                &mut length,
            )
        };
        (found != 0 && !value.is_null() && length > 0).then_some((value.cast_const(), length))
    };

    // Each translation is a (language, code page) pair of u16; `length` is in bytes.
    let mut translations = Vec::new();
    if let Some((value, length)) = query(r"\VarFileInfo\Translation") {
        let pairs = units(value, length as usize / 4 * 2);
        translations.extend(pairs.chunks_exact(2).map(|pair| (pair[0], pair[1])));
    }
    // Common fallbacks when the table is missing or lists no CompanyName.
    translations.extend([(0x0409, 0x04b0), (0x0409, 0x04e4), (0x0000, 0x04b0)]);

    for (language, code_page) in translations {
        let sub_block = format!(r"\StringFileInfo\{language:04x}{code_page:04x}\CompanyName");
        if let Some((value, length)) = query(&sub_block) {
            // A string value's `length` counts UTF-16 units, the last one NUL.
            let units = units(value, length as usize);
            let end = units
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(units.len());
            let company = String::from_utf16_lossy(&units[..end]);
            if !company.trim().is_empty() {
                return Some(company);
            }
        }
    }
    None
}

#[cfg(not(windows))]
fn read_company_name(_path: &str) -> Option<String> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_windows_executable_names_its_company_and_a_missing_one_none() {
        let windows = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let notepad = format!(r"{windows}\System32\notepad.exe");
        assert_eq!(
            company_name(&notepad).as_deref(),
            Some("Microsoft Corporation")
        );
        assert_eq!(company_name(r"X:\Missing\nothing-here.exe"), None);
        assert_eq!(company_name(r"\\server\share\tool.exe"), None);
        assert_eq!(company_name(""), None);
    }

    #[test]
    fn only_fixed_or_removable_disks_are_read() {
        let windows = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        assert!(is_local_disk(&format!(r"{windows}\System32\notepad.exe")));
        assert!(!is_local_disk("C:"));
    }
}
