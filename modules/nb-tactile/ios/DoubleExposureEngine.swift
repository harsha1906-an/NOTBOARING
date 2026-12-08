import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import Metal
import UniformTypeIdentifiers
import Vision

// MARK: - 16-bit Extended Linear Metal Compute Shaders

internal let kDoubleExposureMetalSource = """
#include <metal_stdlib>
using namespace metal;

constexpr sampler kDEEdgeSampler(coord::normalized, filter::linear, address::clamp_to_edge);

struct DEParams {
  float outWidth;
  float outHeight;
  float s1Width;
  float s1Height;
  int blendMode;
  float exp1Mult;
  float exp2Mult;
  float masterMult;
  int filmProfile;
  float highlightCompression;
  float shadowDensity;
  float midtoneContrast;
  float blackPoint;
  float whitePoint;
  int tonalMaskMode;
  float tonalMaskStrength;
  float grainAmount;
  float grainSize;
  float grainSeed;
  float halationAmount;
  float offsetX;
  float offsetY;
  float scale;
  float rotationRad;
};

inline float deLumaLin(float3 c) {
  return dot(c, float3(0.2126f, 0.7152f, 0.0722f));
}

inline float deHash12(float2 p) {
  float3 p3 = fract(float3(p.xyx) * 0.1031f);
  p3 += dot(p3, p3.yzx + 33.33f);
  return fract((p3.x + p3.y) * p3.z);
}

inline float3 applyExposureComposite(float3 l1, float3 l2, float w1, float w2, int blendMode) {
  float3 a = l1 * w1;
  float3 b = l2 * w2;
  if (blendMode <= 1) {
    // 0 = analog_film, 1 = additive (unclipped linear photon accumulation)
    return a + b;
  }
  if (blendMode == 2) {
    // 2 = screen (with soft HDR overflow retention)
    float3 sa = clamp(a, 0.0f, 1.0f);
    float3 sb = clamp(b, 0.0f, 1.0f);
    float3 ov = max(float3(0.0f), a - 1.0f) + max(float3(0.0f), b - 1.0f);
    return sa + sb - sa * sb + ov * 0.35f;
  }
  if (blendMode == 3) {
    return max(a, b);
  }
  if (blendMode == 4) {
    return a * b;
  }
  if (blendMode == 5) {
    float3 ca = clamp(a, 0.0f, 1.5f);
    float3 cb = clamp(b, 0.0f, 1.0f);
    return (1.0f - 2.0f * cb) * ca * ca + 2.0f * cb * ca;
  }
  // 6 = overlay
  float3 lo = 2.0f * a * b;
  float3 hi = 1.0f - 2.0f * (1.0f - clamp(a, 0.0f, 1.0f)) * (1.0f - clamp(b, 0.0f, 1.0f));
  return float3(
    a.r < 0.5f ? lo.r : hi.r,
    a.g < 0.5f ? lo.g : hi.g,
    a.b < 0.5f ? lo.b : hi.b
  );
}

kernel void nbDoubleExposureAccumulate(
  texture2d<float, access::sample> src1Tex [[texture(0)]],
  texture2d<float, access::sample> src2Tex [[texture(1)]],
  texture2d<float, access::write> linearOutTex [[texture(2)]],
  texture2d<float, access::write> highlightOutTex [[texture(3)]],
  constant DEParams &p [[buffer(0)]],
  uint2 gid [[thread_position_in_grid]]
) {
  if (gid.x >= uint(p.outWidth) || gid.y >= uint(p.outHeight)) {
    return;
  }
  float2 outXY = float2(float(gid.x) + 0.5f, float(gid.y) + 0.5f);
  float2 uv2 = outXY / float2(max(p.outWidth, 1.0f), max(p.outHeight, 1.0f));
  float3 l2 = max(float3(0.0f), src2Tex.sample(kDEEdgeSampler, uv2).rgb) * p.exp2Mult;

  // Aspect-cover + user alignment (offset, scale, rotation around center)
  float2 center = float2(p.outWidth * 0.5f, p.outHeight * 0.5f);
  float2 rel = outXY - center - float2(p.offsetX * p.outWidth, p.offsetY * p.outHeight);
  float c = cos(-p.rotationRad);
  float s = sin(-p.rotationRad);
  float2 rot = float2(rel.x * c - rel.y * s, rel.x * s + rel.y * c);
  float2 regOut = rot / max(p.scale, 0.25f) + center;

  float outAsp = p.outWidth / max(p.outHeight, 1.0f);
  float s1Asp = p.s1Width / max(p.s1Height, 1.0f);
  float fitScale = outAsp > s1Asp
    ? (p.s1Width / max(p.outWidth, 1.0f))
    : (p.s1Height / max(p.outHeight, 1.0f));
  float2 s1Center = float2(p.s1Width * 0.5f, p.s1Height * 0.5f);
  float2 p1 = (regOut - center) * fitScale + s1Center;
  float2 uv1 = p1 / float2(max(p.s1Width, 1.0f), max(p.s1Height, 1.0f));

  float valid1 = (uv1.x >= 0.0f && uv1.y >= 0.0f && uv1.x <= 1.0f && uv1.y <= 1.0f) ? 1.0f : 0.0f;
  float3 l1 = valid1 > 0.5f
    ? max(float3(0.0f), src1Tex.sample(kDEEdgeSampler, clamp(uv1, 0.0f, 1.0f)).rgb) * p.exp1Mult
    : float3(0.0f);

  float w1 = 1.0f;
  float w2 = 1.0f;
  float maskAmt = clamp(p.tonalMaskStrength, 0.0f, 1.0f) * valid1;
  if (p.tonalMaskMode > 0 && maskAmt > 0.001f) {
    float y1 = deLumaLin(l1);
    float y2 = deLumaLin(l2);
    if (p.tonalMaskMode == 1) {
      float relL = clamp((y1 - y2) * 0.85f, -0.5f, 0.5f);
      w1 = 1.0f + maskAmt * 0.25f * relL;
      w2 = 1.0f - maskAmt * 0.25f * relL;
    } else if (p.tonalMaskMode == 2) {
      float hi1 = smoothstep(0.18f, 0.85f, y1);
      w2 = 1.0f - maskAmt * 0.68f * hi1;
      w1 = 1.0f - maskAmt * 0.18f * (1.0f - hi1);
    } else {
      float shad1 = 1.0f - smoothstep(0.03f, 0.55f, y1);
      w2 = 1.0f - maskAmt * 0.55f * (1.0f - shad1);
      w1 = 1.0f + maskAmt * 0.12f * (1.0f - shad1);
    }
  }
  w1 *= valid1;

  float3 combined = applyExposureComposite(l1, l2, w1, w2, p.blendMode);
  linearOutTex.write(float4(combined, 1.0f), gid);

  float hl = deLumaLin(combined);
  float hiMask = smoothstep(0.65f, 1.9f, hl);
  float3 hiOnly = combined * hiMask;
  highlightOutTex.write(float4(hiOnly, 1.0f), gid);
}

kernel void nbDoubleExposureFilmFinish(
  texture2d<float, access::read> linearInTex [[texture(0)]],
  texture2d<float, access::sample> halationBlurTex [[texture(1)]],
  texture2d<float, access::write> outTex [[texture(2)]],
  constant DEParams &p [[buffer(0)]],
  uint2 gid [[thread_position_in_grid]]
) {
  if (gid.x >= uint(p.outWidth) || gid.y >= uint(p.outHeight)) {
    return;
  }
  float3 combined = linearInTex.read(gid).rgb;

  if (p.halationAmount > 0.005f) {
    float2 uv = (float2(gid) + 0.5f) / float2(max(p.outWidth, 1.0f), max(p.outHeight, 1.0f));
    float3 glow = max(float3(0.0f), halationBlurTex.sample(kDEEdgeSampler, uv).rgb);
    combined += glow * float3(1.0f, 0.40f, 0.14f) * (clamp(p.halationAmount, 0.0f, 1.0f) * 0.42f);
  }

  float comp = clamp(p.highlightCompression, 0.0f, 1.0f);
  float toeAmt = clamp(p.shadowDensity, 0.0f, 1.0f);
  float bp = clamp(p.blackPoint, 0.0f, 0.15f);
  float wp = clamp(p.whitePoint, 0.75f, 1.35f);
  float shoulderK = 0.25f + comp * 1.45f;
  float gammaPow = 1.0f + clamp(p.midtoneContrast, -0.5f, 0.8f) * 0.55f;

  float3 x = max(float3(0.0f), combined * p.masterMult);
  if (toeAmt > 0.001f) {
    x = (x * x) / (x + toeAmt * 0.06f + 1e-5f);
  }
  x = max(float3(0.0f), x - bp);
  float3 knee = (x * (1.0f + 0.18f * (1.0f - comp))) / (1.0f + x * shoulderK);
  float3 norm = clamp(knee / wp, 0.0f, 1.0f);

  if (abs(p.midtoneContrast) > 0.001f) {
    float pv = 0.18f;
    norm = float3(
      norm.r <= pv ? pv * pow(max(0.0f, norm.r / pv), gammaPow) : 1.0f - (1.0f - pv) * pow(max(0.0f, (1.0f - norm.r) / (1.0f - pv)), gammaPow),
      norm.g <= pv ? pv * pow(max(0.0f, norm.g / pv), gammaPow) : 1.0f - (1.0f - pv) * pow(max(0.0f, (1.0f - norm.g) / (1.0f - pv)), gammaPow),
      norm.b <= pv ? pv * pow(max(0.0f, norm.b / pv), gammaPow) : 1.0f - (1.0f - pv) * pow(max(0.0f, (1.0f - norm.b) / (1.0f - pv)), gammaPow)
    );
  }

  if (p.filmProfile == 3) {
    float lum = deLumaLin(norm);
    norm = float3(lum, lum * 0.995f, lum * 0.985f);
  } else if (p.filmProfile == 2) {
    float lum = deLumaLin(norm);
    float shad = 1.0f - smoothstep(0.02f, 0.38f, lum);
    norm = clamp(norm * float3(0.97f + 0.05f * (1.0f - shad), 1.0f + 0.015f * shad, 1.02f + 0.06f * shad), 0.0f, 1.0f);
  } else if (p.filmProfile == 1) {
    float lum = deLumaLin(norm);
    float hi = smoothstep(0.35f, 0.95f, lum);
    norm = clamp(norm * float3(1.03f + 0.04f * hi, 1.005f, 0.95f - 0.03f * hi), 0.0f, 1.0f);
  }

  if (p.grainAmount > 0.001f) {
    float gStep = max(1.0f, p.outWidth / (1200.0f / max(p.grainSize, 0.4f)));
    float2 gCoord = floor(float2(gid) / gStep);
    float lum = deLumaLin(norm);
    float midW = 0.28f + 2.4f * lum * (1.0f - lum);
    float n = deHash12(gCoord + float2(p.grainSeed * 19.3f, p.grainSeed * 47.1f)) - 0.5f;
    norm = clamp(norm + n * clamp(p.grainAmount, 0.0f, 1.0f) * 0.095f * midW, 0.0f, 1.0f);
  }

  outTex.write(float4(norm, 1.0f), gid);
}
"""

