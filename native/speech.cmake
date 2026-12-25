# Pass -DCMAKE_PROJECT_slopfab_INCLUDE=<absolute path to this file> when
# configuring Slopfab. Share the generation backends with the C API.
function(slopus_add_speech)
  if(TARGET slopfab_c)
    include("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/audio_upscale.cmake")
    include("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/ideogram_references.cmake")
    include("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/fibo_references.cmake")
    target_sources(slopfab_c PRIVATE src/drama3/prompt.cpp "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/speech.cpp")
    target_include_directories(slopfab_c PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src" "${CMAKE_CURRENT_SOURCE_DIR}/src/drama3")
    if(TARGET slopfab_vulkan)
      # SlopFab normally compiles these sources only into its CLI.
      target_sources(slopfab_c PRIVATE src/drama3/model_vulkan.cpp src/drama3/codec_vulkan.cpp)
      target_include_directories(slopfab_c PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/generated")
    endif()
  endif()
endfunction()
cmake_language(DEFER CALL slopus_add_speech)
