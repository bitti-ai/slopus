cmake_minimum_required(VERSION 3.24)
project(slopus_sheetsage LANGUAGES CXX)

# SheetSage2 is part of Slopfab's static audio library, outside its public C API.
# Build with cmake -S native/sheetsage -B build/sheetsage -DSLOPFAB_SOURCE=...
# then cmake --build build/sheetsage --config Release --target slopus_sheetsage
set(SLOPFAB_SOURCE "${CMAKE_CURRENT_SOURCE_DIR}/../../../slopfab" CACHE PATH "Slopfab source tree")
set(SLOPFAB_BUILD_TESTS OFF CACHE BOOL "")
set(SLOPFAB_ENABLE_CUDA OFF CACHE BOOL "")
set(SLOPFAB_ENABLE_DIRECTSTORAGE OFF CACHE BOOL "")
set(SLOPFAB_EMBED_TOKENIZER OFF CACHE BOOL "")
add_subdirectory("${SLOPFAB_SOURCE}" slopfab EXCLUDE_FROM_ALL)
add_library(slopus_sheetsage SHARED bridge.cpp)
target_compile_features(slopus_sheetsage PRIVATE cxx_std_17)
target_link_libraries(slopus_sheetsage PRIVATE slopfab_whisper)
if(UNIX)
  target_link_options(slopus_sheetsage PRIVATE -Wl,--exclude-libs,ALL -Wl,--no-undefined)
endif()
