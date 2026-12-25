# SlopFab 1.58 treats the edit source and reference list as mutually exclusive.
# Keep the native mask, strength and snapback path, and condition the transformer
# on the current edit source followed by the user's pictures. As with the audio
# pass, override only the shared library's copies, leaving the CLI untouched.
set(ideogram_dir "${CMAKE_CURRENT_SOURCE_DIR}/src/ideogram")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  "${ideogram_dir}/plan.cpp" "${ideogram_dir}/generate_pipeline.inc")
file(READ "${ideogram_dir}/plan.cpp" plan)
set(restriction [=[  if (r.image_edit.image && !r.reference_image_paths.empty())
    throw std::invalid_argument("Ideogram masked editing requires a single source image");]=])
string(REPLACE "${restriction}" "" patched_plan "${plan}")

file(READ "${ideogram_dir}/generate_pipeline.inc" pipeline)
set(original [=[    else
      for (const auto& path : request.reference_image_paths)
        images.push_back(load_reference_image(path));]=])
set(replacement [=[    for (const auto& path : request.reference_image_paths)
      images.push_back(load_reference_image(path));]=])
string(REPLACE "${original}" "${replacement}" patched_pipeline "${pipeline}")
if(patched_plan STREQUAL plan OR patched_pipeline STREQUAL pipeline)
  message(FATAL_ERROR "SlopFab's Ideogram edit handling changed. Review reference ordering.")
endif()

set(output "${CMAKE_CURRENT_BINARY_DIR}/slopus_ideogram")
file(CONFIGURE OUTPUT "${output}/plan.cpp" CONTENT "${patched_plan}" @ONLY)
file(CONFIGURE OUTPUT "${output}/generate_pipeline.inc" CONTENT "${patched_pipeline}" @ONLY)
target_include_directories(slopfab_c PRIVATE "${ideogram_dir}")
target_sources(slopfab_c PRIVATE "${output}/plan.cpp")
if(TARGET slopfab_cuda)
  configure_file("${ideogram_dir}/generate.cpp" "${output}/generate.cpp" COPYONLY)
  target_sources(slopfab_c PRIVATE "${output}/generate.cpp")
endif()
if(TARGET slopfab_vulkan)
  configure_file("${ideogram_dir}/generate_vulkan.cpp" "${output}/generate_vulkan.cpp" COPYONLY)
  target_sources(slopfab_c PRIVATE "${output}/generate_vulkan.cpp")
endif()
