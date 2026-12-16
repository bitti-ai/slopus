use super::weights;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, sync::atomic::AtomicBool};

const PATH_FIELDS: [&str; 5] = [
    "transformer",
    "textEncoder",
    "tokenizer",
    "videoVae",
    "audioVae",
];

/// A separate machine-local snapshot, never part of a portable project.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeneratorContext {
    pub settings: Value,
    #[serde(default)]
    pub loras: Vec<Value>,
}
impl Default for GeneratorContext {
    fn default() -> Self {
        Self {
            settings: json!({"templates":[],"defaultTemplateId":""}),
            loras: vec![],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", deny_unknown_fields)]
pub enum GeneratorRead {
    #[serde(rename = "generator.list")]
    List,
    #[serde(rename = "generator.get")]
    Get { id: String },
    #[serde(rename = "generator.scan")]
    Scan { folder: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeneratorPatch {
    pub name: Option<String>,
    pub model_type: Option<String>,
    pub editing_model: Option<bool>,
    pub krea_variant: Option<String>,
    pub sampler: Option<String>,
    pub scheduler: Option<String>,
    pub default_steps: Option<u32>,
    pub attention: Option<String>,
    pub mode: Option<String>,
    pub motion_cache: Option<bool>,
    pub reference_cache: Option<bool>,
    pub paths: Option<BTreeMap<String, String>>,
    pub loras: Option<Vec<LoraSelection>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoraSelection {
    pub lora_id: String,
    pub enabled: bool,
    pub strength: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", deny_unknown_fields)]
pub enum GeneratorCommand {
    #[serde(rename = "generator.add")]
    Add {
        id: String,
        settings: GeneratorPatch,
        #[serde(default, rename = "makeDefault")]
        make_default: bool,
    },
    #[serde(rename = "generator.set")]
    Set {
        id: String,
        settings: GeneratorPatch,
        #[serde(default, rename = "makeDefault")]
        make_default: bool,
    },
    #[serde(rename = "generator.lora.add")]
    AddLora {
        id: String,
        name: String,
        path: String,
        #[serde(rename = "stepOverride")]
        step_override: Option<u32>,
    },
}

pub(super) fn read(
    context: &GeneratorContext,
    request: &GeneratorRead,
    cancel: &AtomicBool,
) -> Result<Value, String> {
    let templates = context.settings["templates"]
        .as_array()
        .ok_or("Invalid generator library.")?;
    match request {
        GeneratorRead::List => Ok(
            json!({"defaultTemplateId":context.settings["defaultTemplateId"],
            "templates":templates.iter().map(|t|json!({"id":t["id"],"name":t["name"],"modelType":t["modelType"],"mode":t["mode"]})).collect::<Vec<_>>(),
            "loras":context.loras}),
        ),
        GeneratorRead::Get { id } => {
            let template = templates
                .iter()
                .find(|t| t["id"].as_str() == Some(id))
                .ok_or_else(|| format!("Unknown generator '{id}'."))?;
            let paths: BTreeMap<_, _> = PATH_FIELDS
                .iter()
                .map(|field| {
                    let value = template["paths"][field].as_str().unwrap_or_default();
                    let state = if value.is_empty() {
                        "unset"
                    } else if is_url(value) {
                        "downloadUrl"
                    } else if Path::new(value).is_file() {
                        "file"
                    } else if Path::new(value).is_dir() {
                        "directory"
                    } else {
                        "missing"
                    };
                    (*field, json!({"value":value,"state":state}))
                })
                .collect();
            Ok(json!({"template":template,"paths":paths,"loras":context.loras}))
        }
        GeneratorRead::Scan { folder } => weights::scan(folder, cancel),
    }
}

fn is_url(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://")
}

fn validate_path(role: &str, value: &str) -> Result<(), String> {
    if value.is_empty() {
        return Ok(());
    }
    if is_url(value) {
        let url = reqwest::Url::parse(value).map_err(|e| format!("Invalid download URL: {e}"))?;
        if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
            return Err("Weight URLs must have a host and no embedded credentials.".into());
        }
        return Ok(());
    }
    let path = Path::new(value);
    if !path.is_absolute() {
        return Err(format!(
            "{role} needs an absolute local path or HTTP(S) URL."
        ));
    }
    if role == "tokenizer" {
        if !path.is_dir() {
            return Err("Tokenizer path must be an existing directory.".into());
        }
    } else {
        if !path.is_file() {
            return Err(format!("{role} file does not exist: {value}"));
        }
        let ext = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if !["safetensors", "gguf", "bin"].contains(&ext.as_str()) {
            return Err(format!("Unsupported {role} weight format: {ext}"));
        }
        if ext == "safetensors" {
            let info = weights::inspect(path, &mut (4 * 1024 * 1024))?;
            if let Some(error) = info.get("inspectionError") {
                return Err(format!("Cannot verify {role} safetensors: {error}"));
            }
            let hints = info["roleHints"].as_array().unwrap();
            if !hints.is_empty() && !hints.iter().any(|hint| hint.as_str() == Some(role)) {
                return Err(format!("File appears to be {hints:?}, not {role}. Inspect the folder and correct its role."));
            }
        }
    }
    Ok(())
}

/// Validate against the latest library, producing a complete replacement without side effects.
pub(crate) fn prepare(
    context: &GeneratorContext,
    commands: &[GeneratorCommand],
) -> Result<GeneratorContext, String> {
    if commands.is_empty() || commands.len() > 100 {
        return Err("Provide between 1 and 100 generator commands.".into());
    }
    let mut next = context.clone();
    for command in commands {
        let (id, patch, make_default, add) = match command {
            GeneratorCommand::Add {
                id,
                settings,
                make_default,
            } => (id, settings, *make_default, true),
            GeneratorCommand::Set {
                id,
                settings,
                make_default,
            } => (id, settings, *make_default, false),
            GeneratorCommand::AddLora {
                id,
                name,
                path,
                step_override,
            } => {
                if id.trim().is_empty()
                    || name.trim().is_empty()
                    || next.loras.iter().any(|l| l["id"].as_str() == Some(id))
                {
                    return Err("A new LoRA needs a unique nonempty id and name.".into());
                }
                if path.is_empty() || is_url(path) {
                    return Err("Register a LoRA using an existing local weight file.".into());
                }
                validate_path("lora", path)?;
                if step_override.is_some_and(|s| !(2..=i32::MAX as u32).contains(&s)) {
                    return Err("LoRA stepOverride must be 2..2147483647.".into());
                }
                let mut lora =
                    json!({"id":id,"name":name.trim(),"path":path,"needsPreparation":true});
                if let Some(steps) = step_override {
                    lora["stepOverride"] = json!(steps);
                }
                next.loras.push(lora);
                continue;
            }
        };
        if id.trim().is_empty() {
            return Err("Generator id cannot be empty.".into());
        }
        let templates = next.settings["templates"]
            .as_array_mut()
            .ok_or("Invalid generator library.")?;
        let index = templates.iter().position(|t| t["id"].as_str() == Some(id));
        if add && index.is_some() {
            return Err(format!(
                "Generator '{id}' already exists; use generator.set."
            ));
        }
        if !add && index.is_none() {
            return Err(format!("Unknown generator '{id}'."));
        }
        let mut template = if let Some(index) = index {
            templates[index].clone()
        } else {
            json!({"id":id,"name":"New generator","modelType":"minimax-h3","defaultSteps":20,"attention":"sage2","mode":"prompt",
                "paths":{"transformer":"","textEncoder":"","tokenizer":"","videoVae":"","audioVae":""}})
        };
        if let Some(name) = &patch.name {
            if name.trim().is_empty() {
                return Err("Generator name cannot be empty.".into());
            }
            template["name"] = json!(name.trim());
        } else if add {
            return Err("A new generator needs a name.".into());
        }
        if let Some(model) = &patch.model_type {
            if !["minimax-h3", "moss", "fibo2", "krea2", "ideogram4.6", "ace_music_v1_flash"].contains(&model.as_str()) {
                return Err("Unsupported generator model family.".into());
            }
            if model != "minimax-h3" && (add || template["modelType"] != model.as_str()) {
                template["defaultSteps"] = json!(match model.as_str() {
                    "ace_music_v1_flash" => 16,
                    "ideogram4.6" => 12,
                    "fibo2" => 4,
                    "krea2" => 8,
                    _ => 50,
                });
                template["attention"] = json!("flash2");
                template["mode"] = json!("prompt");
                template["motionCache"] = json!(false);
                template.as_object_mut().unwrap().remove("referenceCache");
                template["loras"] = json!([]);
            }
            if add || template["modelType"] != model.as_str() {
                template["editingModel"] = json!(slopus_core::models::generator_features(model).image_editing);
                template.as_object_mut().unwrap().remove("kreaVariant");
                template.as_object_mut().unwrap().remove("sampler");
                template.as_object_mut().unwrap().remove("scheduler");
            }
            template["modelType"] = json!(model);
        }
        if let Some(editing) = patch.editing_model {
            template["editingModel"] = json!(editing);
        }
        if let Some(variant) = &patch.krea_variant {
            if template["modelType"] != "krea2" || !["turbo", "raw"].contains(&variant.as_str()) {
                return Err("kreaVariant must be turbo or raw for a Krea 2 generator.".into());
            }
            template["kreaVariant"] = json!(variant);
            template["defaultSteps"] = json!(if variant == "raw" { 52 } else { 8 });
        }
        if let Some(steps) = patch.default_steps {
            if !(2..=i32::MAX as u32).contains(&steps) {
                return Err("defaultSteps must be 2..2147483647.".into());
            }
            template["defaultSteps"] = json!(steps);
        }
        let features = slopus_core::models::generator_features(template["modelType"].as_str().unwrap_or("minimax-h3"));
        for (key, value, allowed) in [("sampler", &patch.sampler, &features.samplers), ("scheduler", &patch.scheduler, &features.schedulers)] {
            if let Some(value) = value {
                if value != "default" && !allowed.contains(value) { return Err(format!("Unsupported {key} for {}.", features.label)); }
                template[key] = json!(value);
            }
        }
        if let Some(attention) = &patch.attention {
            if !["exact", "flash2", "sage2", "sol"].contains(&attention.as_str()) {
                return Err("attention must be exact, flash2, sage2 or sol.".into());
            }
            template["attention"] = json!(attention);
        }
        if let Some(mode) = &patch.mode {
            if !["prompt", "animate", "remake-swap", "remake-edit", "pi-h3", "h3-hybrid"].contains(&mode.as_str()) {
                return Err("Unsupported generator mode.".into());
            }
            template["mode"] = json!(mode);
        }
        if let Some(cache) = patch.motion_cache {
            template["motionCache"] = json!(cache);
        }
        if let Some(cache) = patch.reference_cache {
            if template["modelType"] != "minimax-h3" {
                return Err("Reference caching is only available for MiniMax H3.".into());
            }
            template["referenceCache"] = json!(cache);
        }
        if let Some(paths) = &patch.paths {
            for (role, path) in paths {
                if !PATH_FIELDS.contains(&role.as_str()) {
                    return Err(format!("Unknown weight role '{role}'."));
                }
                let path = path.trim();
                validate_path(role, path)?;
                if template["paths"][role].as_str() != Some(path) {
                    // An old download source must not silently override the newly selected file.
                    if let Some(sources) =
                        template.get_mut("sources").and_then(Value::as_object_mut)
                    {
                        sources.remove(role);
                    }
                }
                template["paths"][role] = json!(path);
            }
        }
        if let Some(loras) = &patch.loras {
            let mut ids = std::collections::BTreeSet::new();
            for lora in loras {
                if !ids.insert(&lora.lora_id)
                    || !next
                        .loras
                        .iter()
                        .any(|l| l["id"].as_str() == Some(&lora.lora_id))
                {
                    return Err(format!("Unknown or duplicate LoRA '{}'.", lora.lora_id));
                }
                if !lora.strength.is_finite() || lora.strength.abs() > f32::MAX as f64 {
                    return Err("Invalid LoRA strength.".into());
                }
            }
            template["loras"] = serde_json::to_value(loras).map_err(|e| e.to_string())?;
        }
        if make_default {
            let roles = if template["modelType"] == "ace_music_v1_flash" {
                &["transformer"][..]
            } else {
                &PATH_FIELDS[..]
            };
            if roles.iter().any(|role| {
                let path = template["paths"][role].as_str().unwrap_or_default();
                is_url(path)
                    || path.is_empty()
                        && template["sources"][role]
                            .as_array()
                            .is_some_and(|s| !s.is_empty())
            }) || template["additionalSafetensors"]
                .as_array()
                .is_some_and(|entries| {
                    entries.iter().any(|entry| {
                        entry["downloadedPath"]
                            .as_str()
                            .is_none_or(|p| p.is_empty() || is_url(p) || !Path::new(p).is_file())
                    })
                })
            {
                return Err("Download the generator's weights and additional files before making it the default.".into());
            }
            for &role in roles {
                if (!features.video_generation && role == "audioVae") || (template["modelType"] != "moss" && role == "tokenizer") { continue; }
                if role == "textEncoder" && template["mode"] == "animate" {
                    continue;
                }
                let path = template["paths"][role].as_str().unwrap_or_default();
                if path.is_empty() || is_url(path) {
                    return Err("Download/configure the required local weights before making a generator the default.".into());
                }
                validate_path(role, path)?;
            }
            let loras_unready = template["loras"].as_array().is_some_and(|entries| {
                entries.iter().any(|entry| {
                    entry["enabled"] == true
                        && entry["strength"].as_f64() != Some(0.0)
                        && !next.loras.iter().any(|lora| {
                            lora["id"] == entry["loraId"]
                                && lora["needsPreparation"] != true
                                && lora["path"]
                                    .as_str()
                                    .is_some_and(|p| Path::new(p).is_file())
                        })
                })
            });
            if loras_unready {
                return Err(
                    "Prepare/download the selected LoRAs before making this generator the default."
                        .into(),
                );
            }
        }
        if let Some(index) = index {
            templates[index] = template;
        } else {
            templates.push(template);
        }
        if make_default {
            next.settings["defaultTemplateId"] = json!(id);
        }
    }
    Ok(next)
}
