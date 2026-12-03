#include <jni.h>
#include <jsi/jsi.h>
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>
#include <android/log.h>
#include <dlfcn.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#ifndef EGL_NATIVE_BUFFER_ANDROID
#define EGL_NATIVE_BUFFER_ANDROID 0x3140
#endif

#ifndef EGL_IMAGE_PRESERVED_KHR
#define EGL_IMAGE_PRESERVED_KHR 0x30D2
#endif

struct AHardwareBuffer;

namespace jsi = facebook::jsi;

namespace {

using FnAHardwareBufferAcquire = void (*)(AHardwareBuffer *);
using FnAHardwareBufferRelease = void (*)(AHardwareBuffer *);
using FnEglGetNativeClientBuffer = EGLClientBuffer (*)(const AHardwareBuffer *);
using FnEglCreateImageKHR = EGLImageKHR (*)(EGLDisplay, EGLContext, EGLenum, EGLClientBuffer, const EGLint *);
using FnEglDestroyImageKHR = EGLBoolean (*)(EGLDisplay, EGLImageKHR);
using FnGlEglImageTargetTexture2DOES = void (*)(GLenum, GLeglImageOES);

FnAHardwareBufferAcquire gAcquireHwBuf = nullptr;
FnAHardwareBufferRelease gReleaseHwBuf = nullptr;
FnEglGetNativeClientBuffer gEglGetNativeClientBuffer = nullptr;
FnEglCreateImageKHR gEglCreateImageKHR = nullptr;
FnEglDestroyImageKHR gEglDestroyImageKHR = nullptr;
FnGlEglImageTargetTexture2DOES gGlEglImageTargetTex2D = nullptr;

std::once_flag gHwBufInitOnce;
std::once_flag gEglExtInitOnce;

void ensureHwBufferFns() {
  std::call_once(gHwBufInitOnce, []() {
    void *lib = dlopen("libnativewindow.so", RTLD_NOW);
    if (!lib) {
      lib = dlopen("libandroid.so", RTLD_NOW);
    }
    if (lib) {
      gAcquireHwBuf = reinterpret_cast<FnAHardwareBufferAcquire>(dlsym(lib, "AHardwareBuffer_acquire"));
      gReleaseHwBuf = reinterpret_cast<FnAHardwareBufferRelease>(dlsym(lib, "AHardwareBuffer_release"));
    }
    if (!gAcquireHwBuf) {
      gAcquireHwBuf = reinterpret_cast<FnAHardwareBufferAcquire>(dlsym(RTLD_DEFAULT, "AHardwareBuffer_acquire"));
    }
    if (!gReleaseHwBuf) {
      gReleaseHwBuf = reinterpret_cast<FnAHardwareBufferRelease>(dlsym(RTLD_DEFAULT, "AHardwareBuffer_release"));
    }
  });
}

void ensureEglExtFns() {
  std::call_once(gEglExtInitOnce, []() {
    gEglGetNativeClientBuffer = reinterpret_cast<FnEglGetNativeClientBuffer>(
      eglGetProcAddress("eglGetNativeClientBufferANDROID"));
    gEglCreateImageKHR = reinterpret_cast<FnEglCreateImageKHR>(
      eglGetProcAddress("eglCreateImageKHR"));
    gEglDestroyImageKHR = reinterpret_cast<FnEglDestroyImageKHR>(
      eglGetProcAddress("eglDestroyImageKHR"));
    gGlEglImageTargetTex2D = reinterpret_cast<FnGlEglImageTargetTexture2DOES>(
      eglGetProcAddress("glEGLImageTargetTexture2DOES"));
  });
}

// Single-slot latest camera hardware buffer shared between VisionCamera thread and GL thread.
std::atomic<uint64_t> gSubmitLogCount{0};
std::atomic<uint64_t> gBindErrorCount{0};
std::atomic<bool> gLoggedFirstBindSuccess{false};
std::mutex gFrameMutex;
std::condition_variable gWakeCv;
AHardwareBuffer *gLatestBuffer = nullptr;
int32_t gLatestRotCW = 0;
bool gLatestMirrored = false;
int32_t gLatestWidth = 0;
int32_t gLatestHeight = 0;
uint64_t gLatestSeq = 0;
bool gManualWake = false;

// Active bound resources owned strictly by the GL render thread.
AHardwareBuffer *gBoundBuffer = nullptr;
EGLImageKHR gBoundEglImage = EGL_NO_IMAGE_KHR;
EGLDisplay gBoundDisplay = EGL_NO_DISPLAY;
int32_t gBoundRotCW = 0;
bool gBoundMirrored = false;
int32_t gBoundWidth = 0;
int32_t gBoundHeight = 0;
uint64_t gBoundSeq = 0;

void releaseActiveGlBinding() {
  ensureHwBufferFns();
  ensureEglExtFns();
  if (gBoundEglImage != EGL_NO_IMAGE_KHR && gBoundDisplay != EGL_NO_DISPLAY && gEglDestroyImageKHR) {
    gEglDestroyImageKHR(gBoundDisplay, gBoundEglImage);
  }
  gBoundEglImage = EGL_NO_IMAGE_KHR;
  gBoundDisplay = EGL_NO_DISPLAY;

  if (gBoundBuffer && gReleaseHwBuf) {
    gReleaseHwBuf(gBoundBuffer);
  }
  gBoundBuffer = nullptr;
  gBoundSeq = 0;
}

class NbFrameSinkHostObject final : public jsi::HostObject {
public:
  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const std::string key = name.utf8(rt);
    if (key == "REANIMATED_MAGIC_KEY") {
      return jsi::Value(true);
    }

