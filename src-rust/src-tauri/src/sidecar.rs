//! Finds Node.js and `bin/slipdex.mjs`, launches Slipdex Studio as a child process owned by
//! this shell, and stops it again on quit.
//!
//! The child runs `slipdex ui --stdio-control --port 0`: a private server on an ephemeral
//! loopback port that never reads or writes the shared `studio-runtime.json` singleton file.
//! It prints one JSON line with a one-time `launchUrl`, accepts `open-browser` lines on stdin,
//! and shuts down gracefully when stdin closes. A Windows Job Object kills it if this process
//! dies without a clean quit.

use serde::{Deserialize, Serialize};
use std::env;
use std::ffi::OsString;
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Url;

pub const MIN_NODE_VERSION: (u32, u32, u32) = (22, 13, 0);
pub const INSTALL_COMMAND: &str = "npm install -g git+https://github.com/phosphorhouse/slipdex.git";
pub const NODE_DOWNLOAD_URL: &str = "https://nodejs.org";

const STARTUP_TIMEOUT: Duration = Duration::from_secs(25);
const GRACEFUL_EXIT_TIMEOUT: Duration = Duration::from_secs(5);
const STDERR_TAIL_BYTES: usize = 4096;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Parses `node --version` output such as `v24.11.1` into `(major, minor, patch)`.
pub fn parse_node_version(raw: &str) -> Option<(u32, u32, u32)> {
    let trimmed = raw.trim();
    let text = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let mut parts = text.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    // Pre-release builds append a suffix to the patch number, for example `0-nightly2026`.
    let patch_digits: String = parts.next()?.chars().take_while(char::is_ascii_digit).collect();
    let patch = patch_digits.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn node_version_supported(raw: &str) -> bool {
    parse_node_version(raw).is_some_and(|version| version >= MIN_NODE_VERSION)
}

/// Accepts only plain HTTP URLs on 127.0.0.1 or [::1] without credentials.
pub fn validate_loopback_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw.trim()).map_err(|e| format!("Invalid URL: {e}"))?;
    if url.scheme() != "http" {
        return Err(format!("Refusing non-HTTP URL scheme \"{}\"", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Refusing URL with embedded credentials".to_string());
    }
    match url.host_str() {
        Some("127.0.0.1") | Some("[::1]") => Ok(url),
        other => Err(format!("Refusing non-loopback host {other:?}")),
    }
}

/// True when the main window may load `url`: the bundled splash page, or the Studio server this
/// shell spawned on `127.0.0.1:<studio_port>`. Nothing else on loopback is allowed, and before
/// a server is running (`studio_port == 0`) only the splash page is.
pub fn is_allowed_navigation(url: &Url, studio_port: u16) -> bool {
    if is_bundled_app_url(url) {
        return true;
    }
    studio_port != 0
        && validate_loopback_url(url.as_str()).is_ok()
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(studio_port)
}

/// True for the bundled splash page origin that Tauri serves from `dist/`.
pub fn is_bundled_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolveError {
    /// `SLIPDEX_BIN` is set but does not point at `slipdex.mjs` or a Slipdex package folder.
    InvalidOverride(PathBuf),
    NotFound { searched: Vec<PathBuf> },
}

impl fmt::Display for ResolveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidOverride(path) => write!(
                f,
                "SLIPDEX_BIN points to {}, which is not slipdex.mjs or a Slipdex folder.",
                path.display()
            ),
            Self::NotFound { searched } => {
                write!(f, "Could not find bin/slipdex.mjs. Searched:")?;
                for dir in searched {
                    write!(f, "\n  {}", dir.display())?;
                }
                Ok(())
            }
        }
    }
}

/// Returns `<root>/bin/slipdex.mjs` when `root` looks like a Slipdex package folder.
fn script_in_package(root: &Path) -> Option<PathBuf> {
    let script = root.join("bin").join("slipdex.mjs");
    (script.is_file() && root.join("src").join("server.mjs").is_file()).then_some(script)
}

