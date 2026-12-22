//! Audio-only music requests. Do not apply H3 video or sampling defaults.
use super::{config::Configuration, ffi::{Api, RequestHandle}, platform::ComputePlatform, types::GenerationRequest};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const YUE2_DEFAULT_STEPS: i32 = 6;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MusicRetake {
    pub source_id: String,
    pub source_seed: i64,
    pub at: f64,
}

pub(super) fn editable(config: &Configuration) -> bool {
    matches!(config.model_type.as_str(), "ace_music_v1_flash" | "yue2") && config.music_renderer.is_none()
}

pub fn compatible_renderer(composer: &str, renderer: &str) -> bool {
    matches!((composer, renderer), ("yue2", "ace_music_v1_flash") | ("ace_music_v1_flash", "yue2"))
}

#[derive(Clone)]
pub(super) struct Renderer {
    pub model_type: String,
    pub transformer: PathBuf,
}

impl Renderer {
    pub fn request(&self, api: &Api, request: &GenerationRequest, platform: ComputePlatform) -> Result<RequestHandle, String> {
        let handle = RequestHandle::new(api)?;
        api.set_model_family(&handle, &self.model_type)?;
        api.set_model(&handle, 0, &self.transformer)?;
        api.set_inference_backend(&handle, platform.backend())?;
        if platform == ComputePlatform::Vulkan { api.set_vulkan_portable(&handle)?; }
        api.set_attention(&handle, "flash2")?;
        api.set_steps(&handle, request.steps)?;
        // The archive carries the actual seed, lyrics, timing and composition.
        // Planning and language-model controls belong only to the composer.
        let sampler = &request.music.as_ref().ok_or("Missing music settings.")?.flow_sampler;
        let flow = match (self.model_type.as_str(), sampler.as_str()) {
            ("yue2", "default") => "dpmpp_2m",
            _ => sampler,
        };
        api.set_music_settings(&handle, &serde_json::json!({"flow_sampler": flow}).to_string())?;
        Ok(handle)
    }
}

pub(super) fn uses_model(model_type: &str, id: i32) -> bool {
    id == 0 || model_type == "minimax_music3" && matches!(id, 1 | 4)
}

fn default_flow_sampler(value: &String) -> bool { value == "default" }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct MusicSettings {
    pub lyrics: String,
    pub duration: f64,
    pub planning: String,
    pub abc: String,
    pub abc_max_tokens: i32,
    pub temperature: f64,
    pub top_p: f64,
    pub top_k: i32,
    pub repetition_penalty: f64,
    pub semantic_guidance: f64,
    pub flow_guidance: f64,
    #[serde(skip_serializing_if = "default_flow_sampler")]
    pub flow_sampler: String,
}
impl Default for MusicSettings {
    fn default() -> Self { Self { lyrics: String::new(), duration: 30.0, planning: "full".into(), abc: String::new(),
        abc_max_tokens: 4096, temperature: 1.0, top_p: 0.95, top_k: 0, repetition_penalty: 1.2,
        semantic_guidance: 0.0, flow_guidance: 0.0, flow_sampler: "default".into() } }
}
impl MusicSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !self.duration.is_finite() || !(2.0..=300.0).contains(&self.duration)
            || !matches!(self.planning.as_str(), "full" | "melody" | "off")
            || !matches!(self.flow_sampler.as_str(), "default" | "midpoint" | "dpmpp_2m")
            || !(32..=4096).contains(&self.abc_max_tokens) || !(0..=1024).contains(&self.top_k)
            || !self.temperature.is_finite() || !(0.0..=10.0).contains(&self.temperature)
            || !self.top_p.is_finite() || self.top_p <= 0.0 || self.top_p > 1.0
            || !self.repetition_penalty.is_finite() || !(1.0..=10.0).contains(&self.repetition_penalty)
            || !self.semantic_guidance.is_finite() || !(0.0..=10.0).contains(&self.semantic_guidance)
            || (self.semantic_guidance > 0.0 && self.semantic_guidance < 1.0)
            || !self.flow_guidance.is_finite() || !(0.0..=10.0).contains(&self.flow_guidance)
            || self.lyrics.chars().count() > 30000 || self.abc.chars().count() > 30000
            || self.lyrics.contains('\0') || self.abc.contains('\0') {
            return Err("Invalid music settings. Use a duration from 2 to 300 seconds and supported sampling ranges.".into());
        }
        if self.planning == "off" && !self.abc.is_empty() { return Err("ABC requires full or melody planning.".into()); }
        Ok(())
    }
}