    if (key == "submitFrame") {
      return jsi::Function::createFromHostFunction(
        rt,
        name,
        5,
        [](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (count < 1) {
            return jsi::Value(false);
          }

          ensureHwBufferFns();
          if (!gAcquireHwBuf || !gReleaseHwBuf) {
            if (gBindErrorCount.fetch_add(1) < 3) {
              __android_log_print(ANDROID_LOG_ERROR, "NbPreview", "AHardwareBuffer symbols missing acq=%p rel=%p", gAcquireHwBuf, gReleaseHwBuf);
            }
            return jsi::Value(false);
          }

          uint64_t ptrAddr = 0;
          if (args[0].isBigInt()) {
            ptrAddr = args[0].getBigInt(runtime).getUint64(runtime);
          } else if (args[0].isNumber()) {
            const double num = args[0].getNumber();
            if (num > 0) {
              ptrAddr = static_cast<uint64_t>(num);
            }
          }
          if (ptrAddr == 0) {
            if (gBindErrorCount.fetch_add(1) < 3) {
              __android_log_print(ANDROID_LOG_ERROR, "NbPreview", "submitFrame received null ptr (isBigInt=%d isNum=%d)", args[0].isBigInt(), args[0].isNumber());
            }
            return jsi::Value(false);
          }

          const int32_t rotCW = (count >= 2 && args[1].isNumber())
            ? static_cast<int32_t>(args[1].getNumber())
            : 0;
          const bool mirrored = (count >= 3 && args[2].isBool())
            ? args[2].getBool()
            : false;
          const int32_t width = (count >= 4 && args[3].isNumber())
            ? static_cast<int32_t>(args[3].getNumber())
            : 0;
          const int32_t height = (count >= 5 && args[4].isNumber())
            ? static_cast<int32_t>(args[4].getNumber())
            : 0;

          AHardwareBuffer *buf = reinterpret_cast<AHardwareBuffer *>(static_cast<uintptr_t>(ptrAddr));
          if (!buf) {
            return jsi::Value(false);
          }

          if (gSubmitLogCount.fetch_add(1) < 3) {
            __android_log_print(ANDROID_LOG_INFO, "NbPreview", "submitFrame buf=%p w=%d h=%d rot=%d mir=%d", buf, width, height, rotCW, mirrored ? 1 : 0);
          }

          // Acquire BEFORE JS calls nb.release() + frame.dispose().
          gAcquireHwBuf(buf);

          AHardwareBuffer *old = nullptr;
          {
            std::lock_guard<std::mutex> lock(gFrameMutex);
            old = gLatestBuffer;
            gLatestBuffer = buf;
            gLatestRotCW = rotCW;
            gLatestMirrored = mirrored;
            gLatestWidth = width;
            gLatestHeight = height;
            gLatestSeq += 1;
          }
          if (old) {
            gReleaseHwBuf(old);
          }
          gWakeCv.notify_one();
          return jsi::Value(true);
        }
      );
    }