/// Resolution order:
/// 1. `SLIPDEX_BIN` (path to `slipdex.mjs` or to a Slipdex folder). A bad override is an error,
///    never a silent fallback.
/// 2. The folder holding `Slipdex.exe` and up to four parents (portable zip and repo builds).
/// 3. Global npm package folders.
pub fn resolve_slipdex_script(
    env_override: Option<OsString>,
    exe_dir: Option<&Path>,
    global_package_dirs: &[PathBuf],
) -> Result<PathBuf, ResolveError> {
    if let Some(raw) = env_override.filter(|value| !value.is_empty()) {
        let path = PathBuf::from(raw);
        if path.is_file() && path.file_name().is_some_and(|name| name == "slipdex.mjs") {
            return Ok(path);
        }
        return script_in_package(&path).ok_or(ResolveError::InvalidOverride(path));
    }

    let mut searched = Vec::new();
    if let Some(dir) = exe_dir {
        for candidate in dir.ancestors().take(5) {
            if let Some(script) = script_in_package(candidate) {
                return Ok(script);
            }
            searched.push(candidate.to_path_buf());
        }
    }
    for candidate in global_package_dirs {
        if let Some(script) = script_in_package(candidate) {
            return Ok(script);
        }
        searched.push(candidate.clone());
    }
    Err(ResolveError::NotFound { searched })
}

/// Global npm install locations for the `slipdex` package, given the Node binary in use.
pub fn global_package_dirs(node: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(app_data) = env::var_os("APPDATA") {
        dirs.push(PathBuf::from(app_data).join("npm").join("node_modules").join("slipdex"));
    }
    if let Some(node_dir) = node.and_then(Path::parent) {
        // Windows installs (and nvm-windows) put global packages next to node.exe;
        // Unix prefixes use <prefix>/lib/node_modules.
        dirs.push(node_dir.join("node_modules").join("slipdex"));
        if let Some(prefix) = node_dir.parent() {
            dirs.push(prefix.join("lib").join("node_modules").join("slipdex"));
        }
    }
    dirs
}

/// Strips the `\\?\` prefix that `canonicalize` adds on Windows, which Node.js cannot resolve.
fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    if let Some(text) = path.to_str() {
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(stripped) = text.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path
}

fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn node_candidates() -> Vec<PathBuf> {
    let exe_name = if cfg!(windows) { "node.exe" } else { "node" };
    let mut found: Vec<PathBuf> = env::var_os("PATH")
        .map(|paths| env::split_paths(&paths).map(|dir| dir.join(exe_name)).collect())
        .unwrap_or_default();
    if cfg!(windows) {
        for var in ["ProgramFiles", "LOCALAPPDATA"] {
            if let Some(base) = env::var_os(var) {
                let base = PathBuf::from(base);
                let install = if var == "LOCALAPPDATA" { base.join("Programs") } else { base };
                found.push(install.join("nodejs").join(exe_name));
            }
        }
    }
    found.retain(|path| path.is_file());
    found
}

