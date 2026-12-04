package expo.modules.nbtactile

import android.content.Context
import android.media.AudioAttributes
import android.media.SoundPool
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

class NbTactileModule : Module() {
  companion object {
    private const val SAMPLE_RATE = 44100
    private const val MAX_STREAMS = 16
    private const val WAV_VERSION = "v7"
    private const val TAG = "NbTactile"
  }

  private val audioExecutor = Executors.newSingleThreadExecutor()
  private var soundPool: SoundPool? = null
  @Volatile private var prepared = false
  @Volatile private var preparing = false
  @Volatile private var loggedFirstHaptic = false
  @Volatile private var loggedFirstSound = false
  @Volatile private var lastVernierAtMs = 0L

  private var lutSoundId = 0
  private var vernierSoundId = 0
  private var switchSoundId = 0
  private var drumSoundId = 0
  private var shutterSoundId = 0
  private var boundarySoundId = 0
  private var focusSoundId = 0
  private var advanceSoundId = 0

  private val vibrator: Vibrator?
    get() {
      val ctx = appContext.reactContext ?: return null
      return try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          (ctx.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
          @Suppress("DEPRECATION")
          ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
      } catch (_: Throwable) {
        null
      }
    }

  override fun definition() = ModuleDefinition {
    Name("NbTactile")

    OnCreate {
      ensureAudioPrepared()
    }

    OnDestroy {
      try {
        soundPool?.release()
      } catch (_: Throwable) {
      }
      soundPool = null
      prepared = false
      audioExecutor.shutdown()
    }

    Function("warmUp") {
      ensureAudioPrepared()
    }

    Function("trigger") { kind: String, speedNorm: Double, soundEnabled: Boolean, hapticEnabled: Boolean ->
      if (kind == "vernier") {
        val now = System.currentTimeMillis()
        if (now - lastVernierAtMs < 42L) {
          return@Function
        }
        lastVernierAtMs = now
      }
      if (hapticEnabled) {
        fireHaptic(kind, speedNorm)
      }
      if (soundEnabled) {
        fireSound(kind, speedNorm)
      }
    }
  }

