#import "NbFrameBridge.h"

#include <jsi/jsi.h>
#include <os/lock.h>
#include <cstdint>
#include <memory>
#include <vector>

namespace jsi = facebook::jsi;

namespace {

os_unfair_lock gFrameLock = OS_UNFAIR_LOCK_INIT;
CVPixelBufferRef gLatestPixelBuffer = nullptr;
int32_t gLatestRotCW = 0;
BOOL gLatestMirrored = NO;
uint64_t gLatestSeq = 0;
NbFrameWakeBlock gWakeBlock = nil;
uint64_t gWakeToken = 0;
uint64_t gNextWakeToken = 1;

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
        3,
        [](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (count < 1) {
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
            return jsi::Value(false);
          }

          const int32_t rotCW = (count >= 2 && args[1].isNumber())
            ? static_cast<int32_t>(args[1].getNumber())
            : 0;
          const bool mirrored = (count >= 3 && args[2].isBool())
            ? args[2].getBool()
            : false;

          CVPixelBufferRef px = reinterpret_cast<CVPixelBufferRef>(static_cast<uintptr_t>(ptrAddr));
          if (px == nullptr) {
            return jsi::Value(false);
          }

          // Bump retain count synchronously before VisionCamera JS worklet calls nb.release() + frame.dispose().
          CVPixelBufferRetain(px);

          os_unfair_lock_lock(&gFrameLock);
          CVPixelBufferRef old = gLatestPixelBuffer;
          gLatestPixelBuffer = px;
          gLatestRotCW = rotCW;
          gLatestMirrored = mirrored ? YES : NO;
          gLatestSeq += 1;
          NbFrameWakeBlock wake = gWakeBlock;
          if (wake != nil) {
            wake();
          }
          os_unfair_lock_unlock(&gFrameLock);

          if (old != nullptr) {
            CVPixelBufferRelease(old);
          }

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

extern "C" void NbInstallFrameSink(void *jsiRuntimePtr) {
  if (jsiRuntimePtr == nullptr) {
    return;
  }
  jsi::Runtime &rt = *reinterpret_cast<jsi::Runtime *>(jsiRuntimePtr);
  auto sink = std::make_shared<NbFrameSinkHostObject>();
  rt.global().setProperty(rt, "__nbFrameSink", jsi::Object::createFromHostObject(rt, sink));
}

extern "C" uint64_t NbRegisterFrameWakeBlock(NbFrameWakeBlock _Nullable wakeBlock) {
  NbFrameWakeBlock copied = wakeBlock ? [wakeBlock copy] : nil;
  os_unfair_lock_lock(&gFrameLock);
  const uint64_t token = copied != nil ? (gNextWakeToken++) : 0;
  gWakeBlock = copied;
  gWakeToken = token;
  bool hasFrame = (gLatestPixelBuffer != nullptr);
  if (hasFrame && copied != nil) {
    copied();
  }
  os_unfair_lock_unlock(&gFrameLock);
  return token;
}

extern "C" void NbUnregisterFrameWakeBlock(uint64_t token) {
  if (token == 0) {
    return;
  }
  os_unfair_lock_lock(&gFrameLock);
  if (gWakeToken == token) {
    gWakeBlock = nil;
    gWakeToken = 0;
  }
  os_unfair_lock_unlock(&gFrameLock);
}

extern "C" CVPixelBufferRef _Nullable NbCopyLatestPixelBuffer(uint64_t *ioLastSeq, int32_t *outRotCW, BOOL *outMirrored) {
  CVPixelBufferRef result = nullptr;
  os_unfair_lock_lock(&gFrameLock);
  if (gLatestPixelBuffer != nullptr && ioLastSeq != nullptr && gLatestSeq != *ioLastSeq) {
    result = CVPixelBufferRetain(gLatestPixelBuffer);
    *ioLastSeq = gLatestSeq;
    if (outRotCW) *outRotCW = gLatestRotCW;
    if (outMirrored) *outMirrored = gLatestMirrored;
  }
  os_unfair_lock_unlock(&gFrameLock);
  return result;
}

extern "C" CVPixelBufferRef _Nullable NbCopyCurrentPixelBufferForSnapshot(int32_t *outRotCW, BOOL *outMirrored) {
  CVPixelBufferRef result = nullptr;
  os_unfair_lock_lock(&gFrameLock);
  if (gLatestPixelBuffer != nullptr) {
    result = CVPixelBufferRetain(gLatestPixelBuffer);
    if (outRotCW) *outRotCW = gLatestRotCW;
    if (outMirrored) *outMirrored = gLatestMirrored;
  }
  os_unfair_lock_unlock(&gFrameLock);
  return result;
}

extern "C" void NbClearLatestPixelBuffer(void) {
  os_unfair_lock_lock(&gFrameLock);
  CVPixelBufferRef old = gLatestPixelBuffer;
  gLatestPixelBuffer = nullptr;
  os_unfair_lock_unlock(&gFrameLock);
  if (old != nullptr) {
    CVPixelBufferRelease(old);
  }
}