fn probe_node_version(node: &Path) -> Option<String> {
    let mut cmd = Command::new(node);
    cmd.arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    hide_console(&mut cmd);
    let output = cmd.output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Returns the first Node.js binary that satisfies `MIN_NODE_VERSION`.
pub fn resolve_node() -> Result<PathBuf, StartupError> {
    let mut too_old: Option<String> = None;
    for candidate in node_candidates() {
        let Some(version) = probe_node_version(&candidate) else { continue };
        if node_version_supported(&version) {
            return Ok(candidate);
        }
        too_old.get_or_insert(format!("{version} at {}", candidate.display()));
    }
    let detail = match too_old {
        Some(found) => format!("Found Node.js {found}, which is older than 22.13.0."),
        None => "Node.js was not found on PATH or in the standard install folders.".to_string(),
    };
    Err(StartupError::new(StartupErrorKind::NodeMissing, detail))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum StartupErrorKind {
    NodeMissing,
    SlipdexMissing,
    LaunchFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StartupError {
    pub kind: StartupErrorKind,
    pub detail: String,
}

impl StartupError {
    pub fn new(kind: StartupErrorKind, detail: impl Into<String>) -> Self {
        Self { kind, detail: detail.into() }
    }
}

/// First stdout line printed by `slipdex ui --json`.
#[derive(Debug, Deserialize)]
struct StudioStarted {
    port: u16,
    #[serde(rename = "launchUrl")]
    launch_url: String,
}

/// Validates the CLI's startup line: the launch URL must be loopback, on the reported port,
/// and point at a `/launch/<code>` path.
fn parse_started_line(line: &str) -> Result<(u16, Url), String> {
    let started: StudioStarted =
        serde_json::from_str(line.trim()).map_err(|e| format!("Unexpected Studio output: {e}"))?;
    let url = validate_loopback_url(&started.launch_url)?;
    if url.port() != Some(started.port) || !url.path().starts_with("/launch/") {
        return Err("Studio launch URL does not match its reported port and path".to_string());
    }
    Ok((started.port, url))
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    };

    /// Kills the assigned process when the last handle closes, including when this shell crashes.
    pub struct KillOnCloseJob(HANDLE);

    // SAFETY: the job handle is a kernel handle owned exclusively by this struct.
    unsafe impl Send for KillOnCloseJob {}

    impl KillOnCloseJob {
        pub fn assign(child: &Child) -> Option<Self> {
            // SAFETY: plain Win32 calls with a zero-initialized struct and handles we own.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let job = Self(handle);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                // Silent breakaway keeps browsers that Node opens for "Open in Browser" out of
                // the job, so quitting Slipdex never closes the user's browser.
                info.BasicLimitInformation.LimitFlags =
                    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
                let configured = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if configured == 0 || AssignProcessToJobObject(handle, child.as_raw_handle() as HANDLE) == 0 {
                    return None;
                }
                Some(job)
            }
        }
    }

    impl Drop for KillOnCloseJob {
        fn drop(&mut self) {
            // SAFETY: closing the job handle we created exactly once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

/// A running Studio server owned by this shell.
pub struct StudioProcess {
    child: Child,
    stdin: Option<ChildStdin>,
    #[cfg(windows)]
    _job: Option<job::KillOnCloseJob>,
    pub port: u16,
    pub launch_url: Url,
}

impl StudioProcess {
    pub fn is_running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Asks Studio to open a fresh one-time launch link in the default browser.
    pub fn open_in_browser(&mut self) -> Result<(), String> {
        let stdin = self.stdin.as_mut().ok_or("Studio is shutting down")?;
        stdin
            .write_all(b"open-browser\n")
            .and_then(|()| stdin.flush())
            .map_err(|e| format!("Studio control pipe closed: {e}"))
    }

    /// Closes the control pipe so Studio shuts down cleanly, then force-kills after a timeout.
    pub fn shutdown(&mut self) {
        drop(self.stdin.take());
        let deadline = Instant::now() + GRACEFUL_EXIT_TIMEOUT;
        while Instant::now() < deadline {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for StudioProcess {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// CLI arguments for the private Studio server. No `--singleton`: the shell never attaches to or
/// replaces a Studio started elsewhere, and port 0 lets the OS pick a free loopback port.
const STUDIO_ARGS: [&str; 8] = ["ui", "--stdio-control", "--port", "0", "--idle-timeout", "0", "--no-open", "--json"];

fn spawn_studio(node: &Path, script: &Path) -> Result<StudioProcess, StartupError> {
    let package_root = script.parent().and_then(Path::parent).unwrap_or(Path::new("."));
    let mut cmd = Command::new(node);
    cmd.arg(script).args(STUDIO_ARGS);
    cmd.current_dir(package_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| {
        StartupError::new(StartupErrorKind::LaunchFailed, format!("Could not start Node.js: {e}"))
    })?;
    #[cfg(windows)]
    let job = job::KillOnCloseJob::assign(&child);

    let stderr_tail = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&stderr_tail);
        thread::spawn(move || {
            let mut buf = [0u8; 1024];
            let mut reader = stderr;
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                if let Ok(mut text) = tail.lock() {
                    text.push_str(&String::from_utf8_lossy(&buf[..n]));
                    if text.len() > STDERR_TAIL_BYTES {
                        let cut = text.len() - STDERR_TAIL_BYTES;
                        let boundary = (cut..text.len()).find(|&i| text.is_char_boundary(i)).unwrap_or(0);
                        text.drain(..boundary);
                    }
                }
            }
        });
    }

    // Forward the first stdout line, then keep draining so the pipe never fills up.
    let (line_tx, line_rx) = mpsc::channel::<String>();
    if let Some(stdout) = child.stdout.take() {
        thread::spawn(move || {
            let mut lines = BufReader::new(stdout).lines();
            if let Some(Ok(first)) = lines.next() {
                let _ = line_tx.send(first);
            }
            for _ in lines {}
        });
    }

    let fail = |child: &mut Child, detail: String| {
        let _ = child.kill();
        let _ = child.wait();
        let tail = stderr_tail.lock().map(|t| t.trim().to_string()).unwrap_or_default();
        let detail = if tail.is_empty() { detail } else { format!("{detail}\n{tail}") };
        StartupError::new(StartupErrorKind::LaunchFailed, detail)
    };

    let line = match line_rx.recv_timeout(STARTUP_TIMEOUT) {
        Ok(line) => line,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            return Err(fail(&mut child, format!("Studio did not start within {}s.", STARTUP_TIMEOUT.as_secs())));
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            // Stdout closed without output: the CLI exited. Give stderr a moment to drain.
            let status = child.wait().map(|s| s.to_string()).unwrap_or_default();
            thread::sleep(Duration::from_millis(150));
            return Err(fail(&mut child, format!("Slipdex exited before Studio started ({status}).")));
        }
    };
    let (port, launch_url) = match parse_started_line(&line) {
        Ok(started) => started,
        Err(reason) => return Err(fail(&mut child, reason)),
    };
    Ok(StudioProcess {
        stdin: child.stdin.take(),
        child,
        #[cfg(windows)]
        _job: job,
        port,
        launch_url,
    })
}

/// Starts a private Studio server on an ephemeral loopback port.
pub fn launch_studio() -> Result<StudioProcess, StartupError> {
    let node = resolve_node()?;
    let exe_dir = env::current_exe()
        .ok()
        .and_then(|exe| exe.canonicalize().ok())
        .map(strip_verbatim_prefix)
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    let script = resolve_slipdex_script(env::var_os("SLIPDEX_BIN"), exe_dir.as_deref(), &global_package_dirs(Some(&node)))
        .map_err(|e| StartupError::new(StartupErrorKind::SlipdexMissing, e.to_string()))?;

    spawn_studio(&node, &script)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn node_version_boundary_is_22_13_0() {
        assert!(!node_version_supported("v22.12.9"));
        assert!(node_version_supported("v22.13.0"));
        assert!(node_version_supported("v22.13.0\r\n"));
        assert!(node_version_supported("v24.11.1"));
        assert!(!node_version_supported("v20.18.0"));
        assert!(!node_version_supported("v21.99.99"));
        assert!(node_version_supported("v23.0.0"));
        assert_eq!(parse_node_version("v25.0.0-nightly2026"), Some((25, 0, 0)));
    }

    #[test]
    fn node_version_rejects_garbage() {
        for raw in ["", "v", "node", "v22", "v22.13", "v22.x.0", "22.13.0.1", "vv22.13.0", "-22.13.0"] {
            assert_eq!(parse_node_version(raw), None, "{raw:?} must not parse");
            assert!(!node_version_supported(raw));
        }
    }

    #[test]
    fn loopback_validation_accepts_only_local_http() {
        for ok in [
            "http://127.0.0.1:4177/launch/abc",
            "http://[::1]:4377/",
            "http://127.0.0.1:65535/launch/AbC_d-1",
        ] {
            assert!(validate_loopback_url(ok).is_ok(), "{ok} should be accepted");
        }
        for bad in [
            "https://evil.com",
            "http://127.0.0.1.evil.com:4177/launch/abc",
            "http://evil.com@127.0.0.1.evil.com/",
            "http://user:pass@127.0.0.1:4177/",
            "https://127.0.0.1:4177/",
            "http://localhost:4177/",
            "http://0.0.0.0:4177/",
            "http://192.168.1.10:4177/",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "not a url",
            "",
        ] {
            assert!(validate_loopback_url(bad).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn bundled_origin_check_is_exact() {
        let ok = |s: &str| is_bundled_app_url(&Url::parse(s).unwrap());
        assert!(ok("http://tauri.localhost/index.html"));
        assert!(ok("tauri://localhost/"));
        assert!(!ok("http://tauri.localhost.evil.com/"));
        assert!(!ok("http://evil.com/tauri.localhost"));
    }

    #[test]
    fn navigation_is_limited_to_the_splash_and_the_spawned_studio_port() {
        let allowed = |s: &str, port: u16| is_allowed_navigation(&Url::parse(s).unwrap(), port);
        assert!(allowed("http://tauri.localhost/index.html", 0));
        assert!(allowed("http://tauri.localhost/index.html", 51234));
        assert!(allowed("http://127.0.0.1:51234/launch/abcdefghijklmnop", 51234));
        assert!(allowed("http://127.0.0.1:51234/#/settings", 51234));
        // A legacy singleton or any other loopback service on a different port is off limits.
        assert!(!allowed("http://127.0.0.1:4377/", 51234));
        assert!(!allowed("http://127.0.0.1:51235/", 51234));
        // The default HTTP port is not the spawned port, and [::1] is never where Studio binds.
        assert!(!allowed("http://127.0.0.1/", 51234));
        assert!(!allowed("http://[::1]:51234/", 51234));
        // Before Studio has started, no loopback page may load at all.
        assert!(!allowed("http://127.0.0.1:4377/", 0));
        assert!(!allowed("https://127.0.0.1:51234/", 51234));
        assert!(!allowed("http://user:pw@127.0.0.1:51234/", 51234));
        assert!(!allowed("http://localhost:51234/", 51234));
    }

    #[test]
    fn studio_args_request_a_private_ephemeral_server() {
        assert!(STUDIO_ARGS.contains(&"--stdio-control"));
        assert!(!STUDIO_ARGS.contains(&"--singleton"));
        let port_flag = STUDIO_ARGS.iter().position(|arg| *arg == "--port").expect("--port is passed");
        assert_eq!(STUDIO_ARGS[port_flag + 1], "0");
    }

    #[test]
    fn startup_line_must_match_port_and_launch_path() {
        let (port, url) =
            parse_started_line(r#"{"ok":true,"port":4377,"launchUrl":"http://127.0.0.1:4377/launch/abcdefghijklmnop"}"#).unwrap();
        assert_eq!(port, 4377);
        assert_eq!(url.path(), "/launch/abcdefghijklmnop");
        for bad in [
            r#"{"port":4377,"launchUrl":"http://127.0.0.1:4378/launch/abcdefghijklmnop"}"#,
            r#"{"port":4377,"launchUrl":"http://127.0.0.1:4377/"}"#,
            r#"{"port":4377,"launchUrl":"https://evil.com/launch/abcdefghijklmnop"}"#,
            r#"{"port":4377}"#,
            "Slipdex Studio listening on http://127.0.0.1:4377",
        ] {
            assert!(parse_started_line(bad).is_err(), "{bad} should be rejected");
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            static COUNTER: AtomicUsize = AtomicUsize::new(0);
            let dir = env::temp_dir().join(format!(
                "slipdex-shell-test-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn package(&self, name: &str) -> PathBuf {
            let root = self.0.join(name);
            fs::create_dir_all(root.join("bin")).unwrap();
            fs::create_dir_all(root.join("src")).unwrap();
            fs::write(root.join("bin").join("slipdex.mjs"), "").unwrap();
            fs::write(root.join("src").join("server.mjs"), "").unwrap();
            root
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn resolution_prefers_env_then_portable_then_global() {
        let tmp = TempDir::new();
        let env_pkg = tmp.package("env-pkg");
        let portable = tmp.package("portable");
        let exe_dir = portable.join("src-rust").join("target").join("release");
        fs::create_dir_all(&exe_dir).unwrap();
        let global = tmp.package("global");
        let globals = [global.clone()];
        let script = |root: &Path| root.join("bin").join("slipdex.mjs");

        // Env override wins over everything, as a package folder or as the script file itself.
        assert_eq!(
            resolve_slipdex_script(Some(env_pkg.clone().into()), Some(&exe_dir), &globals),
            Ok(script(&env_pkg))
        );
        assert_eq!(
            resolve_slipdex_script(Some(script(&env_pkg).into()), Some(&exe_dir), &globals),
            Ok(script(&env_pkg))
        );
        // Repo layout: the exe sits three folders below the package root.
        assert_eq!(resolve_slipdex_script(None, Some(&exe_dir), &globals), Ok(script(&portable)));
        // Portable zip layout: the exe sits in the package root.
        assert_eq!(resolve_slipdex_script(None, Some(&portable), &globals), Ok(script(&portable)));
        // An empty override is ignored rather than treated as the current directory.
        assert_eq!(resolve_slipdex_script(Some(OsString::new()), Some(&portable), &globals), Ok(script(&portable)));
        // Global npm install is the fallback.
        let lonely = tmp.0.join("lonely");
        fs::create_dir_all(&lonely).unwrap();
        assert_eq!(resolve_slipdex_script(None, Some(&lonely), &globals), Ok(script(&global)));
    }

    #[test]
    fn resolution_reports_structured_errors() {
        let tmp = TempDir::new();
        let lonely = tmp.0.join("lonely");
        fs::create_dir_all(&lonely).unwrap();
        let missing_global = tmp.0.join("no-such-global");

        // A bad override must not fall back to another install.
        let portable = tmp.package("portable");
        assert_eq!(
            resolve_slipdex_script(Some(lonely.clone().into()), Some(&portable), &[]),
            Err(ResolveError::InvalidOverride(lonely.clone()))
        );
        // A half-installed package (no src/server.mjs) does not count.
        let half = tmp.0.join("half");
        fs::create_dir_all(half.join("bin")).unwrap();
        fs::write(half.join("bin").join("slipdex.mjs"), "").unwrap();

        match resolve_slipdex_script(None, Some(&lonely), &[half.clone(), missing_global.clone()]) {
            Err(ResolveError::NotFound { searched }) => {
                assert_eq!(searched.first(), Some(&lonely));
                assert!(searched.contains(&half));
                assert!(searched.contains(&missing_global));
            }
            other => panic!("expected NotFound, got {other:?}"),
        }
    }

    #[test]
    #[cfg(windows)]
    fn strips_windows_verbatim_prefix() {
        assert_eq!(strip_verbatim_prefix(PathBuf::from(r"\\?\C:\slipdex")), PathBuf::from(r"C:\slipdex"));
        assert_eq!(
            strip_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share\slipdex")),
            PathBuf::from(r"\\server\share\slipdex")
        );
        assert_eq!(strip_verbatim_prefix(PathBuf::from(r"C:\slipdex")), PathBuf::from(r"C:\slipdex"));
    }
}
