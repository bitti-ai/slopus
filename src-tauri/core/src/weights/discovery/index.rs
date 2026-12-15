//! Optional local search indexes. No template URLs or user strings are sent
//! to the search provider. Every result is checked again by the local walker.
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
fn providers() -> Vec<Command> {
    use std::{env, os::windows::process::CommandExt, path::PathBuf};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut commands = Vec::new();
    // es.exe is a generic name. Only run it from an Everything installation.
    let everything = ["ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|dir| PathBuf::from(dir).join("Everything"))
        .filter(|dir| dir.join("Everything.exe").is_file())
        .map(|dir| dir.join("es.exe"))
        .find(|path| path.is_file());
    if let Some(exe) = everything {
        let mut command = Command::new(exe);
        command.creation_flags(CREATE_NO_WINDOW).args([
            "-timeout",
            "500",
            "-n",
            "25000",
            "-full-path",
            "ext:safetensor;safetensors",
        ]);
        commands.push(command);
    }
    if let Some(root) = env::var_os("SystemRoot") {
        let exe = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let mut command = Command::new(exe);
        command.creation_flags(CREATE_NO_WINDOW)
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$connection = [System.Data.OleDb.OleDbConnection]::new("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
$connection.Open()
$query = $connection.CreateCommand()
$query.CommandText = "SELECT TOP 25000 System.ItemPathDisplay FROM SYSTEMINDEX WHERE SCOPE='file:' AND (System.FileExtension='.safetensors' OR System.FileExtension='.safetensor')"
$rows = $query.ExecuteReader()
while ($rows.Read()) { [Console]::WriteLine($rows.GetString(0)) }
$connection.Close()
"#]);
        commands.push(command);
    }
    commands
}

#[cfg(not(windows))]
fn providers() -> Vec<Command> {
    let mut commands = Vec::new();
    if let Some(exe) = ["/usr/bin/plocate", "/usr/bin/locate"]
        .into_iter()
        .find(|p| Path::new(p).is_file())
    {
        // A single substring handles both extensions on plocate and mlocate.
        // NUL delimiters keep newlines in filenames intact.
        let mut command = Command::new(exe);
        command.args(["-0", "-i", "-b", "-l", "25000", ".safetensor"]);
        commands.push(command);
    }
    commands
}

fn query(mut command: Command, cancel: &AtomicBool) -> Option<Vec<u8>> {
    let mut child = command
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(8 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let started = Instant::now();
    let success = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None)
                if !cancel.load(Ordering::Relaxed)
                    && started.elapsed() < Duration::from_secs(2) =>
            {
                thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let bytes = reader.join().ok()?.ok()?;
    success.then_some(bytes)
}

fn paths(bytes: &[u8], separator: u8) -> impl Iterator<Item = &Path> {
    bytes
        .split(move |b| *b == separator)
        .filter_map(move |row| {
            let row = if separator == b'\n' {
                row.strip_suffix(b"\r").unwrap_or(row)
            } else {
                row
            };
            let path = Path::new(std::str::from_utf8(row).ok()?);
            super::stem(path.file_name()?.to_str()?)?;
            path.is_absolute().then_some(path)
        })
}

pub(super) fn search(cancel: &AtomicBool, mut visit: impl FnMut(&Path) -> bool) {
    for command in providers() {
        if cancel.load(Ordering::Relaxed) {
            return;
        }
        let Some(bytes) = query(command, cancel) else {
            continue;
        };
        for path in paths(&bytes, if cfg!(windows) { b'\n' } else { 0 }) {
            if cancel.load(Ordering::Relaxed) || !visit(path) {
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_absolute_safetensors_are_candidates() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("model name.SAFETENSORS");
        let rows = format!(
            "other.safetensors\r\n{}.part\r\n{}\r\n",
            file.display(),
            file.display()
        );
        assert_eq!(
            paths(rows.as_bytes(), b'\n').collect::<Vec<_>>(),
            [file.as_path()]
        );
        let rows = format!("{}\0relative.safetensor\0", file.display());
        assert_eq!(
            paths(rows.as_bytes(), 0).collect::<Vec<_>>(),
            [file.as_path()]
        );
    }
}
