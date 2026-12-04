package expo.modules.nbtactile

import android.graphics.Bitmap
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.runtime.MainRuntime
import java.lang.ref.WeakReference
import java.nio.ByteBuffer
import java.nio.ByteOrder

class NbPreviewModule : Module() {
  private var latestPreviewView: WeakReference<NbLutPreviewView>? = null

  override fun definition() = ModuleDefinition {
    Name("NbPreview")

    OnCreate {
      val runtime = appContext.runtime as? MainRuntime
      val jsRuntimePointer = runtime?.reactContext?.javaScriptContextHolder?.get() ?: 0L
      Log.i("NbPreview", "NbPreviewModule OnCreate runtime=${runtime != null} ptr=$jsRuntimePointer")
      if (runtime != null && jsRuntimePointer != 0L) {
        runtime.schedule {
          NbPreviewNative.nativeInstallFrameSink(jsRuntimePointer)
        }
      }
    }

    AsyncFunction("ensureFrameBridge") { promise: Promise ->
      val runtime = appContext.runtime as? MainRuntime
      val jsRuntimePointer = runtime?.reactContext?.javaScriptContextHolder?.get() ?: 0L
      Log.i("NbPreview", "ensureFrameBridge runtime=${runtime != null} ptr=$jsRuntimePointer")
      if (runtime == null || jsRuntimePointer == 0L) {
        promise.resolve(false)
        return@AsyncFunction
      }
      runtime.schedule {
        NbPreviewNative.nativeInstallFrameSink(jsRuntimePointer)
        promise.resolve(true)
      }
    }

    Function("captureLatestFrameSnapshotSync") { ->
      val view = latestPreviewView?.get() ?: return@Function null
      val bmp: Bitmap = view.captureBitmapSync() ?: return@Function null
      val w = bmp.width
      val h = bmp.height
      if (w <= 0 || h <= 0) return@Function null

      val pixelBytes = ByteBuffer.allocateDirect(w * h * 4)
      bmp.copyPixelsToBuffer(pixelBytes)
      val out = ByteArray(16 + w * h * 4)
      ByteBuffer.wrap(out, 0, 16).order(ByteOrder.LITTLE_ENDIAN).apply {
        putInt(w)
        putInt(h)
        putInt(0)
        putInt(0)
      }
      pixelBytes.rewind()
      pixelBytes.get(out, 16, w * h * 4)
      out
    }

    View(NbLutPreviewView::class) {
      Prop("lutBase64") { view: NbLutPreviewView, value: String? ->
        latestPreviewView = WeakReference(view)
        view.propLutBase64 = value
      }

      Prop("lutSize") { view: NbLutPreviewView, value: Int ->
        view.propLutSize = value
      }

      Prop("lutIntensity") { view: NbLutPreviewView, value: Float ->
        view.propLutIntensity = value
      }

      Prop("warmth") { view: NbLutPreviewView, value: Float ->
        view.propWarmth = value
      }

      Prop("contrast") { view: NbLutPreviewView, value: Float ->
        view.propContrast = value
      }

      Prop("exposureTrim") { view: NbLutPreviewView, value: Float ->
        view.propExposureTrim = value
      }

      Prop("apertureBlur") { view: NbLutPreviewView, value: Float ->
        view.propApertureBlur = value
      }

      Prop("vignetteStrength") { view: NbLutPreviewView, value: Float ->
        view.propVignetteStrength = value
      }

      Prop("grainAmount") { view: NbLutPreviewView, value: Float ->
        view.propGrainAmount = value
      }

      Prop("bloomAmount") { view: NbLutPreviewView, value: Float ->
        view.propBloomAmount = value
      }

      Prop("showPeaking") { view: NbLutPreviewView, value: Boolean ->
        view.propShowPeaking = value
      }

      Prop("showZebras") { view: NbLutPreviewView, value: Boolean ->
        view.propShowZebras = value
      }

      Prop("mirror") { view: NbLutPreviewView, value: Boolean ->
        view.propMirror = value
      }

      OnViewDidUpdateProps { view: NbLutPreviewView ->
        latestPreviewView = WeakReference(view)
        view.commitUpdatedProps()
      }
    }
  }
}