private struct DEKernelParams {
  var outWidth: Float
  var outHeight: Float
  var s1Width: Float
  var s1Height: Float
  var blendMode: Int32
  var exp1Mult: Float
  var exp2Mult: Float
  var masterMult: Float
  var filmProfile: Int32
  var highlightCompression: Float
  var shadowDensity: Float
  var midtoneContrast: Float
  var blackPoint: Float
  var whitePoint: Float
  var tonalMaskMode: Int32
  var tonalMaskStrength: Float
  var grainAmount: Float
  var grainSize: Float
  var grainSeed: Float
  var halationAmount: Float
  var offsetX: Float
  var offsetY: Float
  var scale: Float
  var rotationRad: Float
}

// MARK: - Modular Processing Components

internal final class ImageInputProcessor {
  private func parseFileUrl(_ uri: String) -> URL {
    if uri.hasPrefix("file://") {
      return URL(string: uri) ?? URL(fileURLWithPath: String(uri.dropFirst(7)))
    }
    return URL(fileURLWithPath: uri)
  }

  func loadOrientedImage(uri: String) throws -> CIImage {
    let url = parseFileUrl(uri)
    guard let img = CIImage(contentsOf: url, options: [.applyOrientationProperty: true]) else {
      throw NSError(domain: "DoubleExposure", code: 101, userInfo: [NSLocalizedDescriptionKey: "Failed to load input image at \(uri)"])
    }
    return img.transformed(by: CGAffineTransform(translationX: -img.extent.origin.x, y: -img.extent.origin.y))
  }

