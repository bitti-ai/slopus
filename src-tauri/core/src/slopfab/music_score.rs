//! Read just the score from SlopFab's temporary composition. Failure to recover
//! a preview must never discard an otherwise playable render.
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

struct Archive {
    file: File,
    header: Value,
    start: u64,
}

impl Archive {
    fn open(path: &Path) -> Option<Self> {
        let mut file = File::open(path).ok()?;
        let mut size = [0; 8];
        file.read_exact(&mut size).ok()?;
        let size = u64::from_le_bytes(size);
        if size > 16 << 20 { return None; }
        let mut bytes = vec![0; size as usize];
        file.read_exact(&mut bytes).ok()?;
        Some(Self { file, header: serde_json::from_slice(&bytes).ok()?, start: 8 + size })
    }

    fn tensor(&mut self, name: &str, dtype: &str, limit: u64) -> Option<Vec<u8>> {
        let tensor = &self.header[name];
        if tensor["dtype"] != dtype { return None; }
        let offsets = &tensor["data_offsets"];
        let begin = offsets[0].as_u64()?;
        let length = offsets[1].as_u64()?.checked_sub(begin)?;
        if length == 0 || length > limit { return None; }
        self.file.seek(SeekFrom::Start(self.start.checked_add(begin)?)).ok()?;
        let mut data = vec![0; length as usize];
        self.file.read_exact(&mut data).ok()?;
        Some(data)
    }
}

pub(super) fn read(path: &Path, config: &super::config::Configuration) -> Option<String> {
    let mut archive = Archive::open(path)?;
    let score = if config.model_type == "yue2" {
        let ids = archive.tensor("yue_abc_ids", "I32", 4096 * 4)?;
        let mut weights = Archive::open(config.models[0].2.as_deref()?)?;
        let tokenizer = weights.tensor("text_encoders.yue2_tokenizer_json", "U8", 16 << 20)?;
        decode(&ids, &tokenizer)?
    } else {
        archive.header["__metadata__"]["ace.abc"].as_str()?.to_owned()
    };
    let score = score.trim();
    (!score.is_empty() && score.len() <= 30000 && !score.contains('\0')).then(|| score.to_owned())
}

// YuE2 saves token IDs instead of text. Use the composer's own byte-level
// vocabulary, even when the audio is rendered by another model.
fn decode(ids: &[u8], tokenizer: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Tokenizer { model: Model }
    #[derive(Deserialize)]
    struct Model { vocab: HashMap<String, i32> }
    if ids.len() % 4 != 0 { return None; }
    let tokenizer: Tokenizer = serde_json::from_slice(tokenizer).ok()?;
    let tokens: HashMap<_, _> = tokenizer.model.vocab.into_iter().map(|(s, id)| (id, s)).collect();
    let mut bytes = Vec::new();
    for chunk in ids.chunks_exact(4) {
        let id = i32::from_le_bytes(chunk.try_into().ok()?);
        for ch in tokens.get(&id)?.chars() {
            if bytes.len() >= 30000 { return None; }
            bytes.push(match ch as u32 {
                n @ (33..=126 | 161..=172 | 174..=255) => n as u8,
                n @ 256..=288 => (n - 256) as u8,
                n @ 289..=322 => (n - 289 + 127) as u8,
                323 => 173,
                _ => return None,
            });
        }
    }
    String::from_utf8(bytes).ok()
}

#[test]
fn decode_yue_score() {
    let vocab = r#"{"model":{"vocab":{"K:CĊ":1,"CĠD":2}}}"#.as_bytes();
    assert_eq!(decode(&[1,0,0,0,2,0,0,0], vocab).as_deref(), Some("K:C\nC D"));
    assert_eq!(decode(&[3,0,0,0], vocab), None);
    assert_eq!(decode(&[1,0,0], vocab), None);
}