    return jsi::Value::undefined();
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    std::vector<jsi::PropNameID> props;
    props.push_back(jsi::PropNameID::forAscii(rt, "submitFrame"));
    props.push_back(jsi::PropNameID::forAscii(rt, "REANIMATED_MAGIC_KEY"));
    return props;
  }
};

} // namespace

extern "C" {

JNIEXPORT void JNICALL
Java_expo_modules_nbtactile_NbPreviewNative_nativeInstallFrameSink(
  JNIEnv *,
  jclass,
  jlong jsiRuntimePtr
) {
  if (jsiRuntimePtr == 0) {
    return;
  }
  jsi::Runtime &rt = *reinterpret_cast<jsi::Runtime *>(static_cast<uintptr_t>(jsiRuntimePtr));
  auto sink = std::make_shared<NbFrameSinkHostObject>();
  rt.global().setProperty(rt, "__nbFrameSink", jsi::Object::createFromHostObject(rt, sink));
  __android_log_print(ANDROID_LOG_INFO, "NbPreview", "Installed __nbFrameSink JSI HostObject on runtime=%p", &rt);
}

JNIEXPORT void JNICALL
Java_expo_modules_nbtactile_NbPreviewNative_nativeWakeRenderThread(
  JNIEnv *,
  jclass
) {
  {
    std::lock_guard<std::mutex> lock(gFrameMutex);
    gManualWake = true;
  }
  gWakeCv.notify_all();
}

JNIEXPORT jboolean JNICALL
Java_expo_modules_nbtactile_NbPreviewNative_nativeWaitForNextFrame(
  JNIEnv *,
  jclass,
  jlong lastSeq,
  jint timeoutMs
) {
  std::unique_lock<std::mutex> lock(gFrameMutex);
  const auto pred = [lastSeq]() {
    return gManualWake || (gLatestBuffer != nullptr && gLatestSeq != static_cast<uint64_t>(lastSeq));
  };
  const bool woken = gWakeCv.wait_for(
    lock,
    std::chrono::milliseconds(timeoutMs > 0 ? timeoutMs : 16),
    pred
  );
  const bool wasManual = gManualWake;
  gManualWake = false;
  return (woken || wasManual) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL
Java_expo_modules_nbtactile_NbPreviewNative_nativeBindLatestFrameToOes(
  JNIEnv *env,
  jclass,
  jlong lastSeq,
  jint oesTexId,
  jintArray outMeta
) {
  ensureHwBufferFns();
  ensureEglExtFns();

  AHardwareBuffer *freshBuf = nullptr;
  int32_t freshRot = 0;
  bool freshMirror = false;
  int32_t freshW = 0;
  int32_t freshH = 0;
  uint64_t freshSeq = 0;

  {
    std::lock_guard<std::mutex> lock(gFrameMutex);
    if (gLatestBuffer != nullptr && gLatestSeq != static_cast<uint64_t>(lastSeq) && gAcquireHwBuf) {
      freshBuf = gLatestBuffer;
      gAcquireHwBuf(freshBuf);
      freshRot = gLatestRotCW;
      freshMirror = gLatestMirrored;
      freshW = gLatestWidth;
      freshH = gLatestHeight;
      freshSeq = gLatestSeq;
    }
  }

  if (freshBuf != nullptr) {
    EGLDisplay dpy = eglGetCurrentDisplay();
    if (dpy != EGL_NO_DISPLAY && gEglGetNativeClientBuffer && gEglCreateImageKHR && gGlEglImageTargetTex2D) {
      EGLClientBuffer clientBuf = gEglGetNativeClientBuffer(freshBuf);
      if (clientBuf != nullptr) {
        const EGLint plainAttrs[] = { EGL_NONE };
        EGLImageKHR newImg = gEglCreateImageKHR(
          dpy,
          EGL_NO_CONTEXT,
          EGL_NATIVE_BUFFER_ANDROID,
          clientBuf,
          plainAttrs
        );
        if (newImg == EGL_NO_IMAGE_KHR) {
          const EGLint preservedAttrs[] = { EGL_IMAGE_PRESERVED_KHR, EGL_TRUE, EGL_NONE };
          newImg = gEglCreateImageKHR(
            dpy,
            EGL_NO_CONTEXT,
            EGL_NATIVE_BUFFER_ANDROID,
            clientBuf,
            preservedAttrs
          );
        }
        if (newImg != EGL_NO_IMAGE_KHR) {
          glBindTexture(GL_TEXTURE_EXTERNAL_OES, static_cast<GLuint>(oesTexId));
          gGlEglImageTargetTex2D(GL_TEXTURE_EXTERNAL_OES, static_cast<GLeglImageOES>(newImg));
          GLenum glErr = glGetError();
          if (glErr != GL_NO_ERROR && gBindErrorCount.fetch_add(1) < 5) {
            __android_log_print(ANDROID_LOG_ERROR, "NbPreview", "glEGLImageTargetTexture2DOES glErr=0x%x", glErr);
          } else if (!gLoggedFirstBindSuccess.exchange(true)) {
            __android_log_print(ANDROID_LOG_INFO, "NbPreview", "Bound first AHardwareBuffer EGLImage=%p w=%d h=%d rot=%d", newImg, freshW, freshH, freshRot);
          }

          if (gBoundEglImage != EGL_NO_IMAGE_KHR && gBoundDisplay != EGL_NO_DISPLAY && gEglDestroyImageKHR) {
            gEglDestroyImageKHR(gBoundDisplay, gBoundEglImage);
          }
          if (gBoundBuffer != nullptr && gReleaseHwBuf) {
            gReleaseHwBuf(gBoundBuffer);
          }

          gBoundEglImage = newImg;
          gBoundDisplay = dpy;
          gBoundBuffer = freshBuf;
          gBoundRotCW = freshRot;
          gBoundMirrored = freshMirror;
          gBoundWidth = freshW;
          gBoundHeight = freshH;
          gBoundSeq = freshSeq;
          freshBuf = nullptr; // Ownership transferred to gBoundBuffer
        } else if (gBindErrorCount.fetch_add(1) < 5) {
          __android_log_print(ANDROID_LOG_ERROR, "NbPreview", "eglCreateImageKHR failed eglErr=0x%x clientBuf=%p", eglGetError(), clientBuf);
        }
      } else if (gBindErrorCount.fetch_add(1) < 5) {
        __android_log_print(ANDROID_LOG_ERROR, "NbPreview", "eglGetNativeClientBufferANDROID returned null for buf=%p", freshBuf);
      }
    } else if (gBindErrorCount.fetch_add(1) < 5) {
      __android_log_print(ANDROID_LOG_ERROR, "NbPreview", "Missing EGL extensions dpy=%p getCB=%p createImg=%p targetTex=%p", dpy, gEglGetNativeClientBuffer, gEglCreateImageKHR, gGlEglImageTargetTex2D);
    }
    if (freshBuf != nullptr && gReleaseHwBuf) {
      gReleaseHwBuf(freshBuf);
    }
  }

  if (outMeta != nullptr && env->GetArrayLength(outMeta) >= 4) {
    jint meta[4] = {
      gBoundWidth,
      gBoundHeight,
      gBoundRotCW,
      gBoundMirrored ? 1 : 0
    };
    env->SetIntArrayRegion(outMeta, 0, 4, meta);
  }

  return static_cast<jlong>(gBoundSeq);
}

JNIEXPORT void JNICALL
Java_expo_modules_nbtactile_NbPreviewNative_nativeReleaseGlResources(
  JNIEnv *,
  jclass
) {
  releaseActiveGlBinding();
}

JNIEXPORT void JNICALL
Java_expo_modules_nbtactile_NbPreviewNative_nativeClearLatestFrame(
  JNIEnv *,
  jclass
) {
  ensureHwBufferFns();
  AHardwareBuffer *old = nullptr;
  {
    std::lock_guard<std::mutex> lock(gFrameMutex);
    old = gLatestBuffer;
    gLatestBuffer = nullptr;
  }
  if (old && gReleaseHwBuf) {
    gReleaseHwBuf(old);
  }
}

} // extern "C"
