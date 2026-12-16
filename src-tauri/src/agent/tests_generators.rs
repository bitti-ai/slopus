use super::{generators::*, protocol::parse_turn_result, types::*, weights};
use serde_json::{json, Value};
use std::{fs, path::Path, sync::atomic::AtomicBool};

fn tensor_file(path: &Path, key: &str) {
    let header = json!({key:{"dtype":"F32","shape":[1],"data_offsets":[0,4]},"__metadata__":{"architecture":"test-model"}}).to_string();
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend(header.as_bytes());
    bytes.extend([0; 4]);
    fs::write(path, bytes).unwrap();
}

fn command(value: Value) -> GeneratorCommand {
    serde_json::from_value(value).unwrap()
}

#[test]
fn scans_headers_recursively_and_keeps_ambiguous_weights_unassigned() {
    let dir = tempfile::tempdir().unwrap();
    let child = dir.path().join("weights with spaces");
    fs::create_dir(&child).unwrap();
    tensor_file(
        &child.join("adapter.safetensors"),
        "diffusion.blocks.0.lora_A.weight",
    );
    tensor_file(&child.join("unknown.safetensors"), "encoder.weight");
    tensor_file(&child.join("audio_vae.safetensors"), "encoder.weight");
    fs::write(child.join("tokenizer.json"), "{}").unwrap();
    fs::write(child.join("opaque.bin"), "not a pickle to execute").unwrap();
    fs::write(child.join("ignored.txt"), "SECRET must not be read").unwrap();
    let result = weights::scan(dir.path().to_str().unwrap(), &AtomicBool::new(false)).unwrap();
    let files = result["files"].as_array().unwrap();
    assert_eq!(files.len(), 4);
    let adapter = files
        .iter()
        .find(|f| f["path"].as_str().unwrap().ends_with("adapter.safetensors"))
        .unwrap();
    assert_eq!(adapter["roleHints"], json!(["lora"]));
    assert_eq!(adapter["header"]["tensors"][0]["shape"], json!([1]));
    assert_eq!(adapter["header"]["tensorCount"], 1);
    assert_eq!(result["tokenizerDirectories"].as_array().unwrap().len(), 1);
    assert!(!result.to_string().contains("SECRET"));
    assert!(files
        .iter()
        .find(|f| f["path"].as_str().unwrap().ends_with("unknown.safetensors"))
        .unwrap()["roleHints"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(weights::scan("relative", &AtomicBool::new(false)).is_err());
    assert!(
        weights::scan(dir.path().to_str().unwrap(), &AtomicBool::new(true))
            .unwrap_err()
            .contains("cancelled")
    );
}

#[test]
fn malformed_headers_are_reported_without_loading_payloads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bad.safetensors");
    let mut budget = u64::MAX;
    fs::write(&path, u64::MAX.to_le_bytes()).unwrap();
    assert!(weights::inspect(&path, &mut budget)
        .unwrap()
        .get("inspectionError")
        .is_some());
    tensor_file(&path, "weight");
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(fs::metadata(&path).unwrap().len() - 1)
        .unwrap();
    assert!(
        weights::inspect(&path, &mut budget).unwrap()["inspectionError"]
            .as_str()
            .unwrap()
            .contains("offsets")
    );
}

#[test]
fn ace_music_bundle_is_a_single_transformer_with_embedded_text_encoders() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = dir.path().join("music.safetensors");
    let tensor = json!({"dtype":"F32","shape":[1],"data_offsets":[0,4]});
    let header = json!({
        "text_encoders.ace_lm_tokenizer_json": tensor,
        "text_encoders.lm.embed_tokens.weight": tensor,
        "model.diffusion_model.flow_head.weight": tensor,
    }).to_string();
    let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
    bytes.extend(header.as_bytes());
    bytes.extend([0; 4]);
    fs::write(&bundle, bytes).unwrap();
    let info = weights::inspect(&bundle, &mut 4096).unwrap();
    assert_eq!(info["roleHints"], json!(["transformer"]));
    let add = command(json!({"op":"generator.add","id":"ace","makeDefault":true,"settings":{
        "name":"My ACE", "modelType":"ace_music_v1_flash", "paths":{"transformer":bundle}
    }}));
    let context = prepare(&GeneratorContext::default(), &[add]).unwrap();
    let template = &context.settings["templates"][0];
    assert_eq!(template["defaultSteps"], 16);
    assert_eq!(template["attention"], "flash2");
    assert_eq!(context.settings["defaultTemplateId"], "ace");
}

