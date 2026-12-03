#import <Foundation/Foundation.h>
#import <CoreVideo/CoreVideo.h>

NS_ASSUME_NONNULL_BEGIN

#ifdef __cplusplus
extern "C" {
#endif

typedef void (^NbFrameWakeBlock)(void);

/// Installs `globalThis.__nbFrameSink` (a worklet-transferable JSI HostObject) onto the given `jsi::Runtime *`.
void NbInstallFrameSink(void *jsiRuntimePtr);

/// Registers a lightweight non-blocking wake block called inside the frame lock whenever a newer buffer arrives.
/// Returns a non-zero registration token that must be passed to NbUnregisterFrameWakeBlock.
uint64_t NbRegisterFrameWakeBlock(NbFrameWakeBlock _Nullable wakeBlock);

/// Unregisters only if the active registration token matches, preventing unmount races across views.
void NbUnregisterFrameWakeBlock(uint64_t token);

/// Atomically takes ownership (+1 retain; caller releases) of the newest pixel buffer
/// if a sequence newer than `*ioLastSeq` is available. Returns NULL if unchanged or empty.
CF_RETURNS_RETAINED CVPixelBufferRef _Nullable NbCopyLatestPixelBuffer(uint64_t *ioLastSeq, int32_t *outRotCW, BOOL *outMirrored);

/// Atomically takes ownership (+1 retain; caller releases) of the latest pixel buffer
/// regardless of sequence number (used on rare shutter fallback snapshots).
CF_RETURNS_RETAINED CVPixelBufferRef _Nullable NbCopyCurrentPixelBufferForSnapshot(int32_t *outRotCW, BOOL *outMirrored);

/// Releases any buffered latest frame held by the bridge.
void NbClearLatestPixelBuffer(void);

#ifdef __cplusplus
}
#endif

NS_ASSUME_NONNULL_END
