use std::time::Duration;

pub trait ActivitySource: Send {
    fn idle_duration(&self) -> Duration;

    fn is_active(&self, threshold: Duration) -> bool {
        self.idle_duration() <= threshold
    }

    /// Whether the session is locked; a locked session is never active
    /// (v0.5.2). Unknown counts as unlocked.
    fn is_locked(&self) -> bool {
        false
    }
}

#[derive(Debug, Default)]
pub struct WindowsActivitySource;

fn idle_duration_from_ticks(now_ticks: u64, last_input_ticks: u32) -> Duration {
    /// A last-input stamp up to this far ahead of the tick read is fresh input,
    /// not 49 days of wrapped idle (as aw-watcher-afk does).
    const INPUT_AHEAD_TOLERANCE_MS: u32 = 60_000;

    let now_ticks = now_ticks as u32;
    let ahead = last_input_ticks.wrapping_sub(now_ticks);
    if ahead <= INPUT_AHEAD_TOLERANCE_MS {
        return Duration::ZERO;
    }
    Duration::from_millis(u64::from(now_ticks.wrapping_sub(last_input_ticks)))
}

/// `WTSINFOEX_LEVEL1_W::SessionFlags`: only `WTS_SESSIONSTATE_LOCK` (0) is
/// locked; `WTS_SESSIONSTATE_UNLOCK` (1) and `WTS_SESSIONSTATE_UNKNOWN` (-1) are not.
fn session_flags_mean_locked(flags: i32) -> bool {
    flags == 0
}

#[cfg(target_os = "windows")]
impl ActivitySource for WindowsActivitySource {
    fn idle_duration(&self) -> Duration {
        use windows_sys::Win32::System::SystemInformation::GetTickCount64;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

        unsafe {
            let mut info = LASTINPUTINFO {
                cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
                dwTime: 0,
            };

            if GetLastInputInfo(&mut info) == 0 {
                return Duration::ZERO;
            }

            let now = GetTickCount64();
            idle_duration_from_ticks(now, info.dwTime)
        }
    }

    /// Reads only the session's lock flag; a failed query counts as unlocked.
    fn is_locked(&self) -> bool {
        use windows_sys::Win32::System::RemoteDesktop::{
            WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
            WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
        };

        unsafe {
            let mut buffer: windows_sys::core::PWSTR = std::ptr::null_mut();
            let mut bytes = 0u32;
            if WTSQuerySessionInformationW(
                WTS_CURRENT_SERVER_HANDLE,
                WTS_CURRENT_SESSION,
                WTSSessionInfoEx,
                &mut buffer,
                &mut bytes,
            ) == 0
                || buffer.is_null()
            {
                return false;
            }
            let locked = bytes as usize >= std::mem::size_of::<WTSINFOEXW>() && {
                let info = std::ptr::read_unaligned(buffer as *const WTSINFOEXW);
                info.Level == 1 && session_flags_mean_locked(info.Data.WTSInfoExLevel1.SessionFlags)
            };
            WTSFreeMemory(buffer.cast());
            locked
        }
    }
}

#[cfg(not(target_os = "windows"))]
impl ActivitySource for WindowsActivitySource {
    fn idle_duration(&self) -> Duration {
        Duration::ZERO
    }
}

#[cfg(test)]
mod tests {
    use super::{idle_duration_from_ticks, session_flags_mean_locked};
    use std::time::Duration;

    #[test]
    fn only_the_lock_flag_means_locked() {
        // WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNLOCK, WTS_SESSIONSTATE_UNKNOWN.
        assert!(session_flags_mean_locked(0));
        assert!(!session_flags_mean_locked(1));
        assert!(!session_flags_mean_locked(-1));
        assert!(!session_flags_mean_locked(2));
    }

    #[test]
    fn idle_duration_uses_wrapping_32_bit_tick_math() {
        let now_after_wrap = u64::from(u32::MAX) + 11;

        assert_eq!(
            idle_duration_from_ticks(now_after_wrap, u32::MAX - 9),
            Duration::from_millis(20)
        );
    }

    #[test]
    fn input_stamped_just_after_the_tick_read_is_fresh_input() {
        // The last-input stamp can land a few milliseconds after the tick count
        // was read; wrapping would turn that into ~49 days idle and take back a
        // whole stretch of 活跃 (v0.5.2).
        assert_eq!(idle_duration_from_ticks(1_000, 1_003), Duration::ZERO);
        assert_eq!(idle_duration_from_ticks(1_000, 61_000), Duration::ZERO);
    }
}