#[test]
fn h3_reference_cache_preference_is_scoped_to_the_generator_family() {
    let add = command(json!({"op":"generator.add","id":"h3","settings":{
        "name":"H3", "modelType":"minimax-h3"
    }}));
    let context = prepare(&GeneratorContext::default(), &[add]).unwrap();
    let disable = command(json!({"op":"generator.set","id":"h3","settings":{"referenceCache":false}}));
    let edited = prepare(&context, &[disable.clone()]).unwrap();
    assert_eq!(edited.settings["templates"][0]["referenceCache"], false);
    let switch = command(json!({"op":"generator.set","id":"h3","settings":{"modelType":"moss"}}));
    let switched = prepare(&edited, &[switch]).unwrap();
    assert!(switched.settings["templates"][0].get("referenceCache").is_none());
    assert!(prepare(&switched, &[disable]).is_err());
}

#[test]
fn ideogram_generator_defaults_and_explicit_steps_survive_agent_updates() {
    let add = command(json!({"op":"generator.add","id":"ideogram","settings":{
        "name":"Ideogram local", "modelType":"ideogram4.6"
    }}));
    let context = prepare(&GeneratorContext::default(), &[add]).unwrap();
    let template = &context.settings["templates"][0];
    assert_eq!(template["defaultSteps"], 12);
    assert_eq!(template["attention"], "flash2");
    assert_eq!(template["editingModel"], true);
    let update = command(json!({"op":"generator.set","id":"ideogram","settings":{"defaultSteps":16}}));
    assert_eq!(prepare(&context, &[update]).unwrap().settings["templates"][0]["defaultSteps"], 16);
}

#[test]
fn krea_generator_recipes_are_generation_only_and_keep_explicit_steps() {
    for (variant, default_steps) in [("turbo", 8), ("raw", 52)] {
        let add = command(json!({"op":"generator.add","id":"krea","settings":{
            "name":"Krea", "modelType":"krea2", "kreaVariant":variant
        }}));
        let context = prepare(&GeneratorContext::default(), &[add]).unwrap();
        let template = &context.settings["templates"][0];
        assert_eq!(template["defaultSteps"], default_steps);
        assert_eq!(template["attention"], "flash2");
        assert_eq!(template["editingModel"], false);
        assert_eq!(template["kreaVariant"], variant);
        let edit = command(json!({"op":"generator.set","id":"krea","settings":{
            "kreaVariant":"raw", "defaultSteps":60
        }}));
        let changed = prepare(&context, &[edit]).unwrap();
        assert_eq!(changed.settings["templates"][0]["defaultSteps"], 60);
    }
    let invalid = command(json!({"op":"generator.add","id":"bad","settings":{
        "name":"Bad", "modelType":"moss", "kreaVariant":"raw"
    }}));
    assert!(prepare(&GeneratorContext::default(), &[invalid]).is_err());
}