pub(super) fn validate(request: &GenerationRequest, config: &Configuration) -> Result<(), String> {
    let settings = request.music.as_ref().ok_or("Music settings are missing.")?;
    settings.validate()?;
    if let Some(edit) = &request.music_retake {
        if !editable(config) || request.music_abc_only || !edit.at.is_finite() || edit.at < 0.0
            || edit.at >= settings.duration || edit.source_seed < 0 || !edit.source_id.starts_with("music-")
            || crate::names::generated_file_stem(&edit.source_id).is_err() || request.job_id == edit.source_id {
            return Err("Choose a point inside a song composed and rendered with the same ACE Music or YuE2 model.".into());
        }
    }
    if request.music_abc_only && (!matches!(config.model_type.as_str(), "ace_music_v1_flash" | "yue2")
        || config.music_renderer.is_some() || !settings.abc.is_empty() || settings.planning == "off") {
        return Err("Generate ABC requires ACE Music Flash or YuE2 with planning enabled, no input score and no renderer.".into());
    }
    if !crate::models::generator_features(&config.model_type).music_generation { return Err("Choose a music generator.".into()); }
    if request.prompt.trim().is_empty() || request.prompt.contains('\0') || request.prompt.chars().count() > 10000
        || !(2..=100).contains(&request.steps) || request.seed < -1 { return Err("Music needs a style prompt, 2–100 steps and a valid seed.".into()); }
    if request.still_image || request.image_edit.is_some() || request.reference_count() != 0 || !request.refmods.is_empty()
        || request.latent_upscale || request.latent_bridge.is_some() || (request.continuation_path.is_some() && request.music_retake.is_none())
        || request.continuation_relative_path.is_some() || request.video_transition.is_some() || (request.save_latents_path.is_some() && (!editable(config) || request.music_abc_only))
        || request.audio_refine_steps.is_some() || request.video_sigma_shift.is_some() || request.audio_sigma_shift.is_some()
        || request.guidance_scale.is_some() || request.negative_prompt.is_some() || request.generation_effects.is_some()
        || config.animate || config.motion_cache || config.prompt_embedding.is_some()
        || !config.loras.as_ref().map_err(Clone::clone)?.is_empty() {
        return Err("Music does not support image/video controls, references, LoRAs or generation effects.".into());
    }
    let defaults = MusicSettings::default();
    let renderer = if let Some(renderer) = &config.music_renderer {
        if !compatible_renderer(&config.model_type, &renderer.model_type) {
            return Err("Separate music rendering requires one ACE Music Flash and one YuE2 template.".into());
        }
        if !renderer.transformer.is_file() {
            return Err("Choose or download the music renderer weights in Settings.".into());
        }
        renderer.model_type.as_str()
    } else { &config.model_type };
    if renderer == "ace_music_v1_flash" && settings.flow_sampler == "dpmpp_2m" {
        return Err("ACE Music Flash rendering requires midpoint flow.".into());
    }
    if config.model_type == "minimax_music3" && (settings.planning != defaults.planning || !settings.abc.is_empty()
        || settings.abc_max_tokens != defaults.abc_max_tokens || settings.temperature != defaults.temperature
        || settings.top_p != defaults.top_p || settings.repetition_penalty != defaults.repetition_penalty || settings.flow_sampler != "default") {
        return Err("MiniMax Music3 does not support YuE2 planning and sampling controls.".into());
    }
    if config.model_type == "ace_music_v1_flash" && (settings.planning == "melody"
        || settings.semantic_guidance != 0.0 || settings.flow_guidance != 0.0) {
        return Err("ACE Music Flash supports full or off planning, midpoint flow and no guidance overrides.".into());
    }
    if config.model_type == "yue2" && settings.flow_guidance != 0.0 { return Err("Flow guidance is available for MiniMax Music3 only.".into()); }
    Ok(())
}

pub(super) fn configure(api: &Api, handle: &RequestHandle, request: &GenerationRequest, config: &Configuration, platform: ComputePlatform) -> Result<(), String> {
    if config.music_renderer.is_some() || request.music_abc_only {
        api.require_music_renderer()?;
    }
    api.set_model_family(handle, &config.model_type)?;
    let mut settings = request.music.as_ref().unwrap().clone();
    if config.music_renderer.is_some() { settings.flow_sampler = "default".into(); }
    else if config.model_type == "yue2" && settings.flow_sampler == "default" { settings.flow_sampler = "dpmpp_2m".into(); }
    if let (Some(edit), Some(path)) = (&request.music_retake, &request.continuation_path) {
        api.set_music_composition(handle, path)?;
        // SlopFab keeps the archived prompt, lyrics, score and duration ceiling.
        api.set_music_settings(handle, &serde_json::json!({
            "retake_at": edit.at, "flow_sampler": settings.flow_sampler,
        }).to_string())?;
    } else {
        api.set_prompt(handle, &request.prompt)?;
        api.set_music_settings(handle, &serde_json::to_string(&settings).map_err(|e| e.to_string())?)?;
    }
    api.set_steps(handle, request.steps)?;
    api.set_seed(handle, super::planning::generation_seed(request.seed)?)?;
    api.set_inference_backend(handle, platform.backend())?;
    if platform == ComputePlatform::Vulkan { api.set_vulkan_portable(handle)?; }
    api.set_attention(handle, "flash2")?;
    for (id, _, path) in &config.models {
        if let Some(path) = path.as_ref().filter(|_| uses_model(&config.model_type, *id)) {
            api.set_model(handle, *id, path)?;
        }
    }
    Ok(())
}
