use serde::{Deserialize, Serialize};
use slopus_core::slopfab::music::MusicSettings;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MusicSong {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speech: Option<SpeechSettings>,
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    #[serde(default)] pub style: String,
    pub generator_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer_id: Option<String>,
    pub settings: MusicSettings,
    pub steps: i32,
    pub seed: i64,
    pub status: String,
    pub asset_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_relative_path: Option<String>,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<MusicGeneration>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MusicGeneration {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub composer_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub abc: Option<String>,
    pub generator_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renderer_id: Option<String>,
    pub style: String,
    pub settings: MusicSettings,
    pub steps: i32,
    pub seed: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MusicFolder {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeechSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    language: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    steps: Option<u32>,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    speaker_names: Option<Vec<String>>,
    voices: Vec<SpeechVoice>,
    max_frames: u32,
    temperature: f64,
    top_k: u32,
    top_p: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    result: Option<SpeechResult>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpeechVoice {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    speaker: Option<usize>,
    reference_id: String,
    transcript: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpeechResult {
    seed: u64,
    generator_name: String,
    truncated: bool,
}

pub(crate) fn validate(config: &mut super::ProjectConfig) -> Result<(), String> {
    let mut folders = std::collections::HashMap::new();
    for folder in &config.music_folders {
        if folder.id.is_empty() || folder.name.trim().is_empty() || folder.name.chars().count() > 200
            || folders.insert(folder.id.as_str(), folder).is_some() { return Err("Invalid music folder.".into()); }
    }
    for folder in &config.music_folders {
        let mut visited = std::collections::HashSet::from([folder.id.as_str()]);
        let mut parent = folder.parent_id.as_deref();
        while let Some(id) = parent {
            if !visited.insert(id) { return Err("Music folders cannot contain a cycle.".into()); }
            parent = folders.get(id).ok_or("Music folder parent does not exist.")?.parent_id.as_deref();
        }
    }
    let mut ids = std::collections::HashSet::new();
    for song in &mut config.music_songs {
        song.cover_relative_path = song.cover_relative_path.as_deref()
            .map(super::paths::normalize_project_path).transpose()?;
        if song.folder_id.as_deref().is_some_and(|id| !folders.contains_key(id)) { return Err("Song folder does not exist.".into()); }
        if song.id.is_empty() || !ids.insert(&song.id) || song.title.trim().is_empty() || song.title.chars().count() > 200
            || song.style.chars().count() > 10000 || !(2..=100).contains(&song.steps) || !(-1..=9_007_199_254_740_991).contains(&song.seed)
            || !matches!(song.status.as_str(), "draft" | "queued" | "generating" | "completed" | "failed" | "cancelled") {
            return Err("Invalid music song.".into());
        }
        song.settings.validate()?;
        if let Some(speech) = &song.speech {
            if speech.speaker_names.as_ref().is_some_and(|names| {
                !(1..=16).contains(&names.len()) || names.iter().any(|name|
                    name.trim().is_empty() || name.chars().count() > 80 || name.contains('\0'))
            }) {
                return Err("Invalid speaker names.".into());
            }
            let mut assigned = std::collections::HashSet::new();
            for (index, voice) in speech.voices.iter().enumerate() {
                let speaker = voice.speaker.unwrap_or(index);
                if !assigned.insert(speaker) || speaker >= speech.speaker_names.as_ref().map_or(16, Vec::len)
                    || (voice.speaker.is_some() && speech.speaker_names.is_none()) {
                    return Err("Invalid speaker reference.".into());
                }
            }
            if speech.text.chars().count() > 30000 || speech.text.contains('\0')
                || speech.language.as_ref().is_some_and(|s| s.chars().count() > 80 || s.contains('\0'))
                || speech.duration.is_some_and(|d| !slopus_core::slopfab::speech::DURATION_SECONDS.contains(&d))
                || speech.steps.is_some_and(|steps| !(2..=100).contains(&steps))
                || speech.voices.len() > 16 || speech.voices.iter().any(|voice| voice.reference_id.is_empty()
                    || voice.transcript.chars().count() > 10000 || voice.transcript.contains('\0'))
                || !(1..=8192).contains(&speech.max_frames) || !(0.0..=10.0).contains(&speech.temperature)
                || !(1..=4096).contains(&speech.top_k) || !(0.000001..=1.0).contains(&speech.top_p)
                || speech.result.as_ref().is_some_and(|r| r.seed > 9_007_199_254_740_991) {
                return Err("Invalid speech settings.".into());
            }
        }
        if let Some(generation) = &song.generation {
            generation.settings.validate()?;
            if !(2..=100).contains(&generation.steps) || !(0..=9_007_199_254_740_991).contains(&generation.seed)
                || generation.abc.as_ref().is_some_and(|s| s.len() > 30000 || s.contains('\0'))
                || generation.style.chars().count() > 10000 { return Err("Invalid recorded music generation.".into()); }
        }
    }
    Ok(())
}
