package expo.modules.nbtactile

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLSurface
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLES30
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Base64
import android.util.Log
import android.view.TextureView
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.max

@SuppressLint("ViewConstructor")
class NbLutPreviewView(context: Context, appContext: AppContext) :
  ExpoView(context, appContext),
  TextureView.SurfaceTextureListener {

  private val textureView = TextureView(context).apply {
    isOpaque = true
    layoutParams = ViewGroup.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    )
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private val stateLock = Any()

  @Volatile
  private var viewWidthPx: Int = 1

  @Volatile
  private var viewHeightPx: Int = 1

  private var renderThread: GLRenderThread? = null

  // Staged view props updated on main thread via OnViewDidUpdateProps
  var propLutBase64: String? = null
  var propLutSize: Int = 17
  var propLutIntensity: Float = 0.0f
  var propWarmth: Float = 0.0f
  var propContrast: Float = 0.0f
  var propExposureTrim: Float = 0.0f
  var propApertureBlur: Float = 0.0f
  var propVignetteStrength: Float = 0.0f
  var propGrainAmount: Float = 0.0f
  var propBloomAmount: Float = 0.0f
  var propShowPeaking: Boolean = false
  var propShowZebras: Boolean = false
  var propMirror: Boolean = false

  private var appliedLutBase64: String? = null
  private var appliedLutSize: Int = 0
  private var pendingLutBytes: ByteArray? = null
  private var pendingLutN: Int = 17
  private var lutUploadVersion: Long = 0

  init {
    textureView.surfaceTextureListener = this
    addView(textureView)
  }

  override val shouldUseAndroidLayout: Boolean = true

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    val w = max(0, MeasureSpec.getSize(widthMeasureSpec))
    val h = max(0, MeasureSpec.getSize(heightMeasureSpec))
    textureView.measure(
      MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY)
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val w = max(0, right - left)
    val h = max(0, bottom - top)
    textureView.measure(
      MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY)
    )
    textureView.layout(0, 0, w, h)
  }

  fun commitUpdatedProps() {
    val lutChanged = (propLutBase64 != appliedLutBase64) || (propLutSize != appliedLutSize)
    var decodedBytes: ByteArray? = null
    val lutN = propLutSize.coerceIn(2, 65)

    if (lutChanged) {
      appliedLutBase64 = propLutBase64
      appliedLutSize = propLutSize
      val b64 = propLutBase64
      if (!b64.isNullOrEmpty()) {
        val raw = Base64.decode(b64, Base64.DEFAULT)
        val expected = lutN * lutN * lutN * 4
        if (raw.size >= expected) {
          decodedBytes = raw
        }
      }
    }

    synchronized(stateLock) {
      if (decodedBytes != null) {
        pendingLutBytes = decodedBytes
        pendingLutN = lutN
        lutUploadVersion += 1L
      }
    }
    NbPreviewNative.nativeWakeRenderThread()
  }

  fun captureBitmapSync(): Bitmap? {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return try {
        if (textureView.isAvailable && textureView.width > 0 && textureView.height > 0) {
          textureView.bitmap
        } else {
          null
        }
      } catch (_: Throwable) {
        null
      }
    }
    var result: Bitmap? = null
    val latch = CountDownLatch(1)
    mainHandler.post {
      try {
        if (textureView.isAvailable && textureView.width > 0 && textureView.height > 0) {
          result = textureView.bitmap
        }
      } catch (_: Throwable) {
        result = null
      } finally {
        latch.countDown()
      }
    }
    latch.await(250, TimeUnit.MILLISECONDS)
    return result
  }

  override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
    Log.i("NbPreview", "onSurfaceTextureAvailable w=$width h=$height")
    viewWidthPx = max(1, width)
    viewHeightPx = max(1, height)
    stopRenderThread()
    val thread = GLRenderThread(surface)
    renderThread = thread
    thread.start()
  }

  override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {
    viewWidthPx = max(1, width)
    viewHeightPx = max(1, height)
    NbPreviewNative.nativeWakeRenderThread()
  }

  override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
    stopRenderThread()
    return true
  }

  override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit

  override fun onDetachedFromWindow() {
    stopRenderThread()
    super.onDetachedFromWindow()
  }

  private fun stopRenderThread() {
    val thread = renderThread ?: return
    renderThread = null
    thread.requestStop()
    NbPreviewNative.nativeWakeRenderThread()
    try {
      thread.join(700)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    }
  }

  private inner class GLRenderThread(
    private val surfaceTexture: SurfaceTexture
  ) : Thread("NbLutGLThread") {
    @Volatile
    private var running = true

    private var eglDisplay: EGLDisplay = EGL14.EGL_NO_DISPLAY
    private var eglContext: EGLContext = EGL14.EGL_NO_CONTEXT
    private var eglSurface: EGLSurface = EGL14.EGL_NO_SURFACE
    private var eglConfig: EGLConfig? = null

    private var program: Int = 0
    private var use3dLut: Boolean = true
    private var oesTexId: Int = 0
    private var lutTexId: Int = 0
    private var locPos = -1
    private var locUv = -1
    private val quadBuffer: FloatBuffer = ByteBuffer.allocateDirect(16 * 4)
      .order(ByteOrder.nativeOrder())
      .asFloatBuffer()
      .apply {
        put(
          floatArrayOf(
            // x,    y,   u,   v
            -1.0f,  1.0f, 0.0f, 0.0f,
             1.0f,  1.0f, 1.0f, 0.0f,
            -1.0f, -1.0f, 0.0f, 1.0f,
             1.0f, -1.0f, 1.0f, 1.0f
          )
        )
        position(0)
      }

    // Cached uniform locations
    private var locCameraTex = -1
    private var locLutTex = -1
    private var locLutSize = -1
    private var locLutIntensity = -1
    private var locWarmth = -1
    private var locContrast = -1
    private var locExposureTrim = -1
    private var locApertureBlur = -1
    private var locVignetteStrength = -1
    private var locGrainAmount = -1
    private var locBloomAmount = -1
    private var locGrainSeed = -1
    private var locShowPeaking = -1
    private var locShowZebras = -1
    private var locZebraPhase = -1
    private var locViewSize = -1
    private var locScale = -1
    private var locRotCW = -1
    private var locFlipX = -1

    private var lastUploadedLutVersion: Long = -1L
    private var uploadedLutN: Int = 2

    fun requestStop() {
      running = false
    }

    override fun run() {
      Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY)
      if (!initEgl()) {
        return
      }
      try {
        if (!initGl()) {
          return
        }
        uploadFallbackIdentityLut()

        var lastSeq = 0L
        var lastDrawnSeq = -1L
        var lastDrawSig = 0
        var grainSeed = 0.0f
        var zebraPhase = 0.0f
        val meta = IntArray(4)

        while (running) {
          val waitMs = if (propGrainAmount > 0.001f || propShowZebras) 33 else 120
          NbPreviewNative.nativeWaitForNextFrame(lastSeq, waitMs)
          if (!running) break

          maybeUploadPendingLut()

          val currentSeq = NbPreviewNative.nativeBindLatestFrameToOes(lastSeq, oesTexId, meta)
          lastSeq = currentSeq
          if (currentSeq == 0L || meta[0] <= 0 || meta[1] <= 0) {
            continue
          }

          val vw = max(1, viewWidthPx)
          val vh = max(1, viewHeightPx)

          // Snapshot scalar visual props once cleanly
          val lutN = uploadedLutN.coerceIn(2, 65).toFloat()
          val lInt = propLutIntensity
          val wrm = propWarmth
          val cnt = propContrast
          val exp = propExposureTrim
          val blur = propApertureBlur
          val vig = propVignetteStrength
          val grn = propGrainAmount
          val blm = propBloomAmount
          val peak = if (propShowPeaking) 1.0f else 0.0f
          val zeb = if (propShowZebras) 1.0f else 0.0f
          val mirProp = propMirror

          val sig = (
            vw * 31 + vh +
            (lInt * 1000).toInt() +
            (wrm * 1000).toInt() +
            (cnt * 1000).toInt() +
            (exp * 1000).toInt() +
            (blur * 1000).toInt() +
            (vig * 1000).toInt() +
            (grn * 1000).toInt() +
            (blm * 1000).toInt() * 3 +
            peak.toInt() * 7 + zeb.toInt() * 13 +
            (if (mirProp) 17 else 0) +
            lastUploadedLutVersion.toInt()
          )

          if (currentSeq == lastDrawnSeq && sig == lastDrawSig && grn <= 0.001f && zeb <= 0.5f) {
            continue
          }
          lastDrawnSeq = currentSeq
          lastDrawSig = sig

          val srcW = meta[0].toFloat()
          val srcH = meta[1].toFloat()
          val rot = ((meta[2] % 360) + 360) % 360
          val frameMirrored = meta[3] != 0
          val flipX = if (mirProp != frameMirrored) 1.0f else 0.0f

          val orientedW = if (rot == 90 || rot == 270) srcH else srcW
          val orientedH = if (rot == 90 || rot == 270) srcW else srcH
          val viewAspect = vw.toFloat() / vh.toFloat()
          val srcAspect = orientedW / orientedH

          val scaleX: Float
          val scaleY: Float
          if (viewAspect > srcAspect) {
            scaleX = 1.0f
            scaleY = srcAspect / viewAspect
          } else {
            scaleX = viewAspect / srcAspect
            scaleY = 1.0f
          }

          grainSeed = (grainSeed + 1.0f) % 997.0f
          zebraPhase = (zebraPhase + 1.25f) % 14.0f

          GLES30.glViewport(0, 0, vw, vh)
          GLES30.glUseProgram(program)

          GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
          GLES30.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTexId)
          GLES30.glUniform1i(locCameraTex, 0)

          GLES30.glActiveTexture(GLES30.GL_TEXTURE1)
          GLES30.glBindTexture(if (use3dLut) GLES30.GL_TEXTURE_3D else GLES20.GL_TEXTURE_2D, lutTexId)
          GLES30.glUniform1i(locLutTex, 1)

          GLES30.glUniform1f(locLutSize, lutN)
          GLES30.glUniform1f(locLutIntensity, lInt)
          GLES30.glUniform1f(locWarmth, wrm)
          GLES30.glUniform1f(locContrast, cnt)
          GLES30.glUniform1f(locExposureTrim, exp)
          GLES30.glUniform1f(locApertureBlur, blur)
          GLES30.glUniform1f(locVignetteStrength, vig)
          GLES30.glUniform1f(locGrainAmount, grn)
          GLES30.glUniform1f(locBloomAmount, blm)
          GLES30.glUniform1f(locGrainSeed, grainSeed)
          GLES30.glUniform1f(locShowPeaking, peak)
          GLES30.glUniform1f(locShowZebras, zeb)
          GLES30.glUniform1f(locZebraPhase, zebraPhase)
          GLES30.glUniform2f(locViewSize, vw.toFloat(), vh.toFloat())
          GLES30.glUniform2f(locScale, scaleX, scaleY)
          GLES30.glUniform1i(locRotCW, rot)
          GLES30.glUniform1f(locFlipX, flipX)

          if (locPos >= 0) {
            quadBuffer.position(0)
            GLES20.glEnableVertexAttribArray(locPos)
            GLES20.glVertexAttribPointer(locPos, 2, GLES20.GL_FLOAT, false, 16, quadBuffer)
          }
          if (locUv >= 0) {
            quadBuffer.position(2)
            GLES20.glEnableVertexAttribArray(locUv)
            GLES20.glVertexAttribPointer(locUv, 2, GLES20.GL_FLOAT, false, 16, quadBuffer)
          }
          GLES30.glDrawArrays(GLES30.GL_TRIANGLE_STRIP, 0, 4)
          val swapOk = EGL14.eglSwapBuffers(eglDisplay, eglSurface)
          if (!loggedFirstDraw) {
            loggedFirstDraw = true
            Log.i("NbPreview", "First GL draw completed use3d=$use3dLut vw=$vw vh=$vh src=${meta[0]}x${meta[1]} rot=$rot swap=$swapOk glErr=0x${Integer.toHexString(GLES20.glGetError())}")
          }
        }
      } finally {
        NbPreviewNative.nativeReleaseGlResources()
        releaseGlAndEgl()
      }
    }

    private var loggedFirstDraw = false

    private fun initEgl(): Boolean {
      eglDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
      if (eglDisplay == EGL14.EGL_NO_DISPLAY) return false
      val version = IntArray(2)
      if (!EGL14.eglInitialize(eglDisplay, version, 0, version, 1)) return false

      val attribList = intArrayOf(
        EGL14.EGL_RED_SIZE, 8,
        EGL14.EGL_GREEN_SIZE, 8,
        EGL14.EGL_BLUE_SIZE, 8,
        EGL14.EGL_ALPHA_SIZE, 8,
        EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
        EGL14.EGL_NONE
      )
      val configs = arrayOfNulls<EGLConfig>(1)
      val numConfigs = IntArray(1)
      if (!EGL14.eglChooseConfig(eglDisplay, attribList, 0, configs, 0, 1, numConfigs, 0) || numConfigs[0] <= 0) {
        return false
      }
      eglConfig = configs[0]

      val ctxAttribs3 = intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE)
      eglContext = EGL14.eglCreateContext(eglDisplay, eglConfig, EGL14.EGL_NO_CONTEXT, ctxAttribs3, 0)
      if (eglContext == EGL14.EGL_NO_CONTEXT) {
        val ctxAttribs2 = intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE)
        eglContext = EGL14.eglCreateContext(eglDisplay, eglConfig, EGL14.EGL_NO_CONTEXT, ctxAttribs2, 0)
        use3dLut = false
      }
      if (eglContext == EGL14.EGL_NO_CONTEXT) return false

      val surfAttribs = intArrayOf(EGL14.EGL_NONE)
      eglSurface = EGL14.eglCreateWindowSurface(eglDisplay, eglConfig, surfaceTexture, surfAttribs, 0)
      if (eglSurface == EGL14.EGL_NO_SURFACE) return false

      if (!EGL14.eglMakeCurrent(eglDisplay, eglSurface, eglSurface, eglContext)) return false
      EGL14.eglSwapInterval(eglDisplay, 1)
      return true
    }

    private fun initGl(): Boolean {
      var prog = if (use3dLut) buildProgram(VS_300, FS_300_3D) else 0
      if (prog == 0) {
        Log.w("NbPreview", "FS_300_3D unavailable, falling back to GLSL 100 2D LUT")
        use3dLut = false
        prog = buildProgram(VS_100, FS_100_2D)
      }
      if (prog == 0) {
        Log.e("NbPreview", "Both GLSL 300 and 100 shader programs failed")
        return false
      }
      Log.i("NbPreview", "GL shader ready use3dLut=$use3dLut")
      program = prog

      val textures = IntArray(2)
      GLES20.glGenTextures(2, textures, 0)
      oesTexId = textures[0]
      lutTexId = textures[1]

      GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTexId)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

      val lutTarget = if (use3dLut) GLES30.GL_TEXTURE_3D else GLES20.GL_TEXTURE_2D
      GLES20.glBindTexture(lutTarget, lutTexId)
      GLES20.glTexParameteri(lutTarget, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(lutTarget, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
      GLES20.glTexParameteri(lutTarget, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
      GLES20.glTexParameteri(lutTarget, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
      if (use3dLut) {
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_3D, GLES30.GL_TEXTURE_WRAP_R, GLES30.GL_CLAMP_TO_EDGE)
      }

      locCameraTex = GLES20.glGetUniformLocation(program, "uCameraTex")
      locLutTex = GLES20.glGetUniformLocation(program, "uLutTex")
      locLutSize = GLES20.glGetUniformLocation(program, "uLutSize")
      locLutIntensity = GLES20.glGetUniformLocation(program, "uLutIntensity")
      locWarmth = GLES20.glGetUniformLocation(program, "uWarmth")
      locContrast = GLES20.glGetUniformLocation(program, "uContrast")
      locExposureTrim = GLES20.glGetUniformLocation(program, "uExposureTrim")
      locApertureBlur = GLES20.glGetUniformLocation(program, "uApertureBlur")
      locVignetteStrength = GLES20.glGetUniformLocation(program, "uVignetteStrength")
      locGrainAmount = GLES20.glGetUniformLocation(program, "uGrainAmount")
      locBloomAmount = GLES20.glGetUniformLocation(program, "uBloomAmount")
      locGrainSeed = GLES20.glGetUniformLocation(program, "uGrainSeed")
      locShowPeaking = GLES20.glGetUniformLocation(program, "uShowPeaking")
      locShowZebras = GLES20.glGetUniformLocation(program, "uShowZebras")
      locZebraPhase = GLES20.glGetUniformLocation(program, "uZebraPhase")
      locViewSize = GLES20.glGetUniformLocation(program, "uViewSize")
      locScale = GLES20.glGetUniformLocation(program, "uScale")
      locRotCW = GLES20.glGetUniformLocation(program, "uRotCW")
      locFlipX = GLES20.glGetUniformLocation(program, "uFlipX")
      locPos = GLES20.glGetAttribLocation(program, "aPosition")
      locUv = GLES20.glGetAttribLocation(program, "aTexCoord")
      return true
    }

    private fun uploadFallbackIdentityLut() {
      val n = 2
      val strip = ByteArray(n * n * n * 4)
      for (g in 0 until n) {
        for (b in 0 until n) {
          for (r in 0 until n) {
            val idx = (g * (n * n) + b * n + r) * 4
            strip[idx] = (r * 255).toByte()
            strip[idx + 1] = (g * 255).toByte()
            strip[idx + 2] = (b * 255).toByte()
            strip[idx + 3] = 255.toByte()
          }
        }
      }
      uploadLutData(strip, n)
      uploadedLutN = n
    }

    private fun maybeUploadPendingLut() {
      var bytes: ByteArray? = null
      var lutN = 17
      var ver = 0L
      synchronized(stateLock) {
        if (pendingLutBytes != null && lutUploadVersion != lastUploadedLutVersion) {
          bytes = pendingLutBytes
          lutN = pendingLutN
          ver = lutUploadVersion
        }
      }
      val data = bytes ?: return
      uploadLutData(data, lutN)
      uploadedLutN = lutN
      lastUploadedLutVersion = ver
    }

    private fun uploadLutData(stripBytes: ByteArray, lutN: Int) {
      if (use3dLut) {
        val total = lutN * lutN * lutN * 4
        val rowBytes = lutN * 4
        val stripStride = lutN * rowBytes
        val sliceStride = lutN * rowBytes
        val volume = ByteBuffer.allocateDirect(total).order(ByteOrder.nativeOrder())
        val scratch = ByteArray(total)
        for (b in 0 until lutN) {
          for (g in 0 until lutN) {
            val srcOffset = g * stripStride + b * rowBytes
            val dstOffset = b * sliceStride + g * rowBytes
            System.arraycopy(stripBytes, srcOffset, scratch, dstOffset, rowBytes)
          }
        }
        volume.put(scratch).position(0)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_3D, lutTexId)
        GLES30.glTexImage3D(
          GLES30.GL_TEXTURE_3D,
          0,
          GLES30.GL_RGBA8,
          lutN,
          lutN,
          lutN,
          0,
          GLES30.GL_RGBA,
          GLES30.GL_UNSIGNED_BYTE,
          volume
        )
      } else {
        val buf = ByteBuffer.allocateDirect(stripBytes.size).order(ByteOrder.nativeOrder())
        buf.put(stripBytes).position(0)
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, lutTexId)
        GLES20.glTexImage2D(
          GLES20.GL_TEXTURE_2D,
          0,
          GLES20.GL_RGBA,
          lutN * lutN,
          lutN,
          0,
          GLES20.GL_RGBA,
          GLES20.GL_UNSIGNED_BYTE,
          buf
        )
      }
    }

    private fun buildProgram(vsSource: String, fsSource: String): Int {
      val vs = compileShader(GLES20.GL_VERTEX_SHADER, vsSource)
      if (vs == 0) return 0
      val fs = compileShader(GLES20.GL_FRAGMENT_SHADER, fsSource)
      if (fs == 0) {
        GLES20.glDeleteShader(vs)
        return 0
      }
      val prog = GLES20.glCreateProgram()
      GLES20.glAttachShader(prog, vs)
      GLES20.glAttachShader(prog, fs)
      GLES20.glLinkProgram(prog)
      val linked = IntArray(1)
      GLES20.glGetProgramiv(prog, GLES20.GL_LINK_STATUS, linked, 0)
      GLES20.glDeleteShader(vs)
      GLES20.glDeleteShader(fs)
      if (linked[0] == 0) {
        val log = GLES20.glGetProgramInfoLog(prog)
        Log.e("NbPreview", "Program link failed: $log")
        GLES20.glDeleteProgram(prog)
        return 0
      }
      return prog
    }

    private fun compileShader(type: Int, src: String): Int {
      val shader = GLES20.glCreateShader(type)
      GLES20.glShaderSource(shader, src)
      GLES20.glCompileShader(shader)
      val compiled = IntArray(1)
      GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, compiled, 0)
      if (compiled[0] == 0) {
        val log = GLES20.glGetShaderInfoLog(shader)
        Log.e("NbPreview", "Shader compile failed type=$type: $log")
        GLES20.glDeleteShader(shader)
        return 0
      }
      return shader
    }

    private fun releaseGlAndEgl() {
      if (oesTexId != 0 || lutTexId != 0) {
        GLES20.glDeleteTextures(2, intArrayOf(oesTexId, lutTexId), 0)
        oesTexId = 0
        lutTexId = 0
      }
      if (program != 0) {
        GLES20.glDeleteProgram(program)
        program = 0
      }
      if (eglDisplay != EGL14.EGL_NO_DISPLAY) {
        EGL14.eglMakeCurrent(eglDisplay, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
        if (eglSurface != EGL14.EGL_NO_SURFACE) {
          EGL14.eglDestroySurface(eglDisplay, eglSurface)
          eglSurface = EGL14.EGL_NO_SURFACE
        }
        if (eglContext != EGL14.EGL_NO_CONTEXT) {
          EGL14.eglDestroyContext(eglDisplay, eglContext)
          eglContext = EGL14.EGL_NO_CONTEXT
        }
        EGL14.eglTerminate(eglDisplay)
        eglDisplay = EGL14.EGL_NO_DISPLAY
      }
    }
  }

  companion object {
    private const val VS_300 = """#version 300 es
in vec2 aPosition;
in vec2 aTexCoord;
out vec2 vScreenUV;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
  vScreenUV = aTexCoord;
}
"""

    private const val FS_300_3D = """#version 300 es
#extension GL_OES_EGL_image_external_essl3 : require
precision highp float;
precision highp sampler3D;

in vec2 vScreenUV;
out vec4 fragColor;

uniform samplerExternalOES uCameraTex;
uniform sampler3D uLutTex;
uniform float uLutSize;
uniform float uLutIntensity;
uniform float uWarmth;
uniform float uContrast;
uniform float uExposureTrim;
uniform float uApertureBlur;
uniform float uVignetteStrength;
uniform float uGrainAmount;
uniform float uBloomAmount;
uniform float uGrainSeed;
uniform float uShowPeaking;
uniform float uShowZebras;
uniform float uZebraPhase;
uniform vec2 uViewSize;
uniform vec2 uScale;
uniform int uRotCW;
uniform float uFlipX;

vec2 screenToSourceUV(vec2 sUV) {
  float vx = uFlipX > 0.5 ? (1.0 - sUV.x) : sUV.x;
  float vy = sUV.y;
  float ux = (vx - 0.5) * uScale.x + 0.5;
  float uy = (vy - 0.5) * uScale.y + 0.5;
  vec2 uv;
  if (uRotCW == 90) {
    uv = vec2(uy, 1.0 - ux);
  } else if (uRotCW == 180) {
    uv = vec2(1.0 - ux, 1.0 - uy);
  } else if (uRotCW == 270) {
    uv = vec2(1.0 - uy, ux);
  } else {
    uv = vec2(ux, uy);
  }
  return clamp(uv, vec2(0.0005), vec2(0.9995));
}

float lumaOf(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 pxStep = vec2(1.0) / max(uViewSize, vec2(1.0));
  vec3 rgb = clamp(texture(uCameraTex, screenToSourceUV(vScreenUV)).rgb, 0.0, 1.0);

  if (uApertureBlur > 0.01) {
    float rDist = length(vScreenUV - 0.5);
    float edgeMask = smoothstep(0.18, 0.56, rDist) * uApertureBlur;
    if (edgeMask > 0.01) {
      float rad = 2.5 + edgeMask * 4.5;
      vec2 dx = vec2(rad * pxStep.x, 0.0);
      vec2 dy = vec2(0.0, rad * pxStep.y);
      vec3 bSum = rgb;
      bSum += clamp(texture(uCameraTex, screenToSourceUV(vScreenUV + dx)).rgb, 0.0, 1.0);
      bSum += clamp(texture(uCameraTex, screenToSourceUV(vScreenUV - dx)).rgb, 0.0, 1.0);
      bSum += clamp(texture(uCameraTex, screenToSourceUV(vScreenUV + dy)).rgb, 0.0, 1.0);
      bSum += clamp(texture(uCameraTex, screenToSourceUV(vScreenUV - dy)).rgb, 0.0, 1.0);
      rgb = mix(rgb, bSum * 0.2, edgeMask * 0.72);
    }
  }

  if (abs(uExposureTrim) > 0.005) {
    float gain = exp2(clamp(uExposureTrim, -2.5, 2.0));
    vec3 gained = rgb * gain;
    vec3 softKnee = gained / (1.0 + max(vec3(0.0), gained - 0.72) * 0.48);
    rgb = clamp(softKnee, 0.0, 1.0);
  }

  if (abs(uWarmth) > 0.001) {
    rgb.r = clamp(rgb.r + uWarmth * 0.14, 0.0, 1.0);
    rgb.b = clamp(rgb.b - uWarmth * 0.14, 0.0, 1.0);
  }

  if (abs(uContrast) > 0.001) {
    float cFactor = 1.0 + uContrast * 0.45;
    rgb = clamp((rgb - 0.5) * cFactor + 0.5, 0.0, 1.0);
  }

  if (uLutIntensity > 0.001) {
    float n = max(uLutSize, 2.0);
    vec3 lutCoord = (clamp(rgb, 0.0, 1.0) * (n - 1.0) + 0.5) / n;
    vec3 graded = texture(uLutTex, lutCoord).rgb;
    rgb = mix(rgb, graded, clamp(uLutIntensity, 0.0, 1.0));
  }

  if (uBloomAmount > 0.005) {
    float bAmt = clamp(uBloomAmount, 0.0, 1.0);
    float minDim = max(1.0, min(uViewSize.x, uViewSize.y));
    float r1 = max(2.0, minDim * 0.011);
    float r2 = max(4.5, minDim * 0.026);
    vec3 glowSum = vec3(0.0);
    float totalW = 0.0;

    for (int k = 0; k < 8; k++) {
      vec2 off;
      float w;
      if (k == 0) { off = vec2(r1, r1) * pxStep; w = 1.0; }
      else if (k == 1) { off = vec2(-r1, r1) * pxStep; w = 1.0; }
      else if (k == 2) { off = vec2(r1, -r1) * pxStep; w = 1.0; }
      else if (k == 3) { off = vec2(-r1, -r1) * pxStep; w = 1.0; }
      else if (k == 4) { off = vec2(r2, 0.0) * pxStep; w = 0.72; }
      else if (k == 5) { off = vec2(-r2, 0.0) * pxStep; w = 0.72; }
      else if (k == 6) { off = vec2(0.0, r2) * pxStep; w = 0.72; }
      else { off = vec2(0.0, -r2) * pxStep; w = 0.72; }

      vec2 sUV = clamp(vScreenUV + off, vec2(0.001), vec2(0.999));
      vec3 s = clamp(texture(uCameraTex, screenToSourceUV(sUV)).rgb, 0.0, 1.0);
      float sl = lumaOf(s);
      float hi = smoothstep(0.28, 0.96, sl);
      float hiPow = hi * sqrt(hi);
      glowSum += s * (hiPow * w);
      totalW += w;
    }

    vec3 bloomGlow = (glowSum / max(totalW, 0.001)) * (bAmt * 1.18);
    bloomGlow *= vec3(1.04, 1.0, 0.94);
    rgb = clamp(1.0 - (1.0 - rgb) * (1.0 - clamp(bloomGlow, 0.0, 0.92)), 0.0, 1.0);

    float lumAfter = lumaOf(rgb);
    float veil = bAmt * 0.11 * (1.0 - lumAfter * 0.45);
    rgb = clamp(mix(rgb, vec3(0.95, 0.93, 0.91), veil), 0.0, 1.0);
  }

  if (uVignetteStrength > 0.005) {
    float vDist = length(vScreenUV - 0.5);
    float vig = 1.0 - smoothstep(0.32, 0.78, vDist) * uVignetteStrength;
    rgb *= vig;
  }

  if (uGrainAmount > 0.001) {
    float lum = lumaOf(rgb);
    float midWeight = 0.35 + 2.6 * lum * (1.0 - lum);
    vec2 xy = vScreenUV * uViewSize;
    float noise = hash12(xy + vec2(uGrainSeed * 17.3, uGrainSeed * 43.7)) - 0.5;
    rgb = clamp(rgb + noise * uGrainAmount * 0.16 * midWeight, 0.0, 1.0);
  }

  if (uShowPeaking > 0.5) {
    vec2 stepX = vec2(2.0 * pxStep.x, 0.0);
    vec2 stepY = vec2(0.0, 2.0 * pxStep.y);
    float lL = lumaOf(texture(uCameraTex, screenToSourceUV(vScreenUV - stepX)).rgb);
    float lR = lumaOf(texture(uCameraTex, screenToSourceUV(vScreenUV + stepX)).rgb);
    float lU = lumaOf(texture(uCameraTex, screenToSourceUV(vScreenUV - stepY)).rgb);
    float lD = lumaOf(texture(uCameraTex, screenToSourceUV(vScreenUV + stepY)).rgb);
    float edge = abs(lR - lL) + abs(lD - lU);
    if (edge > 0.20) {
      float peakMix = clamp((edge - 0.20) * 3.2, 0.0, 0.92);
      rgb = mix(rgb, vec3(0.15, 0.98, 0.68), peakMix);
    }
  }

  if (uShowZebras > 0.5) {
    float lumOut = lumaOf(rgb);
    if (lumOut > 0.94) {
      vec2 xy = vScreenUV * uViewSize;
      float sum = xy.x + xy.y + uZebraPhase;
      float stripe = sum - 14.0 * floor(sum / 14.0);
      if (stripe < 5.0) {
        rgb = mix(rgb, vec3(1.0, 0.28, 0.15), 0.80);
      }
    }
  }

  fragColor = vec4(rgb, 1.0);
}
"""

    // Fallback GLSL ES 1.00 shader for older GPUs without OES_EGL_image_external_essl3
    private const val VS_100 = """#version 100
attribute vec2 aPosition;
attribute vec2 aTexCoord;
varying vec2 vScreenUV;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
  vScreenUV = aTexCoord;
}
"""
    private const val FS_100_2D = """#version 100
#extension GL_OES_EGL_image_external : require
precision highp float;

varying vec2 vScreenUV;

uniform samplerExternalOES uCameraTex;
uniform sampler2D uLutTex;
uniform float uLutSize;
uniform float uLutIntensity;
uniform float uWarmth;
uniform float uContrast;
uniform float uExposureTrim;
uniform float uApertureBlur;
uniform float uVignetteStrength;
uniform float uGrainAmount;
uniform float uBloomAmount;
uniform float uGrainSeed;
uniform float uShowPeaking;
uniform float uShowZebras;
uniform float uZebraPhase;
uniform vec2 uViewSize;
uniform vec2 uScale;
uniform int uRotCW;
uniform float uFlipX;

vec2 screenToSourceUV(vec2 sUV) {
  float vx = uFlipX > 0.5 ? (1.0 - sUV.x) : sUV.x;
  float vy = sUV.y;
  float ux = (vx - 0.5) * uScale.x + 0.5;
  float uy = (vy - 0.5) * uScale.y + 0.5;
  vec2 uv;
  if (uRotCW == 90) {
    uv = vec2(uy, 1.0 - ux);
  } else if (uRotCW == 180) {
    uv = vec2(1.0 - ux, 1.0 - uy);
  } else if (uRotCW == 270) {
    uv = vec2(1.0 - uy, ux);
  } else {
    uv = vec2(ux, uy);
  }
  return clamp(uv, vec2(0.0005), vec2(0.9995));
}

float lumaOf(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 sampleLut2D(vec3 color) {
  float n = max(uLutSize, 2.0);
  float maxIdx = n - 1.0;
  vec3 c = clamp(color, 0.0, 1.0) * maxIdx;
  float b0 = floor(c.b);
  float b1 = min(b0 + 1.0, maxIdx);
  float bFrac = c.b - b0;
  float wStrip = n * n;
  vec2 uv0 = vec2((b0 * n + c.r + 0.5) / wStrip, (c.g + 0.5) / n);
  vec2 uv1 = vec2((b1 * n + c.r + 0.5) / wStrip, (c.g + 0.5) / n);
  return mix(texture2D(uLutTex, uv0).rgb, texture2D(uLutTex, uv1).rgb, bFrac);
}

void main() {
  vec2 pxStep = vec2(1.0) / max(uViewSize, vec2(1.0));
  vec3 rgb = clamp(texture2D(uCameraTex, screenToSourceUV(vScreenUV)).rgb, 0.0, 1.0);

  if (abs(uExposureTrim) > 0.005) {
    float gain = exp2(clamp(uExposureTrim, -2.5, 2.0));
    vec3 gained = rgb * gain;
    vec3 softKnee = gained / (1.0 + max(vec3(0.0), gained - 0.72) * 0.48);
    rgb = clamp(softKnee, 0.0, 1.0);
  }

  if (abs(uWarmth) > 0.001) {
    rgb.r = clamp(rgb.r + uWarmth * 0.14, 0.0, 1.0);
    rgb.b = clamp(rgb.b - uWarmth * 0.14, 0.0, 1.0);
  }

  if (abs(uContrast) > 0.001) {
    float cFactor = 1.0 + uContrast * 0.45;
    rgb = clamp((rgb - 0.5) * cFactor + 0.5, 0.0, 1.0);
  }

  if (uLutIntensity > 0.001) {
    rgb = mix(rgb, sampleLut2D(rgb), clamp(uLutIntensity, 0.0, 1.0));
  }

  if (uBloomAmount > 0.005) {
    float bAmt = clamp(uBloomAmount, 0.0, 1.0);
    float minDim = max(1.0, min(uViewSize.x, uViewSize.y));
    float r1 = max(2.0, minDim * 0.011);
    float r2 = max(4.5, minDim * 0.026);
    vec3 glowSum = vec3(0.0);
    float totalW = 0.0;

    for (int k = 0; k < 8; k++) {
      vec2 off;
      float w;
      if (k == 0) { off = vec2(r1, r1) * pxStep; w = 1.0; }
      else if (k == 1) { off = vec2(-r1, r1) * pxStep; w = 1.0; }
      else if (k == 2) { off = vec2(r1, -r1) * pxStep; w = 1.0; }
      else if (k == 3) { off = vec2(-r1, -r1) * pxStep; w = 1.0; }
      else if (k == 4) { off = vec2(r2, 0.0) * pxStep; w = 0.72; }
      else if (k == 5) { off = vec2(-r2, 0.0) * pxStep; w = 0.72; }
      else if (k == 6) { off = vec2(0.0, r2) * pxStep; w = 0.72; }
      else { off = vec2(0.0, -r2) * pxStep; w = 0.72; }

      vec2 sUV = clamp(vScreenUV + off, vec2(0.001), vec2(0.999));
      vec3 s = clamp(texture2D(uCameraTex, screenToSourceUV(sUV)).rgb, 0.0, 1.0);
      float sl = lumaOf(s);
      float hi = smoothstep(0.28, 0.96, sl);
      float hiPow = hi * sqrt(hi);
      glowSum += s * (hiPow * w);
      totalW += w;
    }

    vec3 bloomGlow = (glowSum / max(totalW, 0.001)) * (bAmt * 1.18);
    bloomGlow *= vec3(1.04, 1.0, 0.94);
    rgb = clamp(1.0 - (1.0 - rgb) * (1.0 - clamp(bloomGlow, 0.0, 0.92)), 0.0, 1.0);

    float lumAfter = lumaOf(rgb);
    float veil = bAmt * 0.11 * (1.0 - lumAfter * 0.45);
    rgb = clamp(mix(rgb, vec3(0.95, 0.93, 0.91), veil), 0.0, 1.0);
  }

  if (uVignetteStrength > 0.005) {
    float vDist = length(vScreenUV - 0.5);
    float vig = 1.0 - smoothstep(0.32, 0.78, vDist) * uVignetteStrength;
    rgb *= vig;
  }

  gl_FragColor = vec4(rgb, 1.0);
}
"""
  }
}
