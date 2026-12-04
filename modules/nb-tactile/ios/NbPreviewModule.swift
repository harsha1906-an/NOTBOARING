import ExpoModulesCore
import UIKit
import CoreImage
import CoreVideo
import ImageIO

public final class NbPreviewModule: Module {
  private lazy var ciContext: CIContext = CIContext(options: [.useSoftwareRenderer: false])

  public func definition() -> ModuleDefinition {
    Name("NbPreview")

    OnCreate {
      guard let runtime = try? appContext?.runtime else {
        return
      }
      try? runtime.execute {
        runtime.withUnsafePointee { runtimePtr in
          NbInstallFrameSink(runtimePtr)
        }
      }
    }

    Function("installFrameBridgeSync") { () -> Bool in
      guard let runtime = try? appContext?.runtime else {
        return false
      }
      var installed = false
      try? runtime.execute {
        runtime.withUnsafePointee { runtimePtr in
          NbInstallFrameSink(runtimePtr)
          installed = true
        }
      }
      return installed
    }

    AsyncFunction("ensureFrameBridge") { (promise: Promise) in
      guard let runtime = try? appContext?.runtime else {
        promise.resolve(false)
        return
      }
      runtime.schedule(priority: .immediate) {
        runtime.withUnsafePointee { runtimePtr in
          NbInstallFrameSink(runtimePtr)
        }
        promise.resolve(true)
      }
    }

    // Rare emergency fallback for takeViewfinderSnapshot() if photoOutput fails:
    // returns packed header (int32 width, height, 0, 0) + upright RGBA8888 bytes.
    Function("captureLatestFrameSnapshotSync") { () -> Data? in
      var rotCW: Int32 = 0
      var mirrored: ObjCBool = false
      guard let pixelBuffer = NbCopyCurrentPixelBufferForSnapshot(&rotCW, &mirrored) else {
        return nil
      }

      var ciImage = CIImage(cvPixelBuffer: pixelBuffer)
      let normRot = ((rotCW % 360) + 360) % 360
      let exifOrientation: CGImagePropertyOrientation
      switch (normRot, mirrored.boolValue) {
      case (90, false): exifOrientation = .right
      case (90, true): exifOrientation = .rightMirrored
      case (180, false): exifOrientation = .down
      case (180, true): exifOrientation = .downMirrored
      case (270, false): exifOrientation = .left
      case (270, true): exifOrientation = .leftMirrored
      case (_, true): exifOrientation = .upMirrored
      default: exifOrientation = .up
      }
      if exifOrientation != .up {
        ciImage = ciImage.oriented(exifOrientation)
      }

      let extent = ciImage.extent
      let w = Int(extent.width.rounded())
      let h = Int(extent.height.rounded())
      guard w > 0, h > 0 else { return nil }

      let rowBytes = w * 4
      let pixelByteCount = rowBytes * h
      var out = Data(count: 16 + pixelByteCount)
      let colorSpace = CGColorSpaceCreateDeviceRGB()

      out.withUnsafeMutableBytes { rawPtr in
        guard let base = rawPtr.baseAddress else { return }
        var hdr: [Int32] = [Int32(w), Int32(h), 0, 0]
        memcpy(base, &hdr, 16)
        ciContext.render(
          ciImage,
          toBitmap: base.advanced(by: 16),
          rowBytes: rowBytes,
          bounds: extent,
          format: .RGBA8,
          colorSpace: colorSpace
        )
      }
      return out
    }

    View(NbLutPreviewView.self) {
      Prop("lutBase64") { (view: NbLutPreviewView, value: String?) in
        view.propLutBase64 = value
      }

      Prop("lutSize") { (view: NbLutPreviewView, value: Int) in
        view.propLutSize = value
      }

      Prop("lutIntensity") { (view: NbLutPreviewView, value: Double) in
        view.propLutIntensity = Float(value)
      }

      Prop("warmth") { (view: NbLutPreviewView, value: Double) in
        view.propWarmth = Float(value)
      }

      Prop("contrast") { (view: NbLutPreviewView, value: Double) in
        view.propContrast = Float(value)
      }

      Prop("exposureTrim") { (view: NbLutPreviewView, value: Double) in
        view.propExposureTrim = Float(value)
      }

      Prop("apertureBlur") { (view: NbLutPreviewView, value: Double) in
        view.propApertureBlur = Float(value)
      }

      Prop("vignetteStrength") { (view: NbLutPreviewView, value: Double) in
        view.propVignetteStrength = Float(value)
      }

      Prop("grainAmount") { (view: NbLutPreviewView, value: Double) in
        view.propGrainAmount = Float(value)
      }

      Prop("bloomAmount") { (view: NbLutPreviewView, value: Double) in
        view.propBloomAmount = Float(value)
      }

      Prop("showPeaking") { (view: NbLutPreviewView, value: Bool) in
        view.propShowPeaking = value
      }

      Prop("showZebras") { (view: NbLutPreviewView, value: Bool) in
        view.propShowZebras = value
      }

      Prop("mirror") { (view: NbLutPreviewView, value: Bool) in
        view.propMirror = value
      }

      OnViewDidUpdateProps { (view: NbLutPreviewView) in
        view.commitUpdatedProps()
      }
    }
  }
}
