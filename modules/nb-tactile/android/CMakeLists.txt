cmake_minimum_required(VERSION 3.13)
project(nb_preview)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_VERBOSE_MAKEFILE OFF)

find_package(ReactAndroid REQUIRED CONFIG)

find_library(LOG_LIB log)
find_library(GLES3_LIB GLESv3)
find_library(EGL_LIB EGL)

add_library(
  nb_preview
  SHARED
  src/main/cpp/nb_preview_jni.cpp
)

target_compile_options(
  nb_preview
  PRIVATE
  -O2
  -fexceptions
  -frtti
  -Wall
  -Wextra
  -Wno-unused-parameter
)

target_link_libraries(
  nb_preview
  ReactAndroid::jsi
  ${LOG_LIB}
  ${GLES3_LIB}
  ${EGL_LIB}
  android
)
