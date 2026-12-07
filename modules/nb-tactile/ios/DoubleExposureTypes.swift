import CoreGraphics
import Foundation

public enum DEBlendMode: String, Codable {
  case analogFilm = "analog_film"
  case additive = "additive"
  case screen = "screen"
  case lighten = "lighten"
  case multiply = "multiply"
  case softLight = "soft_light"
  case overlay = "overlay"

  var kernelIndex: Int32 {
    switch self {
    case .analogFilm: return 0
    case .additive: return 1
    case .screen: return 2
    case .lighten: return 3
    case .multiply: return 4
    case .softLight: return 5
    case .overlay: return 6
    }
  }
}

public enum DEFilmProfile: String, Codable {
  case neutralAnalog = "neutral_analog"
  case portraWarm = "portra_warm"
  case cinestillCool = "cinestill_cool"
  case ilfordBw = "ilford_bw"

  var kernelIndex: Int32 {
    switch self {
    case .neutralAnalog: return 0
    case .portraWarm: return 1
    case .cinestillCool: return 2
    case .ilfordBw: return 3
    }
  }
}

public enum DETonalMaskMode: String, Codable {
  case none = "none"
  case luminance = "luminance"
  case highlightWeighted = "highlight_weighted"
  case shadowWeighted = "shadow_weighted"

  var kernelIndex: Int32 {
    switch self {
    case .none: return 0
    case .luminance: return 1
    case .highlightWeighted: return 2
    case .shadowWeighted: return 3
    }
  }
}

public struct DoubleExposureParameters: Codable {
  public var blendMode: String = "analog_film"
  public var exposure1EV: Double = -0.35
  public var exposure2EV: Double = -0.35
  public var filmProfile: String = "neutral_analog"
  public var highlightCompression: Double = 0.65
  public var shadowDensity: Double = 0.28
  public var midtoneContrast: Double = 0.12
  public var blackPoint: Double = 0.012
  public var whitePoint: Double = 1.0
  public var masterExposureEV: Double = 0.0
  public var tonalMaskMode: String = "none"
  public var tonalMaskStrength: Double = 0.45
  public var grainAmount: Double = 0.22
  public var grainSize: Double = 1.15
  public var halationAmount: Double = 0.24
  public var offsetX: Double = 0.0
  public var offsetY: Double = 0.0
  public var scale: Double = 1.0
  public var rotationDeg: Double = 0.0

  public var resolvedBlendMode: DEBlendMode {
    DEBlendMode(rawValue: blendMode) ?? .analogFilm
  }

  public var resolvedFilmProfile: DEFilmProfile {
    DEFilmProfile(rawValue: filmProfile) ?? .neutralAnalog
  }

  public var resolvedTonalMaskMode: DETonalMaskMode {
    DETonalMaskMode(rawValue: tonalMaskMode) ?? .none
  }

  public static func parse(json: String) -> DoubleExposureParameters {
    guard let data = json.data(using: .utf8),
          let decoded = try? JSONDecoder().decode(DoubleExposureParameters.self, from: data) else {
      return DoubleExposureParameters()
    }
    return decoded
  }
}

public struct DoubleExposureOutputResult {
  public let uri: String
  public let width: Int
  public let height: Int
  public let durationMs: Double
}
