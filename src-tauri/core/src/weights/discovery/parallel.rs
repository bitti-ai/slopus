//! Bounded directory reads. Workers do not touch the match map or the IPC
//! channel. The coordinator dispatches one folder per idle worker.
use super::*;
use std::{sync::mpsc, thread};

#[derive(Default)]
struct Listing {
    directories: Vec<(PathBuf, bool)>,
    files: Vec<(PathBuf, String, u64)>,
}

fn read(
    directory: PathBuf,
    cancel: &AtomicBool,
    stop: &AtomicBool,
    boundaries: &HashSet<PathBuf>,
) -> Option<Listing> {
    let entries = fs::read_dir(directory).ok()?;
    let mut listing = Listing::default();
    for entry in entries.flatten() {
        if cancel.load(Ordering::Relaxed) || stop.load(Ordering::Relaxed) {
            break;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            if locations::skip_dir(&entry) {
                continue;
            }
            let path = entry.path();
            if !boundaries.contains(&path) {
                listing
                    .directories
                    .push((path, locations::model_dir(&entry.file_name())));
            }
        } else if kind.is_file() || kind.is_symlink() {
            let name = entry.file_name();
            // Avoid converting paths or querying metadata for unrelated files.
            let Some(name) = name.to_str().and_then(stem) else {
                continue;
            };
            if let Some(size) = locations::file_size(&entry, boundaries) {
                listing.files.push((entry.path(), name, size));
            }
        }
    }
    Some(listing)
}

pub(super) fn walk(
    roots: &[PathBuf],
    boundaries: &HashSet<PathBuf>,
    search: &mut Search<'_>,
    progress: &mut impl FnMut(&Scan),
) {
    if roots.is_empty() || search.done() {
        return;
    }
    let count = thread::available_parallelism()
        .map_or(4, usize::from)
        .clamp(2, 6);
    let cancel = search.cancel;
    let stop = AtomicBool::new(false);
    thread::scope(|scope| {
        let (results, receiver) = mpsc::channel();
        let mut workers = Vec::new();
        for worker in 0..count {
            let (send, jobs) = mpsc::channel();
            let results = results.clone();
            let stop = &stop;
            scope.spawn(move || {
                while let Ok(path) = jobs.recv() {
                    let listing = read(path, cancel, stop, boundaries);
                    if results.send((worker, listing)).is_err() {
                        break;
                    }
                }
            });
            workers.push(send);
        }
        drop(results);
        let mut idle: Vec<_> = (0..count).collect();
        let mut priority = roots.iter().rev().cloned().collect::<Vec<_>>();
        let mut remaining = Vec::new();
        let mut last_update = Instant::now();
        while !search.done() {
            while !idle.is_empty() {
                let Some(dir) = priority.pop().or_else(|| remaining.pop()) else {
                    break;
                };
                let worker = idle.pop().unwrap();
                workers[worker].send(dir).expect("folder reader is running");
            }
            if idle.len() == count {
                break;
            }
            if last_update.elapsed() >= Duration::from_millis(400) {
                progress(&search.scan);
                last_update = Instant::now();
            }
            let (worker, listing) = match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(result) => result,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => break,
            };
            idle.push(worker);
            let Some(listing) = listing else { continue };
            search.scan.folders += 1;
            for (path, preferred) in listing.directories {
                if preferred {
                    priority.push(path);
                } else {
                    remaining.push(path);
                }
            }
            for (path, name, size) in listing.files {
                if search.done() {
                    break;
                }
                search.consider(path, name, size);
            }
        }
        stop.store(true, Ordering::Relaxed);
    });
}
