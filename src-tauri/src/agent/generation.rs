use super::generators::GeneratorContext;
use crate::project::ProjectConfig;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", deny_unknown_fields)]
pub enum GenerationCommand {
    #[serde(rename = "scene.generate")]
    Generate { scene: String, template: String },
    #[serde(rename = "image.generate")]
    Image { image: String, template: String },
    #[serde(rename = "music.generate")]
    Music { song: String, template: String, #[serde(default, skip_serializing_if = "Option::is_none")] renderer: Option<String> },
    #[serde(rename = "music.cover.generate")]
    AlbumCover { song: String },
}

pub(super) fn validate(
    command: &GenerationCommand,
    config: &ProjectConfig,
    generators: &GeneratorContext,
) -> Result<(), String> {
    let template = match command {
        GenerationCommand::AlbumCover { song } => {
            // The app uses the dedicated album-cover generator from local settings.
            return if config.music_songs.iter().any(|item| &item.id == song) {
                Ok(())
            } else {
                Err(format!("Unknown song '{song}'. Use music.add first."))
            };
        }
        GenerationCommand::Music { song, template, renderer } => {
            if !config.music_songs.iter().any(|item| &item.id == song) { return Err(format!("Unknown song '{song}'. Use music.add first.")); }
            let family = |id: &str| generators.settings["templates"].as_array()
                .and_then(|items| items.iter().find(|item| item["id"].as_str() == Some(id)))
                .and_then(|item| item["modelType"].as_str()).unwrap_or("");
            let composer = family(template);
            if !slopus_core::models::generator_features(composer).music_generation {
                return Err("Choose an existing music generator template.".into());
            }
            if let Some(id) = renderer {
                if id != template && !slopus_core::slopfab::music::compatible_renderer(composer, family(id)) {
                    return Err("Choose an existing, compatible ACE Music Flash or YuE2 renderer template.".into());
                }
            }
            template
        }
        GenerationCommand::Generate { scene, template } => {
            if !config.generation_jobs.iter().any(|job| &job.id == scene) {
                return Err(format!("Unknown scene '{scene}'. Create the scene before generating it."));
            }
            if generators.settings["templates"].as_array().is_some_and(|templates| templates.iter().any(|item|
                item["id"].as_str() == Some(template) && !slopus_core::models::generator_features(item["modelType"].as_str().unwrap_or("minimax-h3")).video_generation)) {
                return Err("Choose a generator that supports video generation.".into());
            }
            template
        }
        GenerationCommand::Image { image, template } => {
            // A finished image must still reach the app's per-turn receipt
            // cache if the provider repeats its request after completion.
            // The queue host permits new renders only from editable drafts.
            if !config.assets.iter().any(|asset| &asset.id == image && asset.kind == "image"
                && asset.image_generation.is_some()) {
                return Err(format!("Image draft or result '{image}' was not found. Use image.draft.add, image.edit.add or image.template.add first."));
            }
            if generators.settings["templates"].as_array().is_some_and(|templates| templates.iter().any(|item|
                item["id"].as_str() == Some(template) && item["mode"].as_str() == Some("animate"))) {
                return Err("Choose a prompt generator for images.".into());
            }
            template
        }
    };
    if !generators.settings["templates"]
        .as_array()
        .is_some_and(|templates| {
            templates
                .iter()
                .any(|item| item["id"].as_str() == Some(template))
        })
    {
        return Err(format!(
            "Unknown generator template '{template}'. Use generator.list to find its id."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{protocol::parse_turn_result, AgentTurnResult};
    use serde_json::json;

    #[test]
    fn album_cover_generation_validates_prepared_songs_without_a_template_argument() {
        let config: ProjectConfig = serde_json::from_str(include_str!("../../../fixtures/project-v1-complete.json")).unwrap();
        let response = json!({"kind":"generation","summary":"Generate album cover",
            "prepare":[{"op":"music.add","id":"song","title":"Evening","style":"Jazz"}],
            "command":{"op":"music.cover.generate","song":"song"}});
        let AgentTurnResult::Generation { command, prepare, .. } = parse_turn_result(&response.to_string()).unwrap() else { panic!() };
        let generators = GeneratorContext::default();
        assert!(validate(&command, &config, &generators).unwrap_err().contains("Unknown song"));
        let prepared = crate::project::commands::execute_commands_at(&config, &prepare, &config.updated_at).unwrap();
        validate(&command, &prepared, &generators).unwrap();
        for command in [
            json!({"op":"music.cover.generate"}),
            json!({"op":"music.cover.generate","song":"song","template":"arbitrary"}),
            json!({"op":"music.cover.generate","song":"song","coverRelativePath":"fake.jpg"}),
        ] {
            assert!(parse_turn_result(&json!({"kind":"generation","summary":"Cover","command":command}).to_string()).is_err());
        }
    }

    #[test]
    fn music_generation_prepares_songs_and_requires_a_music_template() {
        assert!(matches!(parse_turn_result("{\"op\":\"music.add\",\"id\":\"song\",\"title\":\"Intro\",\"style\":\"Jazz\"}\n{\"op\":\"commit\",\"summary\":\"Prepared music\"}").unwrap(), AgentTurnResult::Commands { .. }));
        let config: ProjectConfig = serde_json::from_str(include_str!("../../../fixtures/project-v1-complete.json")).unwrap();
        let response = json!({"kind":"generation","summary":"Generate music","prepare":[{"op":"music.add","id":"song","title":"Intro","style":"Jazz","settings":{"lyrics":"Hello"}}],
            "command":{"op":"music.generate","song":"song","template":"music"}});
        let AgentTurnResult::Generation { command, prepare, .. } = parse_turn_result(&response.to_string()).unwrap() else { panic!() };
        let mut generators = GeneratorContext { settings:json!({"templates":[{"id":"music","modelType":"yue2"}]}), ..Default::default() };
        assert!(validate(&command,&config,&generators).is_err());
        let prepared = crate::project::commands::execute_commands_at(&config,&prepare,&config.updated_at).unwrap();
        validate(&command,&prepared,&generators).unwrap();
        let pair: GenerationCommand = serde_json::from_value(json!({
            "op":"music.generate", "song":"song", "template":"music", "renderer":"ace"
        })).unwrap();
        assert!(validate(&pair, &prepared, &generators).is_err());
        generators.settings["templates"].as_array_mut().unwrap().push(json!({"id":"ace","modelType":"ace_music_v1_flash"}));
        validate(&pair, &prepared, &generators).unwrap();
        generators.settings["templates"][0]["modelType"] = json!("minimax-h3");
        assert!(validate(&command,&prepared,&generators).is_err());
        for model in ["minimax_music3", "ace_music_v1_flash"] {
            generators.settings["templates"][0]["modelType"] = json!(model);
            validate(&command,&prepared,&generators).unwrap();
        }
        let bad = json!({"kind":"generation","summary":"Bad","command":{"op":"music.generate","song":"song","template":"music","assetId":"fake"}});
        assert!(parse_turn_result(&bad.to_string()).is_err());
    }

    #[test]
    fn image_generation_validates_prepared_drafts_and_prompt_generators() {
        let config: ProjectConfig = serde_json::from_str(include_str!("../../../fixtures/project-v1-complete.json")).unwrap();
        let response = json!({"kind":"generation","summary":"Prepare and generate", "prepare":[
            {"op":"image.draft.add","id":"poster","name":"Poster","prompt":"A red balloon"}
        ], "command":{"op":"image.generate","image":"poster","template":"chosen"}});
        let AgentTurnResult::Generation { command, prepare, .. } = parse_turn_result(&response.to_string()).unwrap() else { panic!() };
        let mut generators = GeneratorContext { settings: json!({"templates":[{"id":"chosen","mode":"prompt"}]}), ..Default::default() };
        assert!(validate(&command, &config, &generators).is_err());
        let prepared = crate::project::commands::execute_commands_at(&config, &prepare, &config.updated_at).unwrap();
        validate(&command, &prepared, &generators).unwrap();
        let mut completed = prepared.clone();
        completed.assets.iter_mut().find(|asset| asset.id == "poster").unwrap().image_draft = Some(false);
        // Duplicate requests need to reach the frontend receipt cache.
        validate(&command, &completed, &generators).unwrap();
        generators.settings["templates"][0]["mode"] = json!("animate");
        assert!(validate(&command, &prepared, &generators).is_err());
        assert!(parse_turn_result(&json!({"kind":"generation","summary":"Bad","command":{"op":"image.generate","image":"poster","template":"chosen","relativePath":"fake.png"}}).to_string()).is_err());
    }

    #[test]
    fn image_templates_can_be_prepared_generated_and_repeated_for_receipts() {
        let mut config: ProjectConfig = serde_json::from_str(include_str!("../../../fixtures/project-v1-complete.json")).unwrap();
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../../../fixtures/image-edit-commands.json")).unwrap();
        config.assets.push(serde_json::from_value(fixture["source"].clone()).unwrap());
        let generators = GeneratorContext { settings: json!({"templates":[{"id":"chosen","modelType":"ideogram4.6","mode":"prompt"}]}), ..Default::default() };
        for (index, id) in [(0, "edit"), (4, "zoom"), (5, "character")] {
            let response = json!({"kind":"generation","summary":"Prepare and render","prepare":[fixture["commands"][index]],
                "command":{"op":"image.generate","image":id,"template":"chosen"}});
            let AgentTurnResult::Generation { command, prepare, .. } = parse_turn_result(&response.to_string()).unwrap() else { panic!() };
            let mut prepared = crate::project::commands::execute_commands_at(&config, &prepare, &config.updated_at).unwrap();
            validate(&command, &prepared, &generators).unwrap();
            prepared.assets.iter_mut().find(|a| a.id == id).unwrap().image_draft = Some(false);
            validate(&command, &prepared, &generators).unwrap();
        }
    }

    #[test]
    fn generation_requires_existing_scene_and_template_without_mutating_either() {
        let config: ProjectConfig =
            serde_json::from_str(include_str!("../../../fixtures/project-v1-complete.json"))
                .unwrap();
        let scene = config.generation_jobs[0].id.clone();
        let generators = GeneratorContext {
            settings: json!({"templates":[{"id":"chosen"}]}),
            ..Default::default()
        };
        let request = json!({"kind":"generation","summary":"Generate this scene","command":{"op":"scene.generate","scene":scene,"template":"chosen"}});
        let before = serde_json::to_value(&config).unwrap();
        let AgentTurnResult::Generation { command, .. } =
            parse_turn_result(&request.to_string()).unwrap()
        else {
            panic!("generation command");
        };
        validate(&command, &config, &generators).unwrap();
        assert_eq!(before, serde_json::to_value(&config).unwrap());
        assert!(validate(
            &GenerationCommand::Generate {
                scene: "unknown".into(),
                template: "chosen".into()
            },
            &config,
            &generators
        )
        .unwrap_err()
        .contains("Unknown scene"));
        assert!(validate(
            &GenerationCommand::Generate {
                scene,
                template: "unknown".into()
            },
            &config,
            &generators
        )
        .unwrap_err()
        .contains("Unknown generator"));
    }

    #[test]
    fn generation_rejects_missing_ids_extra_fields_and_mixed_commands() {
        for command in [
            json!({"op":"scene.generate","scene":"s"}),
            json!({"op":"scene.generate","template":"t"}),
            json!({"op":"scene.generate","scene":"s","template":"t","path":"weights.bin"}),
            json!({"op":"scene.generate","scene":["s"],"template":"t"}),
        ] {
            assert!(parse_turn_result(
                &json!({"kind":"generation","summary":"Generate","command":command}).to_string()
            )
            .is_err());
        }
        assert!(parse_turn_result(r#"{"kind":"generation","summary":"","command":{"op":"scene.generate","scene":"s","template":"t"}}"#).is_err());
        assert!(parse_turn_result(r#"{"kind":"generation","summary":"Generate","commands":[],"command":{"op":"scene.generate","scene":"s","template":"t"}}"#).is_err());
        assert!(parse_turn_result("{\"op\":\"scene.generate\",\"scene\":\"s\",\"template\":\"t\"}\n{\"op\":\"commit\",\"summary\":\"Generate\"}").is_err());
    }
}
