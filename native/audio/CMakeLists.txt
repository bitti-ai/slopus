cmake_minimum_required(VERSION 3.24)
project(slopus_audio LANGUAGES CXX)

# Song mastering, SheetSage2, HTDemucs and Whisper are outside Slopfab's public C API.
# Build with cmake -S native/audio -B build/audio -DSLOPFAB_SOURCE=...
# then cmake --build build/audio --config Release --target slopus_audio
set(SLOPFAB_SOURCE "${CMAKE_CURRENT_SOURCE_DIR}/../../../slopfab" CACHE PATH "Slopfab source tree")
set(SLOPFAB_BUILD_TESTS OFF CACHE BOOL "")
set(SLOPFAB_ENABLE_CUDA OFF CACHE BOOL "")
set(SLOPFAB_ENABLE_DIRECTSTORAGE OFF CACHE BOOL "")
set(SLOPFAB_EMBED_TOKENIZER OFF CACHE BOOL "")
add_subdirectory("${SLOPFAB_SOURCE}" slopfab EXCLUDE_FROM_ALL)
set_target_properties(slopfab_demucs PROPERTIES POSITION_INDEPENDENT_CODE ON)
add_library(slopus_audio SHARED bridge.cpp)
target_compile_features(slopus_audio PRIVATE cxx_std_17)
target_link_libraries(slopus_audio PRIVATE slopfab_whisper slopfab_demucs)
if(UNIX)
  target_link_options(slopus_audio PRIVATE -Wl,--exclude-libs,ALL -Wl,--no-undefined)
endif()