#[test]
fn command_batches_preserve_other_settings_and_are_atomic() {
    let add = command(
        json!({"op":"generator.add","id":"custom","settings":{"name":"Custom","attention":"sol","paths":{"transformer":"https://example.com/model.safetensors"}}}),
    );
    let mut context = prepare(&GeneratorContext::default(), &[add.clone()]).unwrap();
    assert_eq!(context.settings["templates"][0]["attention"], "sol");
    context.settings["templates"][0]["sources"] = json!({"transformer":[{"url":"https://example.com/model.safetensors","gpuModel":"","minVramGb":0}],"audioVae":[{"url":"https://example.com/audio.bin"}]});
    context.settings["templates"][0]["additionalSafetensors"] =
        json!([{"id":"conditioning","url":"https://example.com/fixed.safetensors"}]);
    let original = context.settings.clone();
    let edit = command(
        json!({"op":"generator.set","id":"custom","settings":{"name":"Renamed","paths":{"transformer":""}}}),
    );
    let changed = prepare(&context, &[edit.clone()]).unwrap();
    assert_eq!(changed.settings["templates"][0]["name"], "Renamed");
    assert_eq!(changed.settings["templates"][0]["defaultSteps"], 20);
    assert!(changed.settings["templates"][0]["sources"]
        .get("transformer")
        .is_none());
    assert_eq!(
        changed.settings["templates"][0]["sources"]["audioVae"],
        original["templates"][0]["sources"]["audioVae"]
    );
    assert_eq!(
        changed.settings["templates"][0]["additionalSafetensors"],
        original["templates"][0]["additionalSafetensors"]
    );
    assert!(prepare(&context, &[edit, add]).is_err());
    assert_eq!(context.settings, original);
    let info = read(
        &context,
        &GeneratorRead::Get {
            id: "custom".into(),
        },
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(info["paths"]["transformer"]["state"], "downloadUrl");
    assert!(read(
        &context,
        &GeneratorRead::Get {
            id: "missing".into()
        },
        &AtomicBool::new(false)
    )
    .is_err());
}

#[test]
fn generator_sampling_choices_validate_and_reset_on_model_change() {
    let add = command(json!({"op":"generator.add","id":"sampler","settings":{
        "name":"Sampling", "modelType":"krea2", "sampler":"er_sde", "scheduler":"beta"
    }}));
    let context = prepare(&GeneratorContext::default(), &[add]).unwrap();
    assert_eq!(context.settings["templates"][0]["sampler"], "er_sde");
    assert_eq!(context.settings["templates"][0]["scheduler"], "beta");
    let invalid = command(json!({"op":"generator.set","id":"sampler","settings":{"sampler":"ab2"}}));
    assert!(prepare(&context, &[invalid]).unwrap_err().contains("Unsupported sampler"));
    let reset = command(json!({"op":"generator.set","id":"sampler","settings":{"sampler":"default","scheduler":"default"}}));
    let reset = prepare(&context, &[reset]).unwrap();
    assert_eq!(reset.settings["templates"][0]["sampler"], "default");
    let change = command(json!({"op":"generator.set","id":"sampler","settings":{"modelType":"moss"}}));
    let changed = prepare(&context, &[change]).unwrap();
    assert!(changed.settings["templates"][0].get("sampler").is_none());
    assert!(changed.settings["templates"][0].get("scheduler").is_none());
}

#[test]
fn validates_roles_paths_ranges_and_lora_registration() {
    let dir = tempfile::tempdir().unwrap();
    let lora = dir.path().join("adapter.safetensors");
    tensor_file(&lora, "blocks.0.lora_down.weight");
    for settings in [
        json!({"name":"Bad","defaultSteps":1}),
        json!({"name":"Bad","attention":"imaginary"}),
        json!({"name":"Bad","modelType":"unrelated"}),
        json!({"name":"Bad","paths":{"unknown":""}}),
        json!({"name":"Bad","paths":{"transformer":"relative.bin"}}),
        json!({"name":"Bad","paths":{"transformer":lora}}),
    ] {
        let add = command(json!({"op":"generator.add","id":"bad","settings":settings}));
        assert!(prepare(&GeneratorContext::default(), &[add]).is_err());
    }
    let registered = prepare(&GeneratorContext::default(),&[
        command(json!({"op":"generator.lora.add","id":"adapter","name":"Adapter","path":lora,"stepOverride":4})),
        command(json!({"op":"generator.add","id":"custom","settings":{"name":"Custom","loras":[{"loraId":"adapter","enabled":true,"strength":0.8}]}})),
    ]).unwrap();
    assert_eq!(registered.loras[0]["needsPreparation"], true);
    assert_eq!(
        registered.settings["templates"][0]["loras"][0]["loraId"],
        "adapter"
    );
    assert!(prepare(
        &registered,
        &[command(
            json!({"op":"generator.set","id":"custom","settings":{},"makeDefault":true})
        )]
    )
    .is_err());
}

#[test]
fn parses_generator_contract_and_rejects_unknown_fields() {
    assert!(matches!(
        parse_turn_result(r#"{"kind":"inspect","requests":[{"op":"generator.list"}]}"#).unwrap(),
        AgentTurnResult::Inspect { .. }
    ));
    let raw = r#"{"kind":"generatorCommands","summary":"Created","commands":[{"op":"generator.add","id":"a","settings":{"name":"A"}}]}"#;
    assert!(matches!(
        parse_turn_result(raw).unwrap(),
        AgentTurnResult::GeneratorCommands { .. }
    ));
    assert!(parse_turn_result(&raw.replace("\"name\":\"A\"", "\"apiKey\":\"secret\"")).is_err());
    assert!(parse_turn_result(r#"{"kind":"inspect","requests":[]}"#).is_err());
    assert!(
        parse_turn_result(r#"{"kind":"generatorCommands","summary":"Empty","commands":[]}"#)
            .is_err()
    );
    assert!(parse_turn_result(r#"{"kind":"inspect","requests":[{"op":"generator.scan","folder":"D:/weights","execute":true}]}"#).is_err());
}

#[test]
fn endpoint_turn_inspects_weights_then_corrects_and_returns_generator_commands() {
    inspect_weights_and_edit_generators(AgentScope::Project);
}

#[test]
fn settings_turn_inspects_weights_and_edits_generators_without_a_project() {
    inspect_weights_and_edit_generators(AgentScope::Settings);
}

fn inspect_weights_and_edit_generators(scope: AgentScope) {
    use crate::project::{ProjectConfig, ProviderOption, ProviderSetting};
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread,
        time::Duration,
    };
    let dir = tempfile::tempdir().unwrap();
    let fixture = include_str!("../../../fixtures/project-v1-complete.json");
    if scope == AgentScope::Project {
        fs::write(dir.path().join(crate::project::storage::PROJECT_FILE_NAME), fixture).unwrap();
    }
    tensor_file(
        &dir.path().join("minimax_h3.safetensors"),
        "blocks.0.weight",
    );
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
    let folder = dir.path().to_string_lossy().to_string();
    let server = thread::spawn(move || {
        let mut bodies = Vec::new();
        let mut replies = vec![
            json!({"kind":"inspect","requests":[{"op":"generator.scan","folder":folder}]}),
            json!({"kind":"generatorCommands","summary":"Invalid","commands":[{"op":"generator.add","id":"new","settings":{"name":"New","defaultSteps":1}}]}),
            json!({"kind":"generatorCommands","summary":"Created","commands":[{"op":"generator.add","id":"new","settings":{"name":"New","defaultSteps":20}}]}),
        ];
        if scope == AgentScope::Settings {
            replies.insert(0, json!({"kind":"inspect","requests":[{"op":"timeline.capture","at":0}]}));
        }
        for reply in replies {
            let started = std::time::Instant::now();
            let (mut socket, _) = loop {
                match listener.accept() {
                    Ok(socket) => break socket,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(
                            started.elapsed() < Duration::from_secs(10),
                            "Timed out awaiting provider request"
                        );
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(e) => panic!("{e}"),
                }
            };
            // Windows can inherit the listener's nonblocking mode. The request
            // reader needs blocking reads with the timeout below.
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut length = 0;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse::<usize>().unwrap();
                }
                assert!(!line.is_empty());
            }
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes).unwrap();
            bodies.push(serde_json::from_slice::<Value>(&bytes).unwrap());
            let body =
                json!({"choices":[{"message":{"role":"assistant","content":reply.to_string()}}]})
                    .to_string();
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
        bodies
    });
    let mut config: ProjectConfig = serde_json::from_str(fixture).unwrap();
    config.provider_settings.insert(
        "local".into(),
        ProviderSetting {
            enabled: true,
            model: Some("test-model".into()),
            options: std::collections::BTreeMap::from([
                ("endpoint".into(), ProviderOption::String(endpoint)),
                (
                    "apiKey".into(),
                    ProviderOption::String("private-secret".into()),
                ),
            ]),
        },
    );
    let request = AgentTurnRequest {
        request_id: "generator-test".into(),
        scope,
        folder_path: if scope == AgentScope::Settings { String::new() } else { dir.path().to_string_lossy().into() },
        provider: ProviderId::Local,
        prompt: "Inspect this folder and create a generator".into(),
        config,
        conversation: vec![],
        generators: GeneratorContext::default(),
    };
    let response = super::AgentRuntime::default().run(request, |_| {}).unwrap();
    assert!(matches!(
        response.result,
        AgentTurnResult::GeneratorCommands { .. }
    ));
    assert!(response
        .events
        .iter()
        .any(|event| matches!(event, AgentEvent::Validation { .. })));
    let bodies = server.join().unwrap();
    let offset = usize::from(scope == AgentScope::Settings);
    if scope == AgentScope::Settings {
        assert!(bodies[0].to_string().contains("Settings-only session without an open project"));
        assert!(bodies[1].to_string().contains("Settings sessions allow only"));
    }
    for body in &bodies[1 + offset..] {
        let prompt = body["messages"][1]["content"].as_str().unwrap();
        assert!(prompt.contains("minimax_h3.safetensors"));
        assert!(prompt.contains("tensorCount"));
        assert!(!prompt.contains("private-secret"));
    }
    assert!(bodies[2 + offset].to_string().contains("defaultSteps must be"));
    // Inspection and provider validation never write settings or the project.
    let project_file = dir.path().join(crate::project::storage::PROJECT_FILE_NAME);
    if scope == AgentScope::Settings { assert!(!project_file.exists()); }
    else { assert_eq!(fs::read_to_string(project_file).unwrap(), fixture); }
}

#[test]
fn fibo_generator_uses_image_defaults_and_needs_no_audio_or_tokenizer() {
    let dir = tempfile::tempdir().unwrap();
    let weights = dir.path().join("weights.safetensors");
    tensor_file(&weights, "weight");
    let add = command(json!({"op":"generator.add", "id":"fibo", "makeDefault":true,
        "settings":{"name":"Fibo", "modelType":"fibo2", "paths":{
            "transformer":weights, "textEncoder":weights, "videoVae":weights
        }}}));
    let result = prepare(&GeneratorContext::default(), &[add]).unwrap();
    assert_eq!(result.settings["defaultTemplateId"], "fibo");
    let template = &result.settings["templates"][0];
    assert_eq!(template["defaultSteps"], 4);
    assert_eq!(template["attention"], "flash2");
}

#[test]
fn generator_editing_flag_survives_agent_changes() {
    let context = prepare(&GeneratorContext::default(), &[command(json!({"op":"generator.add", "id":"fibo-base",
        "settings":{"name":"Fibo Base", "modelType":"fibo2", "editingModel":false}}))]).unwrap();
    assert_eq!(context.settings["templates"][0]["editingModel"], false);
    let updated = prepare(&context, &[command(json!({"op":"generator.set", "id":"fibo-base",
        "settings":{"editingModel":true}}))]).unwrap();
    assert_eq!(updated.settings["templates"][0]["editingModel"], true);
}