  func resizeForProxy(_ image: CIImage, maxLongEdge: CGFloat) -> CIImage {
    let w = image.extent.width
    let h = image.extent.height
    let longEdge = max(w, h)
    guard longEdge > maxLongEdge, maxLongEdge > 1 else { return image }
    let scale = maxLongEdge / longEdge
    let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
    return scaled.transformed(by: CGAffineTransform(translationX: -scaled.extent.origin.x, y: -scaled.extent.origin.y))
  }
}

internal final class ColorSpaceConverter {
  let linearColorSpace: CGColorSpace
  let outputColorSpace: CGColorSpace

  init() {
    self.linearColorSpace = CGColorSpace(name: CGColorSpace.extendedLinearSRGB)
      ?? CGColorSpaceCreateDeviceRGB()
    self.outputColorSpace = CGColorSpace(name: CGColorSpace.displayP3)
      ?? CGColorSpace(name: CGColorSpace.sRGB)
      ?? CGColorSpaceCreateDeviceRGB()
  }

  func makeHalfFloatTexture(device: MTLDevice, width: Int, height: Int, usage: MTLTextureUsage) -> MTLTexture? {
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba16Float,
      width: max(1, width),
      height: max(1, height),
      mipmapped: false
    )
    desc.usage = usage
    desc.storageMode = .private
    return device.makeTexture(descriptor: desc)
  }
}

