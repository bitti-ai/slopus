# Pass -DCMAKE_PROJECT_slopfab_INCLUDE=<absolute path to this file> when
# configuring Slopfab. Share its CUDA runtime and loader with the C API.
function(slopus_add_speech)
  if(TARGET slopfab_c AND TARGET slopfab_cuda)
    target_sources(slopfab_c PRIVATE src/drama3/prompt.cpp "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/speech.cpp")
    target_include_directories(slopfab_c PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src" "${CMAKE_CURRENT_SOURCE_DIR}/src/drama3")
  endif()
endfunction()
cmake_language(DEFER CALL slopus_add_speech)
