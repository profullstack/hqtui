cmake_minimum_required(VERSION 3.20)
project(hqtui_bench_cpp LANGUAGES C CXX)
# -O2 for hqtui, FTXUI and the benchmark code alike.
set(CMAKE_C_FLAGS_RELEASE "-O2 -DNDEBUG")
set(CMAKE_CXX_FLAGS_RELEASE "-O2 -DNDEBUG")
set(CMAKE_CXX_STANDARD 17)
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)

add_subdirectory(../../ports/cpp hqtui-cpp EXCLUDE_FROM_ALL)
get_target_property(HQTUI_C_VERSION hqtui VERSION)
add_executable(hqtui-bench hqtui.cpp)
target_link_libraries(hqtui-bench PRIVATE hqtui::cpp)
target_compile_definitions(hqtui-bench PRIVATE HQTUI_VERSION="${HQTUI_C_VERSION}")

# FTXUI, pinned to a release tarball, fetched into the build directory.
set(FTXUI_TAG 7.0.3)
include(FetchContent)
set(FTXUI_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(FTXUI_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(FTXUI_BUILD_DOCS OFF CACHE BOOL "" FORCE)
set(FTXUI_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
set(FTXUI_QUIET ON CACHE BOOL "" FORCE)
FetchContent_Declare(ftxui
  URL https://github.com/ArthurSonzogni/FTXUI/archive/refs/tags/v${FTXUI_TAG}.tar.gz
  URL_HASH SHA256=e7c62ffe19009759821b4f0f8df7f2a6fb83784c3a9f1477d81f56d3ee723c88
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
  EXCLUDE_FROM_ALL)
FetchContent_MakeAvailable(ftxui)
add_executable(ftxui-bench ftxui.cpp)
target_link_libraries(ftxui-bench PRIVATE ftxui::dom ftxui::screen)
target_compile_definitions(ftxui-bench PRIVATE FTXUI_VERSION="${FTXUI_TAG}")
