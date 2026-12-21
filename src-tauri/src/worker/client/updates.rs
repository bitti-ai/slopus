use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use slopus_core::worker::update::{archive_name, newer, Manifest, MAX_BYTES};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn update_folder(root: &Path, info: &WorkerInfo) -> PathBuf {
    // The update helper belongs to the currently running worker. Through
    // 0.4.4 on Windows it can only extract a flat ZIP.
    if info.update_target.as_deref() == Some("windows-x64") && !newer(&info.version, "0.4.4") {
        root.join("legacy")
    } else {
        root.to_owned()
    }
}

#[derive(Debug, Clone, Serialize)]
pub(super) struct Offer {
    version: &'static str,
    platform: Option<String>,
    available: bool,
}

struct Package {
    manifest: String,
    signature: String,
    data: Vec<u8>,
}

impl Package {
    fn load(folder: &Path, target: &str) -> Result<Self, String> {
        let path = folder.join(archive_name(target).ok_or("Unsupported worker platform.")?);
        let read_error = |e| format!("Cannot read bundled worker update: {e}");
        let manifest = STANDARD.encode(fs::read(folder.join("manifest.json")).map_err(read_error)?);
        let signature = fs::read_to_string(folder.join("manifest.json.sig"))
            .map_err(|_| "Only signed Slopus builds can push worker updates.")?;
        let verified = Manifest::verify(&manifest, &signature)?;
        if verified.version != VERSION {
            return Err("The bundled worker version does not match Slopus.".into());
        }
        if fs::metadata(&path).map_err(read_error)?.len() > MAX_BYTES as u64 {
            return Err("Worker archive too large.".into());
        }
        let data = fs::read(path).map_err(read_error)?;
        verified.check(target, &data)?;
        Ok(Self {
            manifest,
            signature,
            data,
        })
    }

    fn send(self, info: &WorkerInfo, address: &str, token: Option<&str>) -> Result<(), String> {
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(|e| e.to_string())?;
        let mut request = client
            .post(format!("http://{address}/v1/update"))
            .header(UPDATE_ID, &info.id)
            .header(UPDATE_MANIFEST, self.manifest)
            .header(UPDATE_SIGNATURE, self.signature.trim())
            .body(self.data);
        if info.requires_token {
            request = request.header(
                TOKEN_HEADER,
                token.ok_or("Save the worker access token before updating.")?,
            );
        }
        let response = request
            .send()
            .map_err(|e| format!("Worker update failed: {e}"))?;
        if !response.status().is_success() {
            return Err(worker_error(&info.name, response));
        }
        Ok(())
    }
}

impl Workers {
    pub(super) fn offer(&self, info: &WorkerInfo) -> Option<Offer> {
        if !newer(VERSION, &info.version) {
            return None;
        }
        let archive = info.update_target.as_deref().and_then(archive_name);
        let available = self
            .0
            .bundles
            .get()
            .zip(archive)
            .is_some_and(|(dir, name)| {
                let dir = update_folder(dir, info);
                dir.join(name).is_file()
                    && dir.join("manifest.json.sig").is_file()
                    && dir.join("manifest.json").is_file()
            });
        Some(Offer {
            version: VERSION,
            platform: info.update_target.clone(),
            available,
        })
    }

