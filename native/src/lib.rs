use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};

static CHILD_PID: AtomicU32 = AtomicU32::new(0);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|_app| {
            // Spawn the bundled FastAPI/demucs backend (PyInstaller sidecar)
            // unless something is already serving on port 8010 (e.g. a dev
            // server started manually). The child is killed on app exit.
            if !backend_running() {
                // Port is free: clean up any sidecar orphaned by a previous
                // crash or force-quit before spawning a fresh one.
                kill_orphaned_sidecars();
                if let Some(path) = find_sidecar() {
                    if let Ok(child) = Command::new(path).spawn() {
                        CHILD_PID.store(child.id(), Ordering::SeqCst);
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Stem Splitter")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                let pid = CHILD_PID.swap(0, Ordering::SeqCst);
                if pid != 0 {
                    // Use kill(2) directly instead of spawning /bin/kill:
                    // `Command::new` can fail late during teardown (e.g. file
                    // descriptor limits) and leave the sidecar orphaned.
                    unsafe {
                        libc::kill(pid as i32, libc::SIGTERM);
                    }
                }
            }
        });
}

/// Terminate any leftover sidecar from a previous run that crashed or was
/// force-quit, so we never stack multiple backends on port 8010.
fn kill_orphaned_sidecars() {
    let my_pid = std::process::id();
    if let Ok(output) = Command::new("/bin/ps")
        .args(["-eo", "pid=,command="])
        .output()
    {
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
            let line = line.trim();
            if !line.contains("stem-splitter-backend/stem-splitter-backend") {
                continue;
            }
            if let Some(pid_str) = line.split_whitespace().next() {
                if let Ok(pid) = pid_str.parse::<u32>() {
                    if pid != my_pid {
                        unsafe {
                            libc::kill(pid as i32, libc::SIGTERM);
                        }
                    }
                }
            }
        }
        // Give the old backend a moment to release port 8010.
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
}

/// True if something is already listening on 127.0.0.1:8010.
fn backend_running() -> bool {
    use std::net::{SocketAddr, TcpStream};
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], 8010)),
        std::time::Duration::from_millis(300),
    )
    .is_ok()
}

/// Locate the sidecar executable inside the app bundle.
/// Tauri copies `bundle.resources` entries into the bundle's Resources dir
/// preserving their relative paths, so the sidecar lives at
/// `<Resources>/backend-dist/stem-splitter-backend/stem-splitter-backend`.
/// Fall back to the executable's own directory for flat layouts.
fn find_sidecar() -> Option<std::path::PathBuf> {
    const NAME: &str = "stem-splitter-backend";
    let mut candidates = Vec::new();

    // Bundled location: Contents/MacOS/<exe> -> ../Resources/...
    if let Ok(exe) = std::env::current_exe() {
        if let Some(mac_dir) = exe.parent() {
            candidates.push(
                mac_dir
                    .parent()
                    .unwrap_or(mac_dir)
                    .join("Resources")
                    .join("backend-dist")
                    .join(NAME)
                    .join(NAME),
            );
            // Dev / flat layout: sidecar next to the executable.
            candidates.push(mac_dir.join("backend-dist").join(NAME).join(NAME));
            candidates.push(mac_dir.join(NAME).join(NAME));
        }
    }
    // CWD-relative for `cargo run` during development.
    candidates.push(
        std::path::PathBuf::from("backend-dist")
            .join(NAME)
            .join(NAME),
    );

    candidates.into_iter().find(|p| p.is_file())
}
