#!/usr/bin/env bash
# Builds the voice assistant's speech recogniser (whisper-cli from whisper.cpp, MIT licence)
# for Windows x64 with MinGW, the way the files on aniblox.pages.dev/voice/ were made.
# Needs: git, cmake, g++-mingw-w64-x86-64-posix. Output: ./voice-out/whisper-avx2.exe, whisper-sse.exe
# After a rebuild, put the new SHA-256 into src-tauri/src/voice.rs (ENGINE_AVX2 / ENGINE_SSE).
set -euo pipefail
COMMIT=00c1630c14fc8fc187aa4c5ae3975d81ac2e6517 # v1.9.6
rm -rf whisper && git init -q whisper && cd whisper
git remote add origin https://github.com/ggml-org/whisper.cpp
git fetch -q --depth 1 origin "$COMMIT" && git checkout -q FETCH_HEAD
# older MinGW headers lack the Windows 11 thread power-throttling struct: skip that hint
sed -i 's/#if _WIN32_WINNT >= 0x0602$/#if _WIN32_WINNT >= 0x0602 \&\& defined(THREAD_POWER_THROTTLING_CURRENT_VERSION)/' ggml/src/ggml-cpu/ggml-cpu.c
cat > mingw.cmake <<'T'
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR x86_64)
set(CMAKE_C_COMPILER x86_64-w64-mingw32-gcc-posix)
set(CMAKE_CXX_COMPILER x86_64-w64-mingw32-g++-posix)
set(CMAKE_RC_COMPILER x86_64-w64-mingw32-windres)
set(CMAKE_FIND_ROOT_PATH /usr/x86_64-w64-mingw32)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
T
common="-DCMAKE_TOOLCHAIN_FILE=mingw.cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DCMAKE_EXE_LINKER_FLAGS=-static"
cmake -B w-avx2 $common -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON && cmake --build w-avx2 -j --target whisper-cli
cmake -B w-sse $common -DGGML_AVX=OFF -DGGML_AVX2=OFF -DGGML_FMA=OFF -DGGML_F16C=OFF && cmake --build w-sse -j --target whisper-cli
mkdir -p ../voice-out
x86_64-w64-mingw32-strip -o ../voice-out/whisper-avx2.exe w-avx2/bin/whisper-cli.exe
x86_64-w64-mingw32-strip -o ../voice-out/whisper-sse.exe w-sse/bin/whisper-cli.exe
cd ../voice-out && sha256sum *.exe

# ── Windows on ARM (native ARM64, no x64 emulation) ──
# Needs llvm-mingw (https://github.com/mstorsjo/llvm-mingw, e.g. 20261215 ucrt) in $LLVM_MINGW.
# Output: whisper-arm64-dot.exe (ARMv8.2 + dot product: Snapdragon 850 and newer) and
#         whisper-arm64-base.exe (plain ARMv8 for older chips).
if [ -n "${LLVM_MINGW:-}" ]; then
  cd ../whisper
  cat > arm.cmake <<T
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR ARM64)
set(CMAKE_C_COMPILER $LLVM_MINGW/bin/aarch64-w64-mingw32-clang)
set(CMAKE_CXX_COMPILER $LLVM_MINGW/bin/aarch64-w64-mingw32-clang++)
set(CMAKE_RC_COMPILER $LLVM_MINGW/bin/aarch64-w64-mingw32-windres)
set(CMAKE_FIND_ROOT_PATH $LLVM_MINGW/aarch64-w64-mingw32)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
T
  arm="-DCMAKE_TOOLCHAIN_FILE=arm.cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DCMAKE_EXE_LINKER_FLAGS=-static"
  cmake -B a-dot $arm -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 && cmake --build a-dot -j --target whisper-cli
  cmake -B a-base $arm -DGGML_CPU_ARM_ARCH=armv8-a && cmake --build a-base -j --target whisper-cli
  "$LLVM_MINGW/bin/llvm-strip" -o ../voice-out/whisper-arm64-dot.exe a-dot/bin/whisper-cli.exe
  "$LLVM_MINGW/bin/llvm-strip" -o ../voice-out/whisper-arm64-base.exe a-base/bin/whisper-cli.exe
  cd ../voice-out && sha256sum whisper-arm64-*.exe
fi
