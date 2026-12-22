use super::ffi;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlopfabStatus {
    pub state: &'static str,
    pub dll_path: String,
    pub version: Option<String>,
    pub platform: Option<&'static str>,
    pub cuda_available: bool,
    pub cuda_device_names: Vec<String>,
    pub detail: String,
    pub models: Vec<ModelStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub id: &'static str,
    pub configured: bool,
    pub available: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuDevice {
    pub name: String,
    pub memory_bytes: u64,
}

pub fn gpu_devices() -> Vec<GpuDevice> {
    ffi::gpu_devices()
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatentBridgeRequest {
    pub left_scene_id: String,
    pub right_scene_id: String,
    pub left_relative_path: Option<String>,
    pub right_relative_path: Option<String>,
    pub left_frames: Option<i32>,
    pub right_frames: Option<i32>,
    pub left_margin_frames: i32,
    pub right_margin_frames: i32,
    pub context_frames: i32,
}

// Serialize exists for LAN workers. Skipped fields stay on this side: the
// worker resolves its own continuation, edit source and latent paths.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerationRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latent_upscale_source: Option<LatentUpscaleSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_upscale_source: Option<AudioUpscaleSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub single_shot: Option<SingleShotRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music: Option<super::music::MusicSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_retake: Option<super::music::MusicRetake>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub music_abc_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub negative_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub guidance_scale: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation_effects: Option<crate::generation_effects::GenerationEffects>,
    pub job_id: String,
    #[serde(default)]
    pub video_transition: Option<String>,
    pub prompt: String,
    pub frames: i32,
    #[serde(default)]
    pub still_image: bool,
    #[serde(default)]
    pub image_edit: Option<ImageEditRequest>,
    /// None keeps the runtime default; templates can disable unchanged-region restoration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_snapback: Option<bool>,
    #[serde(skip)]
    pub image_edit_path: Option<PathBuf>,
    #[serde(skip)]
    pub image_edit_pixels: Option<std::sync::Arc<Vec<u8>>>,
    pub steps: i32,
    #[serde(default)]
    pub audio_refine_steps: Option<i32>,
    #[serde(default)]
    pub video_sigma_shift: Option<f32>,
    #[serde(default)]
    pub audio_sigma_shift: Option<f32>,
    /// Canvas dimensions describe the final output; denoise at half size when enabled.
    #[serde(default)]
    pub latent_upscale: bool,
    /// -1 asks the host to draw a fresh seed for this generation.
    pub seed: i64,
    pub canvas_width: i32,
    pub canvas_height: i32,
    #[serde(default)]
    pub reference_paths: Vec<String>,
    /// Indices into reference_paths keep anchors portable through worker uploads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_anchor_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_anchor_index: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remake_pins: Vec<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remake_keyframe_until: Option<f32>,
    #[serde(default)]
    pub reference_video_ids: Vec<String>,
    #[serde(default)]
    pub reference_audio_ids: Vec<String>,
    #[serde(default)]
    pub refmods: Vec<RefmodInput>,
    #[serde(default)]
    pub continuation_relative_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keystone_relative_path: Option<String>,
    #[serde(skip)]
    pub keystone_path: Option<PathBuf>,
    #[serde(default)]
    pub continuation_overlap_frames: Option<i32>,
    #[serde(default)]
    pub continuation_from: Option<String>,
    #[serde(default)]
    pub continuation_lock_overlap: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continuation_source_noise: Option<f32>,
    #[serde(default)]
    pub continuation_source_frames: Option<i32>,
    #[serde(default)]
    pub latent_bridge: Option<LatentBridgeRequest>,
    #[serde(skip)]
    pub bridge_left_path: Option<PathBuf>,
    #[serde(skip)]
    pub bridge_right_path: Option<PathBuf>,
    // Only the project commands resolve paths; IPC cannot supply save targets.
    #[serde(skip)]
    pub continuation_path: Option<PathBuf>,
    #[serde(skip)]
    pub save_latents_path: Option<PathBuf>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioUpscaleSource {
    pub path: String,
    pub regenerate: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatentUpscaleSource {
    pub path: String,
    pub scale: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SingleShotRequest {
    pub ending_prompt: String,
    /// Generated locally on the execution host; never accepted over IPC/LAN.
    #[serde(skip)]
    pub ending_path: Option<PathBuf>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageEditRequest {
    pub source_relative_path: String,
    /// Bound inference to a crop while keeping the original output canvas.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region_size: Option<ImageEditRegionSize>,
    pub edits: Vec<ImageEditStep>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ImageEditRegionSize { pub width: i32, pub height: i32 }
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageEditStep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask_polygon: Option<Vec<crate::image_mask::MaskPoint>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask_contours: Option<Vec<Vec<crate::image_mask::MaskPoint>>>,
    pub prompt: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    #[serde(default)]
    pub feather: Option<i32>,
    /// Denoising strength, defaulting to a full edit for existing requests.
    #[serde(default)]
    pub strength: Option<f32>,
    /// Outpainting: preserve the box and generate all surrounding pixels together.
    #[serde(default)]
    pub invert_mask: bool,
    #[serde(default)]
    pub outpaint_blend_overlap: Option<i32>,
    #[serde(default)]
    pub outpaint_langevin_steps: Option<i32>,
    #[serde(default)]
    pub reference_paths: Option<Vec<String>>,
    #[serde(default)]
    pub refmods: Option<Vec<RefmodInput>>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RefmodInput {
    pub path: String,
    pub strength: f32,
    pub copies: u32,
}

impl GenerationRequest {
    pub fn reference_count(&self) -> usize {
        self.reference_paths.len() + self.reference_video_ids.len() + self.reference_audio_ids.len()
    }
    pub fn refmod_count(&self) -> usize {
        self.refmods.iter().filter(|refmod| refmod.strength > 0.0).count()
    }
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedPlan {
    pub canvas_width: i32,
    pub canvas_height: i32,
    pub aligned_frames: i32,
    pub duration_seconds: f64,
    pub model_evaluations: i32,
    pub sequence_rows_without_text: i32,
    pub latent_frames: i32,
    pub latent_width: i32,
    pub latent_height: i32,
    pub description: String,
    pub boundary: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewEvent {
    pub job_id: String,
    pub step: i32,
    pub width: i32,
    pub height: i32,
    pub fps: f64,
    pub frames: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub(super) job_id: String,
    pub(super) stage: &'static str,
    pub(super) step: i32,
    pub(super) total_steps: i32,
    pub(super) planned_steps: i32,
    pub(super) elapsed_seconds: f64,
    pub(super) frames: i32,
    pub(super) canvas_width: i32,
    pub(super) canvas_height: i32,
    pub(super) reference_count: usize,
    pub(super) timing_profile: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub(super) job_id: String,
    pub(super) state: &'static str,
    pub(super) detail: String,
    pub(super) output: Option<OutputMetadata>,
}

/// What came back, and what the webview needs in order to encode it: the
/// shape of the pictures now waiting in [`crate::rendered`], and how much sound
/// came with them.
#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OutputMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) music_abc: Option<String>,
    pub(super) frames: i32,
    pub(super) width: i32,
    pub(super) height: i32,
    pub(super) fps: f64,
    pub(super) audio_channels: i32,
    pub(super) audio_sample_rate: i32,
    /// Interleaved samples across every channel, so the webview can tell an
    /// empty soundtrack from one it has not read yet.
    pub(super) audio_samples: usize,
    pub(super) reference_count: usize,
    pub(super) timing_profile: String,
    pub(super) seconds_conditioning: f64,
    pub(super) seconds_denoise: f64,
    pub(super) seconds_video_decode: f64,
    pub(super) seconds_audio_decode: f64,
    pub(super) seconds_total: f64,
    pub(super) steps_computed: i32,
    pub(super) steps_skipped: i32,
    pub(super) duration_seconds: f64,
    pub(super) boundary: &'static str,
}
