import ExpoModulesCore
import AVFoundation
import UIKit

public class NbTactileModule: Module {
  private static let sampleRate: Double = 44100.0
  private static let voiceCount: Int = 12
  private static let pitchTiers: Int = 8

  private let audioQueue = DispatchQueue(label: "com.unbound.nbtactile.audio", qos: .userInteractive)
  private var engine: AVAudioEngine?
  private var players: [AVAudioPlayerNode] = []
  private var nextVoiceIdx: Int = 0
  private var engineReady: Bool = false

  private var lutBuffers: [AVAudioPCMBuffer] = []
  private var vernierBuffers: [AVAudioPCMBuffer] = []
  private var switchBuffer: AVAudioPCMBuffer?
  private var drumBuffer: AVAudioPCMBuffer?
  private var shutterBuffer: AVAudioPCMBuffer?
  private var boundaryBuffer: AVAudioPCMBuffer?
  private var focusBuffer: AVAudioPCMBuffer?
  private var advanceBuffer: AVAudioPCMBuffer?
  private var configObserver: NSObjectProtocol?

  private var heavyGen: UIImpactFeedbackGenerator?
  private var rigidGen: UIImpactFeedbackGenerator?
  private var mediumGen: UIImpactFeedbackGenerator?
  private var softGen: UIImpactFeedbackGenerator?
  private var lightGen: UIImpactFeedbackGenerator?
  private var notifGen: UINotificationFeedbackGenerator?
  private var lastVernierAt: TimeInterval = 0

  public func definition() -> ModuleDefinition {
    Name("NbTactile")

    OnCreate {
      DispatchQueue.main.async {
        self.prepareHaptics()
      }
      self.audioQueue.async {
        self.prepareAudioEngine()
      }
    }

    OnDestroy {
      if let obs = self.configObserver {
        NotificationCenter.default.removeObserver(obs)
        self.configObserver = nil
      }
      self.audioQueue.async {
        self.engine?.stop()
        self.players.removeAll()
        self.engine = nil
        self.engineReady = false
      }
    }

    Function("warmUp") {
      DispatchQueue.main.async {
        self.prepareHaptics()
      }
      self.audioQueue.async {
        self.prepareAudioEngine()
      }
    }

    Function("trigger") { (kind: String, speedNorm: Double, soundEnabled: Bool, hapticEnabled: Bool) in
      if kind == "vernier" {
        let now = CACurrentMediaTime()
        if now - self.lastVernierAt < 0.042 {
          return
        }
        self.lastVernierAt = now
      }
      if hapticEnabled {
        self.fireHaptic(kind: kind, speedNorm: speedNorm)
      }
      if soundEnabled {
        self.fireSound(kind: kind, speedNorm: speedNorm)
      }
    }
  }

  private func prepareHaptics() {
    if heavyGen == nil {
      heavyGen = UIImpactFeedbackGenerator(style: .heavy)
    }
    if rigidGen == nil {
      rigidGen = UIImpactFeedbackGenerator(style: .rigid)
    }
    if mediumGen == nil {
      mediumGen = UIImpactFeedbackGenerator(style: .medium)
    }
    if softGen == nil {
      softGen = UIImpactFeedbackGenerator(style: .soft)
    }
    if lightGen == nil {
      lightGen = UIImpactFeedbackGenerator(style: .light)
    }
    if notifGen == nil {
      notifGen = UINotificationFeedbackGenerator()
    }
    heavyGen?.prepare()
    rigidGen?.prepare()
    mediumGen?.prepare()
    softGen?.prepare()
  }

  private func runOnMain(_ work: @escaping () -> Void) {
    if Thread.isMainThread {
      work()
    } else {
      DispatchQueue.main.async(execute: work)
    }
  }