internal struct ExposureNormalizer {
  static func stopMultiplier(_ ev: Double) -> Float {
    let clamped = min(4.0, max(-4.0, ev))
    return Float(pow(2.0, clamped))
  }
}

internal final class ImageRegistrationEngine {
  func computeAutoOffset(first: CIImage, second: CIImage) -> (dx: Double, dy: Double) {
    let scaler = ImageInputProcessor()
    let p1 = scaler.resizeForProxy(first, maxLongEdge: 512)
    let p2 = scaler.resizeForProxy(second, maxLongEdge: 512)
    let request = VNTranslationalImageRegistrationRequest(targetedCIImage: p1)
    let handler = VNImageRequestHandler(ciImage: p2, options: [:])
    do {
      try handler.perform([request])
      if let obs = request.results?.first {
        let tx = Double(obs.alignmentTransform.tx) / max(1.0, Double(p2.extent.width))
        let ty = -Double(obs.alignmentTransform.ty) / max(1.0, Double(p2.extent.height))
        return (min(0.45, max(-0.45, tx)), min(0.45, max(-0.45, ty)))
      }
    } catch {
      // ignore fallback to 0 offset
    }
    return (0.0, 0.0)
  }
}

internal final class HalationProcessor {
  func blurHighlights(
    highlightTex: MTLTexture,
    outBlurTex: MTLTexture,
    ciContext: CIContext,
    colorSpace: CGColorSpace,
    shortEdge: CGFloat,
    commandBuffer: MTLCommandBuffer
  ) throws {
    guard let srcCI = CIImage(mtlTexture: highlightTex, options: [.colorSpace: colorSpace]) else {
      return
    }
    let radius = max(10.0, shortEdge * 0.016)
    let clamped = srcCI.clampedToExtent()
    let blurred = clamped.applyingGaussianBlur(sigma: radius).cropped(to: srcCI.extent)
    let dest = CIRenderDestination(mtlTexture: outBlurTex, commandBuffer: commandBuffer)
    dest.isFlipped = false
    dest.colorSpace = colorSpace
    dest.alphaMode = .premultiplied
    _ = try ciContext.startTask(toRender: blurred, from: srcCI.extent, to: dest, at: .zero)
  }
}

internal final class OutputColorConverter {
  func wrapLinearTexture(_ tex: MTLTexture, colorSpace: CGColorSpace) -> CIImage? {
    guard let raw = CIImage(mtlTexture: tex, options: [.colorSpace: colorSpace]) else {
      return nil
    }
    // Input textures were rendered with CIRenderDestination.isFlipped = true (row 0 = top).
    // CIImage(mtlTexture:) treats row 0 as Core Image y=0 (bottom), so flip vertically back upright.
    return raw.oriented(.downMirrored)
  }
}

