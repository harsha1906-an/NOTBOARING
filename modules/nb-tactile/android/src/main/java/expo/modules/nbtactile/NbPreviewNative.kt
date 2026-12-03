package expo.modules.nbtactile

internal object NbPreviewNative {
  init {
    System.loadLibrary("nb_preview")
  }

  @JvmStatic
  external fun nativeInstallFrameSink(jsiRuntimePtr: Long)

  @JvmStatic
  external fun nativeWakeRenderThread()

  @JvmStatic
  external fun nativeWaitForNextFrame(lastSeq: Long, timeoutMs: Int): Boolean

  @JvmStatic
  external fun nativeBindLatestFrameToOes(lastSeq: Long, oesTexId: Int, outMeta: IntArray): Long

  @JvmStatic
  external fun nativeReleaseGlResources()

  @JvmStatic
  external fun nativeClearLatestFrame()
}
