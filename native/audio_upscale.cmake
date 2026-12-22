# SlopFab 1.58 only enters its frozen-video audio pass after joint sampling.
# Build a DLL-local copy of the runner so our bridge can supply that pass's
# input from a completed Take. Leave the CLI and the upstream sources alone.
set(runner_path "${CMAKE_CURRENT_SOURCE_DIR}/src/generate.cpp")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${runner_path}")
file(READ "${runner_path}" runner)
set(original [=[    const int total_steps = plan.num_model_evaluations();
    const int refine_steps = options.audio_refine_steps;
    const int all_steps = total_steps + refine_steps;
    const std::vector<LoraSpec> no_adapters;
    for (int pass = plan.split_evaluation ? 0 : 1; pass <= (refine_steps ? 2 : 1); ++pass) {]=])
set(replacement [=[    const int refine_steps = options.audio_refine_steps;
    // Only slopus_request_audio_upscale_v1 sets init_latents_path on the DLL.
    const bool saved_take = refine_steps && !options.init_latents_path.empty();
    if (saved_take) {
      video_rows = std::move(init_video);
      audio_rows = std::move(init_audio);
    }
    const int total_steps = saved_take ? 0 : plan.num_model_evaluations();
    const int all_steps = total_steps + refine_steps;
    const std::vector<LoraSpec> no_adapters;
    const int first_pass = saved_take ? 2 : plan.split_evaluation ? 0 : 1;
    for (int pass = first_pass; pass <= (refine_steps ? 2 : 1); ++pass) {]=])
string(REPLACE "${original}" "${replacement}" patched "${runner}")
if(patched STREQUAL runner)
  message(FATAL_ERROR "SlopFab's sampling loop changed. Review the saved Take audio pass.")
endif()
set(output "${CMAKE_CURRENT_BINARY_DIR}/slopus_generate.cpp")
file(CONFIGURE OUTPUT "${output}" CONTENT "${patched}" @ONLY)
target_sources(slopfab_c PRIVATE "${output}")