    // Generation compatibility and selection must never gate the update route.
    // Resolve the id again here so the UI cannot supply a path or destination.
    pub fn push_update(&self, id: &str) -> Result<WorkerList, String> {
        let address = self
            .list()
            .workers
            .into_iter()
            .find(|row| row.online && row.id.as_deref() == Some(id))
            .and_then(|row| row.address)
            .ok_or("This worker is offline.")?;
        let info = probe(&address, None)?;
        if info.id != id {
            return Err("The worker at this address changed. Refresh and retry.".into());
        }
        if !newer(VERSION, &info.version) {
            return Err("This worker is already up to date or newer.".into());
        }
        let target = info
            .update_target
            .as_deref()
            .ok_or("Install the first update manually on this worker.")?;
        let folder = self
            .0
            .bundles
            .get()
            .ok_or("Worker packages are unavailable.")?;
        let package = Package::load(&update_folder(folder, &info), target)?;
        package.send(
            &info,
            &address,
            self.saved().tokens.get(id).map(String::as_str),
        )?;
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(60) {
            std::thread::sleep(Duration::from_millis(750));
            if let Ok(next) = self.probe_cached(&address, None, Duration::ZERO) {
                if next.id != id {
                    return Err("A different worker answered after restart.".into());
                }
                if next.version == VERSION && next.protocol == PROTOCOL_VERSION {
                    if let Ok(mut probes) = self.0.probes.lock() {
                        probes.retain(|key, probe| {
                            key == &address || !probe.info.as_ref().is_ok_and(|i| i.id == id)
                        });
                    }
                    return Ok(self.list());
                }
                if next.version == info.version && start.elapsed() > Duration::from_secs(4) {
                    return Err(format!(
                        "{} restarted on the previous version. Check its console for errors.",
                        info.name
                    ));
                }
            }
        }
        Err(format!(
            "Could not confirm {} restarted on Slopus {VERSION}. Check its console and refresh.",
            info.name
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn legacy_worker() -> WorkerInfo {
        serde_json::from_value(serde_json::json!({
            "id": "0123456789abcdef", "name": "Studio", "version": "0.1.0", "protocol": 1,
            "requiresToken": true, "gpus": [],
            "runtime": { "state": "ready", "cudaAvailable": false, "cudaDeviceNames": [], "detail": "" }
        })).unwrap()
    }

    #[test]
    fn only_older_windows_workers_need_flat_archives() {
        let root = Path::new("workers");
        let mut info = legacy_worker();
        info.version = "0.4.4".into();
        info.update_target = Some("linux-x64".into());
        assert_eq!(update_folder(root, &info), root);
        info.update_target = Some("windows-x64".into());
        assert_eq!(update_folder(root, &info), root.join("legacy"));
        info.version = "0.4.5".into();
        assert_eq!(update_folder(root, &info), root);
    }

    #[test]
    fn offers_only_the_matching_platform_even_for_incompatible_workers() {
        let workers = Workers::default();
        let dir = tempfile::tempdir().unwrap();
        workers.0.bundles.set(dir.path().into()).unwrap();
        for file in ["manifest.json", "manifest.json.sig", "linux-x64.tar.gz"] {
            fs::write(dir.path().join(file), "test").unwrap();
        }
        let mut info = legacy_worker();
        assert!(!workers.offer(&info).unwrap().available);
        info.update_target = Some("windows-x64".into());
        assert!(!workers.offer(&info).unwrap().available);
        info.update_target = Some("linux-x64".into());
        assert!(workers.offer(&info).unwrap().available);
        fs::remove_file(dir.path().join("manifest.json.sig")).unwrap();
        assert!(!workers.offer(&info).unwrap().available);
        info.version = VERSION.into();
        assert!(workers.offer(&info).is_none());
    }

    #[test]
    fn sends_identity_token_and_package_and_propagates_worker_errors() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let address = server.server_addr().to_ip().unwrap().to_string();
        let handle = std::thread::spawn(move || {
            let mut request = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), "/v1/update");
            for (name, value) in [
                (UPDATE_ID, "0123456789abcdef"),
                (TOKEN_HEADER, "token"),
                (UPDATE_SIGNATURE, "signature"),
                (UPDATE_MANIFEST, "manifest"),
            ] {
                assert!(request
                    .headers()
                    .iter()
                    .any(|h| h.field.equiv(name) && h.value.as_str() == value));
            }
            let mut bytes = vec![];
            request.as_reader().read_to_end(&mut bytes).unwrap();
            assert_eq!(bytes, b"archive");
            request
                .respond(
                    tiny_http::Response::from_string(r#"{"error":"Busy."}"#).with_status_code(409),
                )
                .unwrap();
        });
        let package = || Package {
            manifest: "manifest".into(),
            signature: "signature".into(),
            data: b"archive".to_vec(),
        };
        assert!(package()
            .send(&legacy_worker(), &address, None)
            .unwrap_err()
            .contains("token"));
        assert_eq!(
            package()
                .send(&legacy_worker(), &address, Some("token"))
                .unwrap_err(),
            "Worker Studio: Busy."
        );
        handle.join().unwrap();
    }
}
