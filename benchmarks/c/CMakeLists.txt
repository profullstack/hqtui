cmake_minimum_required(VERSION 3.20)
project(hqtui_bench_c LANGUAGES C)
# -O2 for hqtui and the benchmark code alike; build.sh builds ncurses with -O2.
set(CMAKE_C_FLAGS_RELEASE "-O2 -DNDEBUG")
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
add_subdirectory(../../ports/c hqtui-c EXCLUDE_FROM_ALL)
get_target_property(HQTUI_C_VERSION hqtui VERSION)

add_executable(hqtui-bench hqtui.c)
target_link_libraries(hqtui-bench PRIVATE hqtui::c)
target_compile_definitions(hqtui-bench PRIVATE HQTUI_VERSION="${HQTUI_C_VERSION}")

set(NCURSES_PREFIX "${CMAKE_CURRENT_SOURCE_DIR}/vendor/install" CACHE PATH "ncurses install prefix")
add_executable(ncurses-bench ncurses.c)
target_include_directories(ncurses-bench PRIVATE ${NCURSES_PREFIX}/include/ncursesw ${NCURSES_PREFIX}/include)
target_link_libraries(ncurses-bench PRIVATE ${NCURSES_PREFIX}/lib/libncursesw.a)
