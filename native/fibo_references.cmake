# SlopFab 1.58 accepts four Fibo inputs but treats edit pixels and paths as
# mutually exclusive. Keep the masked source first for both Qwen and the VAE.
set(fibo_dir "${CMAKE_CURRENT_SOURCE_DIR}/src/fibo")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  "${fibo_dir}/plan.cpp" "${fibo_dir}/generate_pipeline.inc")
file(READ "${fibo_dir}/plan.cpp" plan)
set(restriction [=[  if (r.image_edit.image && !r.reference_image_paths.empty())
    throw std::invalid_argument("Fibo masked editing requires exactly one source image");]=])
string(REPLACE "${restriction}" "" patched_plan "${plan}")
string(REPLACE "r.image_edit.image ? 1 : int64_t(r.reference_image_paths.size())"
  "int64_t(r.reference_image_paths.size()) + bool(r.image_edit.image)" counted_plan "${patched_plan}")

file(READ "${fibo_dir}/generate_pipeline.inc" pipeline)
set(original [=[    else
      for (const auto& path : request.reference_image_paths)
        images.push_back(
            crop_image(load_reference_image(path), plan.canvas_width, plan.canvas_height));]=])
set(replacement [=[    for (const auto& path : request.reference_image_paths)
      images.push_back(
          crop_image(load_reference_image(path), plan.canvas_width, plan.canvas_height));]=])
string(REPLACE "${original}" "${replacement}" patched_pipeline "${pipeline}")
if(patched_plan STREQUAL plan OR counted_plan STREQUAL patched_plan OR patched_pipeline STREQUAL pipeline)
  message(FATAL_ERROR "SlopFab's Fibo edit handling changed. Review reference ordering and tensor limits.")
endif()

# Compile only the shared library's copies, alongside the Ideogram overrides.
set(output "${CMAKE_CURRENT_BINARY_DIR}/slopus_fibo")
file(CONFIGURE OUTPUT "${output}/fibo_plan.cpp" CONTENT "${counted_plan}" @ONLY)
file(CONFIGURE OUTPUT "${output}/generate_pipeline.inc" CONTENT "${patched_pipeline}" @ONLY)
file(CONFIGURE OUTPUT "${output}/runtime.cuh" CONTENT "#include \"fibo/runtime.cuh\"\n" @ONLY)
target_sources(slopfab_c PRIVATE "${output}/fibo_plan.cpp")
if(TARGET slopfab_cuda)
  configure_file("${fibo_dir}/generate.cpp" "${output}/fibo_generate.cpp" COPYONLY)
  target_sources(slopfab_c PRIVATE "${output}/fibo_generate.cpp")
endif()
if(TARGET slopfab_vulkan)
  configure_file("${fibo_dir}/generate_vulkan.cpp" "${output}/fibo_generate_vulkan.cpp" COPYONLY)
  target_sources(slopfab_c PRIVATE "${output}/fibo_generate_vulkan.cpp")
endif()
