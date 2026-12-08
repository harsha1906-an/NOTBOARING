import ExpoModulesCore
import AVFoundation
import CoreHaptics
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
  private var vernierBuffersByProfile: [String: [AVAudioPCMBuffer]] = [:]
  private var switchBuffer: AVAudioPCMBuffer?
  private var drumBuffer: AVAudioPCMBuffer?
  private var shutterBuffer: AVAudioPCMBuffer?
  private var boundaryBuffer: AVAudioPCMBuffer?
  private var focusBuffer: AVAudioPCMBuffer?
  private var advanceBuffer: AVAudioPCMBuffer?
  private var configObserver: NSObjectProtocol?
  private var resignObserver: NSObjectProtocol?
  private var bgObserver: NSObjectProtocol?
  private var activeObserver: NSObjectProtocol?
  private var idleSleepWorkItem: DispatchWorkItem?
  private var isHibernated: Bool = false

  private var heavyGen: UIImpactFeedbackGenerator?
  private var rigidGen: UIImpactFeedbackGenerator?
  private var mediumGen: UIImpactFeedbackGenerator?
  private var softGen: UIImpactFeedbackGenerator?
  private var lightGen: UIImpactFeedbackGenerator?
  private var notifGen: UINotificationFeedbackGenerator?
  private var lastVernierAt: TimeInterval = 0
  private var hapticEngine: CHHapticEngine?
  private var audioProfile: String = "soft_tap"
  private var hapticProfile: String = "pillowy_soft"
  private var hapticStrength: Float = 0.75

  public func definition() -> ModuleDefinition {
    Name("NbTactile")

    OnCreate {
      self.setupLifecycleObservers()
      DispatchQueue.main.async {
        self.prepareHaptics()
      }
      self.audioQueue.async {
        self.prepareAudioEngine()
      }
    }

    OnDestroy {
      self.removeLifecycleObservers()
      self.shutdownForHibernation(deactivateSession: true)
    }

    Function("warmUp") {
      self.isHibernated = false
      DispatchQueue.main.async {
        self.prepareHaptics()
      }
      self.audioQueue.async {
        self.prepareAudioEngine()
      }
    }

    Function("hibernate") {
      self.shutdownForHibernation(deactivateSession: true)
    }

    Function("resume") {
      self.isHibernated = false
    }

    Function("setAudioProfile") { (profile: String) in
      self.audioProfile = profile
    }

    Function("setHapticProfile") { (profile: String) in
      self.hapticProfile = profile
    }

    Function("setHapticStrength") { (strength: Double) in
      self.hapticStrength = Float(min(1.25, max(0.35, strength)))
    }

    Function("previewDialAudio") { (profile: String) in
      self.fireVernierSound(profile: profile, speedNorm: 0.2)
    }

    Function("previewHaptic") { (profile: String, strength: Double) in
      let prevProf = self.hapticProfile
      let prevStr = self.hapticStrength
      self.hapticProfile = profile
      self.hapticStrength = Float(min(1.25, max(0.35, strength)))
      self.fireHaptic(kind: "vernier", speedNorm: 0.35)
      self.hapticProfile = prevProf
      self.hapticStrength = prevStr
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
    ensureCoreHaptics()
  }

  private func setupLifecycleObservers() {
    removeLifecycleObservers()
    resignObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.willResignActiveNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      self?.shutdownForHibernation(deactivateSession: true)
    }
    bgObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      self?.shutdownForHibernation(deactivateSession: true)
    }
    activeObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      self?.isHibernated = false
    }
  }

  private func removeLifecycleObservers() {
    if let obs = configObserver {
      NotificationCenter.default.removeObserver(obs)
      configObserver = nil
    }
    if let obs = resignObserver {
      NotificationCenter.default.removeObserver(obs)
      resignObserver = nil
    }
    if let obs = bgObserver {
      NotificationCenter.default.removeObserver(obs)
      bgObserver = nil
    }
    if let obs = activeObserver {
      NotificationCenter.default.removeObserver(obs)
      activeObserver = nil
    }
  }

  private func shutdownForHibernation(deactivateSession: Bool) {
    isHibernated = true
    DispatchQueue.main.async {
      self.hapticEngine?.stop(completionHandler: nil)
      self.hapticEngine = nil
    }
    audioQueue.async {
      self.idleSleepWorkItem?.cancel()
      self.idleSleepWorkItem = nil
      for node in self.players {
        node.stop()
      }
      if let obs = self.configObserver {
        NotificationCenter.default.removeObserver(obs)
        self.configObserver = nil
      }
      self.engine?.stop()
      self.engine?.reset()
      self.players.removeAll()
      self.engine = nil
      self.engineReady = false
      if deactivateSession {
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
      }
    }
  }

  private func scheduleIdleAudioSleep() {
    idleSleepWorkItem?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      for node in self.players {
        node.stop()
      }
      self.engine?.pause()
      self.engine?.stop()
      self.engineReady = false
      try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }
    idleSleepWorkItem = work
    audioQueue.asyncAfter(deadline: .now() + 12.0, execute: work)
  }

  private func ensureCoreHaptics() {
    guard !isHibernated else { return }
    guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return }
    if hapticEngine == nil {
      do {
        let eng = try CHHapticEngine()
        eng.isAutoShutdownEnabled = true
        eng.resetHandler = { [weak self] in
          try? self?.hapticEngine?.start()
        }
        eng.stoppedHandler = { [weak self] _ in
          self?.hapticEngine = nil
        }
        try eng.start()
        hapticEngine = eng
      } catch {
        hapticEngine = nil
      }
    } else {
      try? hapticEngine?.start()
    }
  }

  private func scaled(_ base: Float) -> Float {
    return min(1.0, max(0.15, base * hapticStrength))
  }

  private func playCoreHapticsProfile(_ profile: String, speedNorm: Double) -> Bool {
    guard profile != "off" else { return true }
    guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return false }
    ensureCoreHaptics()
    guard let eng = hapticEngine else { return false }
    let spd = Float(min(1.0, max(0.0, abs(speedNorm))))
    var events: [CHHapticEvent] = []

    switch profile {
    case "pillowy_soft":
      events = [
        CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.58 + spd * 0.12)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.14)
          ],
          relativeTime: 0
        )
      ]
    case "crisp_taptic":
      events = [
        CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.86 + spd * 0.12)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.88)
          ],
          relativeTime: 0
        )
      ]
    case "mechanical_watch":
      events = [
        CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.86)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.78)
          ],
          relativeTime: 0
        ),
        CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.46)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.30)
          ],
          relativeTime: 0.012
        )
      ]
    case "heavy_thump":
      events = [
        CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.98)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.20)
          ],
          relativeTime: 0
        ),
        CHHapticEvent(
          eventType: .hapticContinuous,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.62)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.08)
          ],
          relativeTime: 0.002,
          duration: 0.022
        )
      ]
    case "spring_detent":
      events = [
        CHHapticEvent(
          eventType: .hapticContinuous,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.48)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.24)
          ],
          relativeTime: 0,
          duration: 0.013
        ),
        CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: scaled(0.88)),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.72)
          ],
          relativeTime: 0.013
        )
      ]
    default:
      return false
    }

    do {
      let pattern = try CHHapticPattern(events: events, parameters: [])
      let player = try eng.makePlayer(with: pattern)
      try player.start(atTime: CHHapticTimeImmediate)
      return true
    } catch {
      return false
    }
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
    if kind == "vernier" && self.hapticProfile == "off" { return }
    runOnMain {
      self.prepareHaptics()
      let strScale = CGFloat(min(1.0, max(0.25, Double(self.hapticStrength))))
      switch kind {
      case "lut":
        let intensity = CGFloat(0.88 + clamped * 0.12) * strScale
        self.heavyGen?.impactOccurred(intensity: intensity)
        self.heavyGen?.prepare()
      case "vernier":
        if self.playCoreHapticsProfile(self.hapticProfile, speedNorm: clamped) {
          return
        }
        switch self.hapticProfile {
        case "crisp_taptic":
          self.rigidGen?.impactOccurred(intensity: min(1.0, CGFloat(0.88 + clamped * 0.12) * strScale))
          self.rigidGen?.prepare()
        case "heavy_thump":
          self.heavyGen?.impactOccurred(intensity: min(1.0, strScale))
          self.heavyGen?.prepare()
        case "mechanical_watch", "spring_detent":
          self.mediumGen?.impactOccurred(intensity: min(1.0, CGFloat(0.82) * strScale))
          self.mediumGen?.prepare()
        default:
          self.softGen?.impactOccurred(intensity: min(1.0, CGFloat(0.66 + clamped * 0.14) * strScale))
          self.softGen?.prepare()
        }
      case "drum":
        self.heavyGen?.impactOccurred(intensity: strScale)
        self.heavyGen?.prepare()
      case "switch":
        self.rigidGen?.impactOccurred(intensity: min(1.0, 0.95 * strScale))
        self.rigidGen?.prepare()
      case "shutter":
        self.heavyGen?.impactOccurred(intensity: strScale)
        self.heavyGen?.prepare()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.026) {
          self.rigidGen?.impactOccurred(intensity: min(1.0, 0.92 * strScale))
          self.rigidGen?.prepare()
        }
      case "boundary":
        self.heavyGen?.impactOccurred(intensity: strScale)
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
    guard !isHibernated else { return }
    if let existing = engine {
      if !engineReady || !existing.isRunning {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? session.setActive(true)
        do {
          try existing.start()
          engineReady = true
        } catch {
          engineReady = false
        }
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
      if vernierBuffersByProfile.isEmpty {
        for prof in ["soft_tap", "soft_pop", "decline_warm"] {
          vernierBuffersByProfile[prof] = VernierPopAudio.makeBuffers(
            profile: prof,
            pitchTiers: Self.pitchTiers,
            sampleRate: Self.sampleRate
          )
        }
        var brass: [AVAudioPCMBuffer] = []
        for i in 0..<Self.pitchTiers {
          let startHz = 1520.0 + (Double(i) / Double(Self.pitchTiers - 1)) * 450.0
          if let b = buildSweepBuffer(
            durationSec: 0.028,
            rampSec: 0.022,
            decaySec: 0.026,
            startHz: startHz,
            endHz: 115.0,
            gainPeak: 0.30,
            useTriangle: true
          ) {
            brass.append(b)
          }
        }
        vernierBuffersByProfile["brass_detent"] = brass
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

  private func fireVernierSound(profile: String, speedNorm: Double) {
    guard !isHibernated else { return }
    let clamped = min(1.0, max(0.0, abs(speedNorm)))
    audioQueue.async {
      guard !self.isHibernated else { return }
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
      let list = self.vernierBuffersByProfile[profile] ?? self.vernierBuffersByProfile["soft_tap"] ?? []
      guard !list.isEmpty else { return }
      let playBuf = list[tier]
      let voice = self.players[self.nextVoiceIdx]
      self.nextVoiceIdx = (self.nextVoiceIdx + 1) % self.players.count
      voice.scheduleBuffer(playBuf, at: nil, options: .interrupts, completionHandler: nil)
      if !voice.isPlaying {
        voice.play()
      }
      self.scheduleIdleAudioSleep()
    }
  }

  private func fireSound(kind: String, speedNorm: Double) {
    guard !isHibernated else { return }
    if kind == "vernier" {
      fireVernierSound(profile: audioProfile, speedNorm: speedNorm)
      return
    }
    let clamped = min(1.0, max(0.0, abs(speedNorm)))
    audioQueue.async {
      guard !self.isHibernated else { return }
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
      self.scheduleIdleAudioSleep()
    }
  }
}