  private fun fireHaptic(kind: String, speedNorm: Double) {
    val vib = vibrator ?: return
    try {
      if (!vib.hasVibrator()) return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val clamped = min(1.0, max(0.0, abs(speedNorm)))
        val hasAmp = vib.hasAmplitudeControl()
        var hasTickPrimitives = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          try {
            hasTickPrimitives = vib.areAllEffectsSupported(VibrationEffect.EFFECT_TICK) == Vibrator.VIBRATION_EFFECT_SUPPORT_YES
          } catch (_: Throwable) {
          }
        }
        val useLinearHaptics = hasAmp || hasTickPrimitives

        val effect: VibrationEffect = if (useLinearHaptics && hasAmp) {
          // Punchy full-drive pulses for flagship X-axis LRAs (Vivo X300 FE, iQOO 13/13R, OnePlus, Pixel)
          when (kind) {
            "shutter" -> VibrationEffect.createWaveform(
              longArrayOf(26L, 16L, 36L),
              intArrayOf(255, 0, 255),
              -1
            )
            "drum" -> VibrationEffect.createWaveform(
              longArrayOf(26L, 10L, 20L),
              intArrayOf(255, 0, 255),
              -1
            )
            "success" -> VibrationEffect.createWaveform(
              longArrayOf(22L, 14L, 28L),
              intArrayOf(240, 0, 255),
              -1
            )
            "error" -> VibrationEffect.createWaveform(
              longArrayOf(30L, 18L, 36L, 18L, 36L),
              intArrayOf(255, 0, 255, 0, 255),
              -1
            )
            "lut" -> VibrationEffect.createOneShot((28L - (clamped * 5).roundToInt()).coerceIn(22L, 30L), 255)
            "vernier" -> {
              var lowTick: VibrationEffect? = null
              if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                  val supported = vib.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_LOW_TICK)
                  if (supported.isNotEmpty() && supported[0]) {
                    val scale = (0.38f + clamped.toFloat() * 0.14f).coerceIn(0.32f, 0.55f)
                    lowTick = VibrationEffect.startComposition()
                      .addPrimitive(VibrationEffect.Composition.PRIMITIVE_LOW_TICK, scale)
                      .compose()
                  }
                } catch (_: Throwable) {
                }
              }
              lowTick ?: VibrationEffect.createOneShot(11L, 95)
            }
            "switch" -> VibrationEffect.createOneShot(30L, 255)
            "boundary" -> VibrationEffect.createOneShot(44L, 255)
            "focus" -> VibrationEffect.createOneShot(18L, 235)
            "medium" -> VibrationEffect.createOneShot(28L, 255)
            else -> VibrationEffect.createOneShot(26L, 255)
          }
        } else {
          // Standard ERM vibrator motor: needs wider pulse & DEFAULT_AMPLITUDE to spin reliably
          when (kind) {
            "shutter" -> VibrationEffect.createWaveform(longArrayOf(0L, 30L, 18L, 38L), -1)
            "lut" -> VibrationEffect.createOneShot((28L - (clamped * 5).roundToInt()).coerceIn(22L, 30L), VibrationEffect.DEFAULT_AMPLITUDE)
            "vernier" -> VibrationEffect.createOneShot(11L, VibrationEffect.DEFAULT_AMPLITUDE)
            "drum" -> VibrationEffect.createOneShot(34L, VibrationEffect.DEFAULT_AMPLITUDE)
            "switch" -> VibrationEffect.createOneShot(28L, VibrationEffect.DEFAULT_AMPLITUDE)
            "boundary" -> VibrationEffect.createOneShot(44L, VibrationEffect.DEFAULT_AMPLITUDE)
            "focus" -> VibrationEffect.createOneShot(20L, VibrationEffect.DEFAULT_AMPLITUDE)
            "success" -> VibrationEffect.createOneShot(34L, VibrationEffect.DEFAULT_AMPLITUDE)
            "error" -> VibrationEffect.createOneShot(50L, VibrationEffect.DEFAULT_AMPLITUDE)
            "medium" -> VibrationEffect.createOneShot(28L, VibrationEffect.DEFAULT_AMPLITUDE)
            else -> VibrationEffect.createOneShot(26L, VibrationEffect.DEFAULT_AMPLITUDE)
          }
        }

        if (!loggedFirstHaptic) {
          loggedFirstHaptic = true
          Log.i(TAG, "First haptic fired kind=$kind linear=$useLinearHaptics hasAmp=$hasAmp sdk=${Build.VERSION.SDK_INT}")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          // USAGE_ALARM avoids OEM FuntouchOS/OriginOS/system Touch-Feedback amplitude throttling
          val vibAttrs = VibrationAttributes.Builder()
            .setUsage(VibrationAttributes.USAGE_ALARM)
            .build()
          vib.vibrate(effect, vibAttrs)
        } else {
          vib.vibrate(effect)
        }
      } else {
        @Suppress("DEPRECATION")
        vib.vibrate(24L)
      }
    } catch (t: Throwable) {
      Log.w(TAG, "fireHaptic error: ${t.message}")
    }
  }

  private fun ensureAudioPrepared() {
    if (prepared || preparing) return
    val ctx = appContext.reactContext ?: return
    preparing = true

    audioExecutor.execute {
      try {
        // Route via USAGE_MEDIA (STREAM_MUSIC) so mechanical clicks still play when ringerMode is VIBRATE
        val attrs = AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
          .build()

        val pool = SoundPool.Builder()
          .setMaxStreams(MAX_STREAMS)
          .setAudioAttributes(attrs)
          .build()

        val cacheDir = ctx.cacheDir
        lutSoundId = loadWav(pool, cacheDir, "nb_tac_lut_$WAV_VERSION.wav") {
          buildSweepPcm(0.042, 0.030, 0.036, 220.0, 52.0, 0.80, useTriangle = true)
        }
        vernierSoundId = loadWav(pool, cacheDir, "nb_tac_vernier_$WAV_VERSION.wav") {
          VernierPopAudio.toFloatArray()
        }
        switchSoundId = loadWav(pool, cacheDir, "nb_tac_switch_$WAV_VERSION.wav") {
          buildSweepPcm(0.048, 0.036, 0.042, 540.0, 85.0, 0.76, useTriangle = true)
        }
        drumSoundId = loadWav(pool, cacheDir, "nb_tac_drum_$WAV_VERSION.wav") {
          buildSweepPcm(0.050, 0.038, 0.044, 360.0, 85.0, 0.84, useTriangle = true)
        }
        boundarySoundId = loadWav(pool, cacheDir, "nb_tac_boundary_$WAV_VERSION.wav") {
          buildSweepPcm(0.042, 0.030, 0.036, 220.0, 52.0, 0.80, useTriangle = true)
        }
        focusSoundId = loadWav(pool, cacheDir, "nb_tac_focus_$WAV_VERSION.wav") {
          buildSweepPcm(0.026, 0.020, 0.024, 1700.0, 110.0, 0.56, useTriangle = false)
        }
        shutterSoundId = loadWav(pool, cacheDir, "nb_tac_shutter_$WAV_VERSION.wav") {
          buildShutterPcm()
        }
        advanceSoundId = loadWav(pool, cacheDir, "nb_tac_advance_$WAV_VERSION.wav") {
          buildAdvancePcm()
        }

        soundPool = pool
        prepared = true
        Log.i(TAG, "NbTactile SoundPool prepared (USAGE_MEDIA)")
      } catch (t: Throwable) {
        Log.e(TAG, "ensureAudioPrepared failed: ${t.message}", t)
      } finally {
        preparing = false
      }
    }
  }

  private fun fireSound(kind: String, speedNorm: Double) {
    if (!prepared) {
      ensureAudioPrepared()
    }
    val pool = soundPool ?: return
    val clamped = min(1.0, max(0.0, abs(speedNorm))).toFloat()
    val rate = when (kind) {
      "lut" -> 1.0f + clamped * 0.14f
      "vernier" -> 0.98f + clamped * 0.04f
      else -> 1.0f
    }
    val volume = if (kind == "vernier") 0.85f else 1.0f
    val sid = when (kind) {
      "lut" -> lutSoundId
      "vernier" -> vernierSoundId
      "switch" -> switchSoundId
      "drum" -> drumSoundId
      "shutter" -> shutterSoundId
      "boundary" -> boundarySoundId
      "focus" -> focusSoundId
      "advance" -> advanceSoundId
      else -> lutSoundId
    }
    if (sid != 0) {
      try {
        val streamId = pool.play(sid, volume, volume, 1, 0, rate)
        if (!loggedFirstSound) {
          loggedFirstSound = true
          Log.i(TAG, "First sound fired kind=$kind sid=$sid streamId=$streamId")
        }
      } catch (_: Throwable) {
      }
    }
  }

  private fun loadWav(pool: SoundPool, dir: File, name: String, synth: () -> FloatArray): Int {
    val file = File(dir, name)
    if (!file.exists() || file.length() <= 44L) {
      val wav = encodeWavPcm16(synth())
      FileOutputStream(file).use { it.write(wav) }
    }
    return pool.load(file.absolutePath, 1)
  }

  private fun triangleWave(phaseRad: Double): Double {
    val norm = ((phaseRad / (Math.PI * 2.0)) % 1.0 + 1.0) % 1.0
    return 1.0 - 4.0 * abs(norm - 0.5)
  }

  private fun buildSweepPcm(
    durationSec: Double,
    rampSec: Double,
    decaySec: Double,
    startHz: Double,
    endHz: Double,
    gainPeak: Double,
    useTriangle: Boolean
  ): FloatArray {
    val count = max(1, (SAMPLE_RATE * durationSec).toInt())
    val out = FloatArray(count)
    val dt = 1.0 / SAMPLE_RATE
    var phase = 0.0
    val decayK = ln(gainPeak / 0.001) / max(0.004, decaySec)
    val fadeSamples = min(64, count / 4)
    for (i in 0 until count) {
      val t = i.toDouble() / SAMPLE_RATE
      val ratio = min(1.0, max(0.0, t / max(0.002, rampSec)))
      val freq = startHz * (endHz / startHz).pow(ratio)
      phase += Math.PI * 2.0 * freq * dt
      val wave = if (useTriangle) triangleWave(phase) else sin(phase)
      val attack = min(1.0, t / 0.00035)
      val env = gainPeak * exp(-decayK * t) * attack
      val tail = if (i > count - fadeSamples && fadeSamples > 0) (count - i).toDouble() / fadeSamples else 1.0
      out[i] = max(-0.95, min(0.95, wave * env * tail)).toFloat()
    }
    return out
  }

  private fun buildShutterPcm(): FloatArray {
    val durationSec = 0.086
    val count = (SAMPLE_RATE * durationSec).toInt()
    val out = FloatArray(count)
    val dt = 1.0 / SAMPLE_RATE
    var p1 = 0.0
    var p2 = 0.0
    val decayK = ln(0.36 / 0.001) / 0.048
    val fadeSamples = 80
    for (i in 0 until count) {
      val t = i.toDouble() / SAMPLE_RATE
      var valSample = 0.0
      if (t <= 0.052) {
        val f1 = 220.0 * (45.0 / 220.0).pow(min(1.0, t / 0.045))
        p1 += Math.PI * 2.0 * f1 * dt
        valSample += triangleWave(p1) * min(1.0, t / 0.0004) * 0.72 * exp(-decayK * t)
      }
      val t2 = t - 0.030
      if (t2 >= 0.0 && t2 <= 0.054) {
        val f2 = 140.0 * (45.0 / 140.0).pow(min(1.0, t2 / 0.045))
        p2 += Math.PI * 2.0 * f2 * dt
        valSample += triangleWave(p2) * min(1.0, t2 / 0.0004) * 0.68 * exp(-decayK * t2)
      }
      val tail = if (i > count - fadeSamples) (count - i).toDouble() / fadeSamples else 1.0
      out[i] = max(-0.95, min(0.95, valSample * tail)).toFloat()
    }
    return out
  }

  private fun buildAdvancePcm(): FloatArray {
    val durationSec = 0.125
    val count = (SAMPLE_RATE * durationSec).toInt()
    val out = FloatArray(count)
    val dt = 1.0 / SAMPLE_RATE
    var phase = 0.0
    val fadeSamples = 140
    for (i in 0 until count) {
      val t = i.toDouble() / SAMPLE_RATE
      val motorFreq = 165.0 + 48.0 * sin(min(Math.PI, (t / durationSec) * Math.PI))
      phase += Math.PI * 2.0 * motorFreq * dt
      val ripple = 0.65 + 0.35 * sin(2.0 * Math.PI * 44.0 * t)
      val env = min(1.0, t / 0.016) * exp(-max(0.0, t - 0.048) * 28.0)
      val tail = if (i > count - fadeSamples) (count - i).toDouble() / fadeSamples else 1.0
      out[i] = max(-0.95, min(0.95, triangleWave(phase) * ripple * env * tail * 0.22)).toFloat()
    }
    return out
  }

  private fun encodeWavPcm16(samples: FloatArray): ByteArray {
    val dataBytes = samples.size * 2
    val buf = ByteBuffer.allocate(44 + dataBytes).order(ByteOrder.LITTLE_ENDIAN)
    buf.put("RIFF".toByteArray(Charsets.US_ASCII))
    buf.putInt(36 + dataBytes)
    buf.put("WAVE".toByteArray(Charsets.US_ASCII))
    buf.put("fmt ".toByteArray(Charsets.US_ASCII))
    buf.putInt(16)
    buf.putShort(1.toShort())
    buf.putShort(1.toShort())
    buf.putInt(SAMPLE_RATE)
    buf.putInt(SAMPLE_RATE * 2)
    buf.putShort(2.toShort())
    buf.putShort(16.toShort())
    buf.put("data".toByteArray(Charsets.US_ASCII))
    buf.putInt(dataBytes)
    for (s in samples) {
      val clamped = max(-1.0f, min(1.0f, s))
      buf.putShort((clamped * 32767.0f).roundToInt().toShort())
    }
    return buf.array()
  }
}