internal final class ImageExporter {
  func exportJpeg(image: CIImage, ciContext: CIContext, outputColorSpace: CGColorSpace, toUri: String) throws {
    let url: URL
    if toUri.hasPrefix("file://") {
      url = URL(string: toUri) ?? URL(fileURLWithPath: String(toUri.dropFirst(7)))
    } else {
      url = URL(fileURLWithPath: toUri)
    }
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try ciContext.writeJPEGRepresentation(
      of: image,
      to: url,
      colorSpace: outputColorSpace,
      options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.95]
    )
  }
}

// MARK: - Unified Orchestrator

public final class DoubleExposureEngine {
  private let inputProcessor = ImageInputProcessor()
  private let colorConverter = ColorSpaceConverter()
  private let registrationEngine = ImageRegistrationEngine()
  private let halationProcessor = HalationProcessor()
  private let outputConverter = OutputColorConverter()
  private let exporter = ImageExporter()

  private let cancelLock = NSLock()
  private var isCancelledFlag = false

  private let mtlDevice: MTLDevice?
  private let commandQueue: MTLCommandQueue?
  private let ciContext: CIContext
  private var accumPipeline: MTLComputePipelineState?
  private var finishPipeline: MTLComputePipelineState?

  public init() {
    let dev = MTLCreateSystemDefaultDevice()
    self.mtlDevice = dev
    self.commandQueue = dev?.makeCommandQueue()
    if let dev = dev {
      self.ciContext = CIContext(mtlDevice: dev, options: [
        .workingFormat: CIFormat.RGBAh,
        .workingColorSpace: colorConverter.linearColorSpace,
        .useSoftwareRenderer: false
      ])
    } else {
      self.ciContext = CIContext(options: [
        .workingFormat: CIFormat.RGBAh,
        .workingColorSpace: colorConverter.linearColorSpace
      ])
    }
    buildPipelines()
  }

  private func buildPipelines() {
    guard let dev = mtlDevice else { return }
    do {
      let lib = try dev.makeLibrary(source: kDoubleExposureMetalSource, options: nil)
      if let f1 = lib.makeFunction(name: "nbDoubleExposureAccumulate") {
        accumPipeline = try dev.makeComputePipelineState(function: f1)
      }
      if let f2 = lib.makeFunction(name: "nbDoubleExposureFilmFinish") {
        finishPipeline = try dev.makeComputePipelineState(function: f2)
      }
    } catch {
      accumPipeline = nil
      finishPipeline = nil
    }
  }

  public func cancel() {
    cancelLock.lock()
    isCancelledFlag = true
    cancelLock.unlock()
  }

  private func resetCancel() {
    cancelLock.lock()
    isCancelledFlag = false
    cancelLock.unlock()
  }

  private func checkCancelled() throws {
    cancelLock.lock()
    let c = isCancelledFlag
    cancelLock.unlock()
    if c {
      throw NSError(domain: "DoubleExposure", code: 999, userInfo: [NSLocalizedDescriptionKey: "Double exposure processing cancelled"])
    }
  }

  public func computeAutoAlignment(firstUri: String, secondUri: String) throws -> (dx: Double, dy: Double) {
    let img1 = try inputProcessor.loadOrientedImage(uri: firstUri)
    let img2 = try inputProcessor.loadOrientedImage(uri: secondUri)
    return registrationEngine.computeAutoOffset(first: img1, second: img2)
  }

