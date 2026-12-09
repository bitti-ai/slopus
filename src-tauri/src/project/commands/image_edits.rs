use super::{image_drafts, images::new_scene, types::ProjectCommand};
use crate::project::{image::{CharacterSheetViews, ImageBox, ImageSource, ImageTemplateSnapshot}, ProjectConfig};
use serde::{Deserialize, Serialize};

fn random_seed() -> i64 { -1 }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateOptions {
    pub kind: String,
    #[serde(default)] pub prompt: String,
    pub steps: u32,
    #[serde(default = "random_seed")] pub seed: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bounds: Option<ImageBox>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub views: Option<CharacterSheetViews>,
}

pub(super) fn apply(project: &mut ProjectConfig, command: &ProjectCommand, timestamp: &str) -> Result<(), String> {
    image_drafts::save(project)?;
    let (id, name, source_id, prompt, options) = match command {
        ProjectCommand::ImageEditAdd { id, name, source, prompt } => (id.clone(), name.clone(), source.clone(), prompt.clone(), None),
        ProjectCommand::ImageTemplateAdd { id, name, source, options } => (id.clone(), name.clone(), source.clone(), options.prompt.clone(), Some(options)),
        ProjectCommand::ImageTemplateSet { id, options } => {
            let asset = project.assets.iter().find(|asset| &asset.id == id && asset.image_draft == Some(true)
                && asset.image_generation.as_ref().is_some_and(|s| s.template.is_some()))
                .ok_or("Choose an ungenerated image template draft.")?;
            (id.clone(), asset.name.clone(), asset.image_generation.as_ref().unwrap().template.as_ref().unwrap().source_id.clone(), options.prompt.clone(), Some(options))
        }
        _ => unreachable!(),
    };
    let updating = matches!(command, ProjectCommand::ImageTemplateSet { .. });
    if id.trim().is_empty() || name.trim().is_empty() { return Err("Image draft id and name cannot be empty.".into()); }
    if !updating && project.assets.iter().any(|asset| asset.id == id) { return Err(format!("Asset '{id}' already exists.")); }
    let source = project.assets.iter().find(|asset| asset.id == source_id && asset.kind == "image" && asset.image_draft != Some(true)
        && (asset.relative_path.is_some() || asset.source_path.is_some()) && asset.width.is_some() && asset.height.is_some())
        .ok_or("Choose a saved image with dimensions as the source.")?.clone();
    let (mut width, mut height) = (source.width.unwrap(), source.height.unwrap());
    let mut scene = new_scene(&prompt);
    let mut template = None;
    if let Some(options) = options {
        scene.steps = options.steps;
        scene.seed = options.seed;
        let mut saved = ImageTemplateSnapshot { kind: options.kind.clone(), source_id: source.id.clone(), source_name: source.name.clone(),
            generator_name: "Default generator".into(), prompt, steps: options.steps, seed: options.seed,
            bounds: options.bounds.clone(), height: options.height, views: options.views.clone() };
        match options.kind.as_str() {
            "extend" => {
                if options.height.is_some() || options.views.is_some() { return Err("Zoom accepts bounds, not character sheet settings.".into()); }
                let b = options.bounds.as_ref().ok_or("Zoom requires bounds.")?;
                // Same workspace/grid limits as extendSourceDimensions and extendRegions.
                let (w, h) = (width as f64, height as f64);
                let max_pixels = 3648.0 * 2048.0;
                let scale = 1.0_f64.min(3648.0 / (w * 1.5)).min(3648.0 / (h * 1.5)).min((max_pixels / (w * h)).sqrt() / 1.5);
                let (w, h) = ((w * scale).floor().max(1.0), (h * scale).floor().max(1.0));
                if ![b.x, b.y, b.width, b.height].iter().all(|v| v.is_finite() && v.fract() == 0.0)
                    || b.x.abs() > 8192.0 || b.y.abs() > 8192.0 || b.width < 32.0 || b.height < 32.0
                    || b.width > 3648.0 || b.height > 3648.0 || b.width % 32.0 != 0.0 || b.height % 32.0 != 0.0
                    || b.width * b.height > max_pixels || b.x >= w || b.y >= h || b.x + b.width <= 0.0 || b.y + b.height <= 0.0 {
                    return Err("Use whole-pixel Zoom bounds overlapping the source, with dimensions in multiples of 32 within the maximum generation resolution.".into());
                }
                width = b.width as u32; height = b.height as u32;
            }
            "character-sheet" => {
                if options.bounds.is_some() { return Err("Character sheets do not accept Zoom bounds.".into()); }
                height = options.height.unwrap_or(1024);
                if ![512, 1024, 1536, 2048].contains(&height) { return Err("Choose a supported character sheet height.".into()); }
                let views = options.views.clone().unwrap_or(CharacterSheetViews { close_up: true, front: true, side: false, back: true });
                let portrait = (height as f64 * 9.0 / 16.0 / 32.0).round() as u32 * 32;
                width = if views.close_up { height } else { 0 } + [views.front, views.side, views.back].iter().filter(|v| **v).count() as u32 * portrait;
                saved.height = Some(height); saved.views = Some(views);
            }
            _ => return Err("Choose extend or character-sheet.".into()),
        }
        saved.validate()?;
        template = Some(saved);
    } else {
        scene.root_type = Some("image".into());
        scene.source_image = Some(ImageSource { relative_path: source.relative_path.clone().ok_or("The image must have a saved project file before editing.")?, name: source.name.clone(), width, height });
        if let Some(previous) = &project.image_scene {
            scene.steps = previous.steps; scene.seed = previous.seed; scene.reference_ids = previous.reference_ids.clone();
            scene.negative_prompts = previous.negative_prompts.clone(); scene.cfg_scales = previous.cfg_scales.clone(); scene.generation_effects = previous.generation_effects.clone();
        }
    }
    scene.validate()?;
    scene.output_asset_id = Some(id.clone());
    let mut snapshot_project = project.clone();
    snapshot_project.image_scene = Some(scene);
    let mut generation = image_drafts::snapshot(&snapshot_project, if template.is_some() { "image-template" } else { "image-draft" }.into())?;
    generation.template = template;
    let parent = source.parent_asset_id.as_ref().filter(|id| project.assets.iter().any(|asset| &asset.id == *id && asset.kind == "image")).unwrap_or(&source.id);
    let created = project.assets.iter().find(|asset| asset.id == id).map(|a| a.created_at.as_str()).unwrap_or(timestamp);
    let asset = serde_json::from_value(serde_json::json!({"id":id,"name":name,"kind":"image","mimeType":"image/png",
        "width":width,"height":height,"imageDraft":true,"parentAssetId":parent,"createdAt":created,"imageGeneration":generation})).map_err(|e| e.to_string())?;
    let select = !updating || project.image_scene.as_ref().and_then(|s| s.output_asset_id.as_ref()) == Some(&id);
    if updating { *project.assets.iter_mut().find(|a| a.id == id).unwrap() = asset; } else { project.assets.push(asset); }
    if select { image_drafts::apply(project, &ProjectCommand::ImageDraftSelect { id }, timestamp)?; }
    project.updated_at = timestamp.into();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::commands::execute_commands_at;
    use serde_json::{json, Value};

    #[test]
    fn edits_and_templates_share_the_browser_command_contract() {
        let mut config: ProjectConfig = serde_json::from_str(include_str!("../../../../fixtures/project-v1-complete.json")).unwrap();
        let fixture: Value = serde_json::from_str(include_str!("../../../../fixtures/image-edit-commands.json")).unwrap();
        config = crate::project::validation::validate_and_normalize_config(config).unwrap();
        let original_assets = config.assets.len();
        config.assets.push(serde_json::from_value(fixture["source"].clone()).unwrap());
        let commands: Vec<ProjectCommand> = serde_json::from_value(fixture["commands"].clone()).unwrap();
        let current = execute_commands_at(&config, &commands, &config.updated_at).unwrap();
        assert_eq!(current.assets.len(), original_assets + 4);
        assert_eq!(serde_json::to_value(&current.assets[original_assets]).unwrap(), serde_json::to_value(&config.assets[original_assets]).unwrap());
        assert_eq!(current.image_scene.as_ref().unwrap().source_image.as_ref().unwrap().relative_path, "media/source.png");
        assert_eq!(current.image_scene.as_ref().unwrap().nodes[1].lasso.as_ref().unwrap().len(), 3);
        assert_eq!(current.assets[original_assets + 2].width, Some(640));
        assert_eq!(current.assets[original_assets + 3].width, Some(864));
        assert_eq!(serde_json::to_value(&current.timeline).unwrap(), serde_json::to_value(&config.timeline).unwrap());
        for invalid in fixture["invalid"].as_array().unwrap() {
            let before = serde_json::to_value(&current).unwrap();
            if let Ok(command) = serde_json::from_value::<ProjectCommand>(invalid.clone()) {
                let update = serde_json::from_value(json!({"op":"image.configure","prompt":"Must roll back"})).unwrap();
                assert!(execute_commands_at(&current, &vec![update, command], &current.updated_at).is_err(), "{invalid}");
                assert_eq!(serde_json::to_value(&current).unwrap(), before);
            }
        }
        let commands: Vec<ProjectCommand> = serde_json::from_value(json!([
            {"op":"image.mask.set","id":"hat","points":null},
            {"op":"image.draft.select","id":"zoom"}
        ])).unwrap();
        let selected = execute_commands_at(&current, &commands, &current.updated_at).unwrap();
        let command = serde_json::from_value(json!({"op":"image.configure","prompt":"Wrong editor"})).unwrap();
        assert!(execute_commands_at(&selected, &vec![command], &current.updated_at).unwrap_err().contains("image.template.set"));
    }
}