  private func fireHaptic(kind: String, speedNorm: Double) {
    let clamped = min(1.0, max(0.0, abs(speedNorm)))
    runOnMain {
      self.prepareHaptics()
      switch kind {
      case "lut":
        let intensity = CGFloat(0.88 + clamped * 0.12)
        self.heavyGen?.impactOccurred(intensity: intensity)
        self.heavyGen?.prepare()
      case "vernier":
        let intensity = CGFloat(0.62 + clamped * 0.16)
        self.softGen?.impactOccurred(intensity: intensity)
        self.softGen?.prepare()
      case "drum":
        self.heavyGen?.impactOccurred(intensity: 1.0)
        self.heavyGen?.prepare()
      case "switch":
        self.rigidGen?.impactOccurred(intensity: 0.95)
        self.rigidGen?.prepare()
      case "shutter":
        self.heavyGen?.impactOccurred(intensity: 1.0)
        self.heavyGen?.prepare()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.026) {
          self.rigidGen?.impactOccurred(intensity: 0.92)
          self.rigidGen?.prepare()
        }
      case "boundary":
        self.heavyGen?.impactOccurred(intensity: 1.0)
        self.heavyGen?.prepare()
      case "focus":
        self.lightGen?.impactOccurred(intensity: 0.72)
        self.lightGen?.prepare()
      case "success":
        self.notifGen?.notificationOccurred(.success)
        self.notifGen?.prepare()
      case "error":
        self.notifGen?.notificationOccurred(.error)
        self.notifGen?.prepare()
      case "medium":
        self.mediumGen?.impactOccurred(intensity: 0.9)
        self.mediumGen?.prepare()
      default:
        self.rigidGen?.impactOccurred(intensity: 0.85)
        self.rigidGen?.prepare()
      }
    }
  }

  private func triangleWave(_ phaseRad: Double) -> Double {
    let norm = ((phaseRad / (Double.pi * 2.0)).truncatingRemainder(dividingBy: 1.0) + 1.0)
      .truncatingRemainder(dividingBy: 1.0)
    return 1.0 - 4.0 * abs(norm - 0.5)
  }

  private func makeBuffer(durationSec: Double, generator: (Double, Double) -> Double) -> AVAudioPCMBuffer? {
    let sr = Self.sampleRate
    guard let format = AVAudioFormat(standardFormatWithSampleRate: sr, channels: 1) else { return nil }
    let count = max(1, Int(sr * durationSec))
    guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else {
      return nil
    }
    buf.frameLength = AVAudioFrameCount(count)
    guard let ch = buf.floatChannelData?[0] else { return nil }
    let dt = 1.0 / sr
    var phase = 0.0
    let fadeSamples = min(72, count / 4)
    for i in 0..<count {
      let t = Double(i) / sr
      let raw = generator(t, dt)
      phase = raw
      let tail = (i > count - fadeSamples && fadeSamples > 0)
        ? Double(count - i) / Double(fadeSamples)
        : 1.0
      ch[i] = Float(max(-0.95, min(0.95, phase * tail)))
    }
    return buf
  }

  private func buildSweepBuffer(
    durationSec: Double,
    rampSec: Double,
    decaySec: Double,
    startHz: Double,
    endHz: Double,
    gainPeak: Double,
    useTriangle: Bool
  ) -> AVAudioPCMBuffer? {
    let sr = Self.sampleRate
    guard let format = AVAudioFormat(standardFormatWithSampleRate: sr, channels: 1) else { return nil }
    let count = max(1, Int(sr * durationSec))
    guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else {
      return nil
    }
    buf.frameLength = AVAudioFrameCount(count)
    guard let ch = buf.floatChannelData?[0] else { return nil }
    let dt = 1.0 / sr
    var phase = 0.0
    let decayK = log(gainPeak / 0.001) / max(0.004, decaySec)
    let fadeSamples = min(64, count / 4)
    for i in 0..<count {
      let t = Double(i) / sr
      let ratio = min(1.0, max(0.0, t / max(0.002, rampSec)))
      let freq = startHz * pow(endHz / startHz, ratio)
      phase += Double.pi * 2.0 * freq * dt
      let wave = useTriangle ? triangleWave(phase) : sin(phase)
      let attack = min(1.0, t / 0.00035)
      let env = gainPeak * exp(-decayK * t) * attack
      let tail = (i > count - fadeSamples && fadeSamples > 0)
        ? Double(count - i) / Double(fadeSamples)
        : 1.0
      ch[i] = Float(max(-0.95, min(0.95, wave * env * tail)))
    }
    return buf
  }

  private func buildShutterBuffer() -> AVAudioPCMBuffer? {
    let sr = Self.sampleRate
    guard let format = AVAudioFormat(standardFormatWithSampleRate: sr, channels: 1) else { return nil }
    let durationSec = 0.086
    let count = Int(sr * durationSec)
    guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else {
      return nil
    }
    buf.frameLength = AVAudioFrameCount(count)
    guard let ch = buf.floatChannelData?[0] else { return nil }
    let dt = 1.0 / sr
    var p1 = 0.0
    var p2 = 0.0
    let decayK = log(0.36 / 0.001) / 0.048
    let fadeSamples = 80
    for i in 0..<count {
      let t = Double(i) / sr
      var val = 0.0
      if t <= 0.052 {
        let f1 = 220.0 * pow(45.0 / 220.0, min(1.0, t / 0.045))
        p1 += Double.pi * 2.0 * f1 * dt
        val += triangleWave(p1) * min(1.0, t / 0.0004) * 0.36 * exp(-decayK * t)
      }
      let t2 = t - 0.030
      if t2 >= 0.0 && t2 <= 0.054 {
        let f2 = 140.0 * pow(45.0 / 140.0, min(1.0, t2 / 0.045))
        p2 += Double.pi * 2.0 * f2 * dt
        val += triangleWave(p2) * min(1.0, t2 / 0.0004) * 0.34 * exp(-decayK * t2)
      }
      let tail = i > count - fadeSamples ? Double(count - i) / Double(fadeSamples) : 1.0
      ch[i] = Float(max(-0.95, min(0.95, val * tail)))
    }
    return buf
  }

  private func buildAdvanceBuffer() -> AVAudioPCMBuffer? {
    let sr = Self.sampleRate
    guard let format = AVAudioFormat(standardFormatWithSampleRate: sr, channels: 1) else { return nil }
    let durationSec = 0.125
    let count = Int(sr * durationSec)
    guard let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else {
      return nil
    }
    buf.frameLength = AVAudioFrameCount(count)
    guard let ch = buf.floatChannelData?[0] else { return nil }
    let dt = 1.0 / sr
    var phase = 0.0
    let fadeSamples = 140
    for i in 0..<count {
      let t = Double(i) / sr
      let motorFreq = 165.0 + 48.0 * sin(min(Double.pi, (t / durationSec) * Double.pi))
      phase += Double.pi * 2.0 * motorFreq * dt
      let ripple = 0.65 + 0.35 * sin(2.0 * Double.pi * 44.0 * t)
      let env = min(1.0, t / 0.016) * exp(-max(0.0, t - 0.048) * 28.0)
      let tail = i > count - fadeSamples ? Double(count - i) / Double(fadeSamples) : 1.0
      ch[i] = Float(max(-0.95, min(0.95, triangleWave(phase) * ripple * env * tail * 0.22)))
    }
    return buf
  }

  private func prepareAudioEngine() {
    if engineReady, engine != nil {
      if engine?.isRunning == false {
        try? engine?.start()
      }
      return
    }

    if lutBuffers.isEmpty {
      for i in 0..<Self.pitchTiers {
        let startHz = 220.0 + Double(i) * 4.0
        if let b = buildSweepBuffer(
          durationSec: 0.038,
          rampSec: 0.030,
          decaySec: 0.034,
          startHz: startHz,
          endHz: 52.0,
          gainPeak: 0.38,
          useTriangle: true
        ) {
          lutBuffers.append(b)
        }
      }
      if vernierBuffers.isEmpty {
        vernierBuffers = VernierPopAudio.makeBuffers(
          pitchTiers: Self.pitchTiers,
          sampleRate: Self.sampleRate
        )
      }
      switchBuffer = buildSweepBuffer(
        durationSec: 0.044,
        rampSec: 0.036,
        decaySec: 0.040,
        startHz: 540.0,
        endHz: 85.0,
        gainPeak: 0.34,
        useTriangle: true
      )
      drumBuffer = buildSweepBuffer(
        durationSec: 0.046,
        rampSec: 0.036,
        decaySec: 0.042,
        startHz: 360.0,
        endHz: 85.0,
        gainPeak: 0.40,
        useTriangle: true
      )
      boundaryBuffer = buildSweepBuffer(
        durationSec: 0.038,
        rampSec: 0.030,
        decaySec: 0.034,
        startHz: 220.0,
        endHz: 52.0,
        gainPeak: 0.38,
        useTriangle: true
      )
      focusBuffer = buildSweepBuffer(
        durationSec: 0.024,
        rampSec: 0.020,
        decaySec: 0.022,
        startHz: 1700.0,
        endHz: 110.0,
        gainPeak: 0.22,
        useTriangle: false
      )
      shutterBuffer = buildShutterBuffer()
      advanceBuffer = buildAdvanceBuffer()
    }

    do {
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
      try session.setActive(true)
    } catch {
      // Non-fatal: continue initializing engine if session already active from camera
    }

    guard let format = AVAudioFormat(standardFormatWithSampleRate: Self.sampleRate, channels: 1) else {
      return
    }
    let eng = AVAudioEngine()
    var nodes: [AVAudioPlayerNode] = []
    for _ in 0..<Self.voiceCount {
      let node = AVAudioPlayerNode()
      eng.attach(node)
      eng.connect(node, to: eng.mainMixerNode, format: format)
      nodes.append(node)
    }
    do {
      eng.prepare()
      try eng.start()
      self.engine = eng
      self.players = nodes
      self.engineReady = true

      if self.configObserver == nil {
        self.configObserver = NotificationCenter.default.addObserver(
          forName: .AVAudioEngineConfigurationChange,
          object: eng,
          queue: nil
        ) { [weak self] _ in
          self?.audioQueue.async {
            guard let self, let current = self.engine else { return }
            if !current.isRunning {
              try? current.start()
            }
          }
        }
      }
    } catch {
      self.engine = nil
      self.players = []
      self.engineReady = false
    }
  }

  private func fireSound(kind: String, speedNorm: Double) {
    let clamped = min(1.0, max(0.0, abs(speedNorm)))
    audioQueue.async {
      self.prepareAudioEngine()
      guard self.engineReady, let eng = self.engine, !self.players.isEmpty else { return }
      if !eng.isRunning {
        do {
          try eng.start()
        } catch {
          return
        }
      }

      let tier = min(Self.pitchTiers - 1, max(0, Int(round(clamped * Double(Self.pitchTiers - 1)))))
      let buffer: AVAudioPCMBuffer?
      switch kind {
      case "lut":
        buffer = self.lutBuffers.isEmpty ? nil : self.lutBuffers[tier]
      case "vernier":
        buffer = self.vernierBuffers.isEmpty ? nil : self.vernierBuffers[tier]
      case "switch":
        buffer = self.switchBuffer
      case "drum":
        buffer = self.drumBuffer
      case "shutter":
        buffer = self.shutterBuffer
      case "boundary":
        buffer = self.boundaryBuffer
      case "focus":
        buffer = self.focusBuffer
      case "advance":
        buffer = self.advanceBuffer
      default:
        buffer = self.lutBuffers.isEmpty ? nil : self.lutBuffers[tier]
      }
      guard let playBuf = buffer else { return }

      let voice = self.players[self.nextVoiceIdx]
      self.nextVoiceIdx = (self.nextVoiceIdx + 1) % self.players.count
      voice.scheduleBuffer(playBuf, at: nil, options: .interrupts, completionHandler: nil)
      if !voice.isPlaying {
        voice.play()
      }
    }
  }
}