  public func process(
    firstUri: String,
    secondUri: String,
    outputUri: String,
    params: DoubleExposureParameters,
    maxLongEdge: CGFloat? = nil
  ) throws -> DoubleExposureOutputResult {
    let startT = CFAbsoluteTimeGetCurrent()
    resetCancel()

    guard let dev = mtlDevice,
          let queue = commandQueue,
          let accPipe = accumPipeline,
          let finPipe = finishPipeline else {
      throw NSError(domain: "DoubleExposure", code: 102, userInfo: [NSLocalizedDescriptionKey: "Metal double exposure compute pipeline unavailable"])
    }

    var img1 = try inputProcessor.loadOrientedImage(uri: firstUri)
    var img2 = try inputProcessor.loadOrientedImage(uri: secondUri)
    try checkCancelled()

    if let cap = maxLongEdge {
      img2 = inputProcessor.resizeForProxy(img2, maxLongEdge: cap)
      img1 = inputProcessor.resizeForProxy(img1, maxLongEdge: cap * 1.15)
    }

    // Clamp to hardware Metal texture limit while preserving high-res on iOS GPUs (max 16384px)
    let maxTex = 16384.0
    if max(img2.extent.width, img2.extent.height) > maxTex {
      img2 = inputProcessor.resizeForProxy(img2, maxLongEdge: maxTex)
    }
    if max(img1.extent.width, img1.extent.height) > maxTex {
      img1 = inputProcessor.resizeForProxy(img1, maxLongEdge: maxTex)
    }

    let outW = max(2, Int(img2.extent.width.rounded()))
    let outH = max(2, Int(img2.extent.height.rounded()))
    let s1W = max(2, Int(img1.extent.width.rounded()))
    let s1H = max(2, Int(img1.extent.height.rounded()))

    let rect1 = CGRect(x: 0, y: 0, width: s1W, height: s1H)
    let rect2 = CGRect(x: 0, y: 0, width: outW, height: outH)
    img1 = img1.clampedToExtent().cropped(to: rect1)
    img2 = img2.clampedToExtent().cropped(to: rect2)

    let texUsage: MTLTextureUsage = [.shaderRead, .shaderWrite, .renderTarget]
    guard let src1Tex = colorConverter.makeHalfFloatTexture(device: dev, width: s1W, height: s1H, usage: texUsage),
          let src2Tex = colorConverter.makeHalfFloatTexture(device: dev, width: outW, height: outH, usage: texUsage),
          let accumTex = colorConverter.makeHalfFloatTexture(device: dev, width: outW, height: outH, usage: texUsage),
          let hiTex = colorConverter.makeHalfFloatTexture(device: dev, width: outW, height: outH, usage: texUsage),
          let blurTex = colorConverter.makeHalfFloatTexture(device: dev, width: outW, height: outH, usage: texUsage),
          let outTex = colorConverter.makeHalfFloatTexture(device: dev, width: outW, height: outH, usage: texUsage) else {
      throw NSError(domain: "DoubleExposure", code: 103, userInfo: [NSLocalizedDescriptionKey: "Could not allocate linear RGBA16F Metal textures"])
    }

    try checkCancelled()

    guard let cmdBufPrep = queue.makeCommandBuffer() else {
      throw NSError(domain: "DoubleExposure", code: 104, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate Metal prep command buffer"])
    }

    // Pass 1: Render oriented inputs via CIRenderDestination with isFlipped = true so Metal row 0 = image top
    // and textures carry .shaderWrite as required by Core Image Metal compute pipelines.
    let dest1 = CIRenderDestination(mtlTexture: src1Tex, commandBuffer: cmdBufPrep)
    dest1.isFlipped = true
    dest1.colorSpace = colorConverter.linearColorSpace
    dest1.alphaMode = .premultiplied
    _ = try ciContext.startTask(toRender: img1, from: rect1, to: dest1, at: .zero)

    let dest2 = CIRenderDestination(mtlTexture: src2Tex, commandBuffer: cmdBufPrep)
    dest2.isFlipped = true
    dest2.colorSpace = colorConverter.linearColorSpace
    dest2.alphaMode = .premultiplied
    _ = try ciContext.startTask(toRender: img2, from: rect2, to: dest2, at: .zero)
    cmdBufPrep.commit()

    var kParams = DEKernelParams(
      outWidth: Float(outW),
      outHeight: Float(outH),
      s1Width: Float(s1W),
      s1Height: Float(s1H),
      blendMode: params.resolvedBlendMode.kernelIndex,
      exp1Mult: ExposureNormalizer.stopMultiplier(params.exposure1EV),
      exp2Mult: ExposureNormalizer.stopMultiplier(params.exposure2EV),
      masterMult: ExposureNormalizer.stopMultiplier(params.masterExposureEV),
      filmProfile: params.resolvedFilmProfile.kernelIndex,
      highlightCompression: Float(params.highlightCompression),
      shadowDensity: Float(params.shadowDensity),
      midtoneContrast: Float(params.midtoneContrast),
      blackPoint: Float(params.blackPoint),
      whitePoint: Float(params.whitePoint),
      tonalMaskMode: params.resolvedTonalMaskMode.kernelIndex,
      tonalMaskStrength: Float(params.tonalMaskStrength),
      grainAmount: Float(params.grainAmount),
      grainSize: Float(params.grainSize),
      grainSeed: Float((Int(Date().timeIntervalSince1970 * 1000) % 1000)) / 1000.0,
      halationAmount: Float(params.halationAmount),
      offsetX: Float(params.offsetX),
      offsetY: Float(params.offsetY),
      scale: Float(params.scale),
      rotationRad: Float(params.rotationDeg * Double.pi / 180.0)
    )

    let tw = min(accPipe.threadExecutionWidth, 16)
    let th = max(1, min(accPipe.maxTotalThreadsPerThreadgroup / tw, 16))
    let tgSize = MTLSize(width: tw, height: th, depth: 1)
    let gridSize = MTLSize(width: outW, height: outH, depth: 1)

    // Pass 2: Accumulate linear exposures & extract highlights
    guard let cmdBufAcc = queue.makeCommandBuffer(),
          let enc1 = cmdBufAcc.makeComputeCommandEncoder() else {
      throw NSError(domain: "DoubleExposure", code: 104, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate Metal accumulate command buffer"])
    }
    enc1.setComputePipelineState(accPipe)
    enc1.setTexture(src1Tex, index: 0)
    enc1.setTexture(src2Tex, index: 1)
    enc1.setTexture(accumTex, index: 2)
    enc1.setTexture(hiTex, index: 3)
    enc1.setBytes(&kParams, length: MemoryLayout<DEKernelParams>.stride, index: 0)
    enc1.dispatchThreads(gridSize, threadsPerThreadgroup: tgSize)
    enc1.endEncoding()
    cmdBufAcc.commit()

    // Pass 3: Optional highlight halation scatter via Core Image Gaussian blur
    var cmdBufBlur: MTLCommandBuffer?
    if params.halationAmount > 0.005 {
      guard let cbBlur = queue.makeCommandBuffer() else {
        throw NSError(domain: "DoubleExposure", code: 104, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate Metal blur command buffer"])
      }
      try halationProcessor.blurHighlights(
        highlightTex: hiTex,
        outBlurTex: blurTex,
        ciContext: ciContext,
        colorSpace: colorConverter.linearColorSpace,
        shortEdge: CGFloat(min(outW, outH)),
        commandBuffer: cbBlur
      )
      cbBlur.commit()
      cmdBufBlur = cbBlur
    }

    // Pass 4: Film response shoulder/toe, halation composite, profile & grain
    guard let cmdBufFin = queue.makeCommandBuffer(),
          let enc2 = cmdBufFin.makeComputeCommandEncoder() else {
      throw NSError(domain: "DoubleExposure", code: 104, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate Metal finish command buffer"])
    }
    enc2.setComputePipelineState(finPipe)
    enc2.setTexture(accumTex, index: 0)
    enc2.setTexture(params.halationAmount > 0.005 ? blurTex : hiTex, index: 1)
    enc2.setTexture(outTex, index: 2)
    enc2.setBytes(&kParams, length: MemoryLayout<DEKernelParams>.stride, index: 0)
    enc2.dispatchThreads(gridSize, threadsPerThreadgroup: tgSize)
    enc2.endEncoding()
    cmdBufFin.commit()
    cmdBufFin.waitUntilCompleted()

    if let err = cmdBufPrep.error ?? cmdBufAcc.error ?? cmdBufBlur?.error ?? cmdBufFin.error {
      throw err
    }
    try checkCancelled()

    guard let linearOutCI = outputConverter.wrapLinearTexture(outTex, colorSpace: colorConverter.linearColorSpace) else {
      throw NSError(domain: "DoubleExposure", code: 105, userInfo: [NSLocalizedDescriptionKey: "Failed to wrap output Metal texture"])
    }

    try exporter.exportJpeg(image: linearOutCI, ciContext: ciContext, outputColorSpace: colorConverter.outputColorSpace, toUri: outputUri)
    let elapsed = (CFAbsoluteTimeGetCurrent() - startT) * 1000.0
    return DoubleExposureOutputResult(uri: outputUri, width: outW, height: outH, durationMs: elapsed)
  }
}
