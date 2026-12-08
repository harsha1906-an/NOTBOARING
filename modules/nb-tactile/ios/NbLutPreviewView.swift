import ExpoModulesCore
import UIKit
import Metal
import CoreVideo
import QuartzCore

private struct NbMetalUniforms {
  var lutSize: Float = 17.0
  var lutIntensity: Float = 0.0
  var warmth: Float = 0.0
  var contrast: Float = 0.0
  var exposureTrim: Float = 0.0
  var apertureBlur: Float = 0.0
  var vignetteStrength: Float = 0.0
  var grainAmount: Float = 0.0
  var grainSeed: Float = 0.0
  var showPeaking: Float = 0.0
  var showZebras: Float = 0.0
  var zebraPhase: Float = 0.0
  var viewWidth: Float = 1.0
  var viewHeight: Float = 1.0
  var scaleX: Float = 1.0
  var scaleY: Float = 1.0
  var rotCW: Int32 = 0
  var flipX: Float = 0.0
  var ycbcrMode: Int32 = 0 // 0=RGBA/BGRA, 1=Full709, 2=Video709, 3=Full601, 4=Video601
  var bloomAmount: Float = 0.0
}

private final class NbMetalSurfaceView: UIView {
  override class var layerClass: AnyClass {
    CAMetalLayer.self
  }

  var metalLayer: CAMetalLayer {
    // swiftlint:disable:next force_cast
    layer as! CAMetalLayer
  }
}

public final class NbLutPreviewView: ExpoView {
  private let surfaceView = NbMetalSurfaceView()
  private let renderQueue = DispatchQueue(label: "nb.preview.metal", qos: .userInteractive)
  private let renderQueueKey = DispatchSpecificKey<Void>()
  private var wakeSource: DispatchSourceUserDataAdd?
  private var frameFlushCounter: UInt64 = 0

  private var device: MTLDevice?
  private var commandQueue: MTLCommandQueue?
  private var pipelineState: MTLRenderPipelineState?
  private var textureCache: CVMetalTextureCache?
  private var dummyTex2D: MTLTexture?
  private var fallbackLutTex3D: MTLTexture?
  private var activeLutTex3D: MTLTexture?

  private var stateLock = os_unfair_lock_s()
  private var uniforms = NbMetalUniforms()
  private var mirrorProp: Bool = false
  private var drawableWidthPx: Int = 1
  private var drawableHeightPx: Int = 1
  private var isAppActive: Bool = true
  private var isAttachedToWindow: Bool = false
  private var uniformsDirty: Bool = false
  private var pendingLutData: Data?
  private var pendingLutSize: Int = 17
  private var lastSeq: UInt64 = 0
  private var wakeToken: UInt64 = 0

  // Pending View Prop staging fields (updated on main thread, committed in OnViewDidUpdateProps)
  var propLutBase64: String?
  var propLutSize: Int = 17
  var propLutIntensity: Float = 0.0
  var propWarmth: Float = 0.0
  var propContrast: Float = 0.0
  var propExposureTrim: Float = 0.0
  var propApertureBlur: Float = 0.0
  var propVignetteStrength: Float = 0.0
  var propGrainAmount: Float = 0.0
  var propBloomAmount: Float = 0.0
  var propShowPeaking: Bool = false
  var propShowZebras: Bool = false
  var propMirror: Bool = false
  private var appliedLutBase64: String?
  private var appliedLutSize: Int = 0

  // Keep latest pixel buffer reference on render queue so prop adjustments (LUT slider / exposure)
  // re-render cleanly even if camera framerate is low or paused briefly.
  private var cachedPixelBuffer: CVPixelBuffer?
  private var cachedRotCW: Int32 = 0
  private var cachedMirrored: Bool = false

  private var activeObserver: NSObjectProtocol?
  private var resignObserver: NSObjectProtocol?
  private var backgroundObserver: NSObjectProtocol?

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    renderQueue.setSpecific(key: renderQueueKey, value: ())
    clipsToBounds = true
    isOpaque = true
    backgroundColor = UIColor.black

    surfaceView.frame = bounds
    surfaceView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    surfaceView.isUserInteractionEnabled = false
    addSubview(surfaceView)

    setupMetal()
    setupLifecycleObservers()
    setupRenderWakeSource()
  }

  deinit {
    NbUnregisterFrameWakeBlock(wakeToken)
    wakeToken = 0
    if let activeObserver {
      NotificationCenter.default.removeObserver(activeObserver)
    }
    if let resignObserver {
      NotificationCenter.default.removeObserver(resignObserver)
    }
    if let backgroundObserver {
      NotificationCenter.default.removeObserver(backgroundObserver)
    }
    wakeSource?.cancel()
    wakeSource = nil
    let cleanup = {
      self.cachedPixelBuffer = nil
      if let textureCache = self.textureCache {
        CVMetalTextureCacheFlush(textureCache, 0)
      }
    }
    if DispatchQueue.getSpecific(key: renderQueueKey) != nil {
      cleanup()
    } else {
      renderQueue.sync(execute: cleanup)
    }
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    let attached = window != nil
    os_unfair_lock_lock(&stateLock)
    isAttachedToWindow = attached
    os_unfair_lock_unlock(&stateLock)

    if attached {
      updateDrawableSize()
      let source = wakeSource
      NbUnregisterFrameWakeBlock(wakeToken)
      wakeToken = NbRegisterFrameWakeBlock {
        source?.add(data: 1)
      }
      source?.add(data: 1)
    } else {
      NbUnregisterFrameWakeBlock(wakeToken)
      wakeToken = 0
      renderQueue.async { [weak self] in
        self?.cachedPixelBuffer = nil
        if let cache = self?.textureCache {
          CVMetalTextureCacheFlush(cache, 0)
        }
      }
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    surfaceView.frame = bounds
    updateDrawableSize()
  }

  private func updateDrawableSize() {
    let scale = window?.screen.scale ?? UIScreen.main.scale
    let w = max(1, Int((bounds.width * scale).rounded()))
    let h = max(1, Int((bounds.height * scale).rounded()))
    surfaceView.contentScaleFactor = scale
    surfaceView.metalLayer.contentsScale = scale
    surfaceView.metalLayer.drawableSize = CGSize(width: w, height: h)

    os_unfair_lock_lock(&stateLock)
    drawableWidthPx = w
    drawableHeightPx = h
    uniforms.viewWidth = Float(w)
    uniforms.viewHeight = Float(h)
    uniformsDirty = true
    os_unfair_lock_unlock(&stateLock)

    wakeSource?.add(data: 1)
  }

  private func setupLifecycleObservers() {
    activeObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      os_unfair_lock_lock(&self.stateLock)
      self.isAppActive = true
      self.uniformsDirty = true
      os_unfair_lock_unlock(&self.stateLock)
      self.wakeSource?.add(data: 1)
    }

    resignObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.willResignActiveNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      os_unfair_lock_lock(&self.stateLock)
      self.isAppActive = false
      os_unfair_lock_unlock(&self.stateLock)
      self.renderQueue.async {
        self.cachedPixelBuffer = nil
        if let cache = self.textureCache {
          CVMetalTextureCacheFlush(cache, 0)
        }
      }
    }

    backgroundObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didEnterBackgroundNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      os_unfair_lock_lock(&self.stateLock)
      self.isAppActive = false
      os_unfair_lock_unlock(&self.stateLock)
      NbClearLatestPixelBuffer()
      self.renderQueue.async {
        self.cachedPixelBuffer = nil
        if let cache = self.textureCache {
          CVMetalTextureCacheFlush(cache, 0)
        }
      }
    }
  }

  private func setupMetal() {
    guard let mtlDevice = MTLCreateSystemDefaultDevice(),
          let queue = mtlDevice.makeCommandQueue() else {
      return
    }
    device = mtlDevice
    commandQueue = queue

    let metalLayer = surfaceView.metalLayer
    metalLayer.device = mtlDevice
    metalLayer.pixelFormat = .bgra8Unorm
    metalLayer.framebufferOnly = true
    metalLayer.presentsWithTransaction = false

    var cache: CVMetalTextureCache?
    CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, mtlDevice, nil, &cache)
    textureCache = cache

    // 1x1 dummy 2D texture so tex1 binding is always valid even for BGRA frames
    let dummyDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rg8Unorm,
      width: 1,
      height: 1,
      mipmapped: false
    )
    dummyDesc.usage = .shaderRead
    if let dTex = mtlDevice.makeTexture(descriptor: dummyDesc) {
      var zero: [UInt8] = [128, 128]
      dTex.replace(
        region: MTLRegionMake2D(0, 0, 1, 1),
        mipmapLevel: 0,
        withBytes: &zero,
        bytesPerRow: 2
      )
      dummyTex2D = dTex
    }

    // 2x2x2 identity 3D LUT fallback
    fallbackLutTex3D = createIdentityLut3D(device: mtlDevice)
    activeLutTex3D = fallbackLutTex3D

    do {
      let lib = try mtlDevice.makeLibrary(source: Self.metalShaderSource, options: nil)
      let desc = MTLRenderPipelineDescriptor()
      desc.vertexFunction = lib.makeFunction(name: "nbVertex")
      desc.fragmentFunction = lib.makeFunction(name: "nbFragment")
      desc.colorAttachments[0].pixelFormat = .bgra8Unorm
      pipelineState = try mtlDevice.makeRenderPipelineState(descriptor: desc)
    } catch {
      NSLog("[NbLutPreviewView] Metal shader compile failed: %@", String(describing: error))
    }
  }

  private func createIdentityLut3D(device: MTLDevice) -> MTLTexture? {
    let n = 2
    var bytes = [UInt8](repeating: 255, count: n * n * n * 4)
    for b in 0..<n {
      for g in 0..<n {
        for r in 0..<n {
          let idx = ((b * n + g) * n + r) * 4
          bytes[idx] = UInt8(r * 255)
          bytes[idx + 1] = UInt8(g * 255)
          bytes[idx + 2] = UInt8(b * 255)
          bytes[idx + 3] = 255
        }
      }
    }
    let desc = MTLTextureDescriptor()
    desc.textureType = .type3D
    desc.pixelFormat = .rgba8Unorm
    desc.width = n
    desc.height = n
    desc.depth = n
    desc.usage = .shaderRead
    guard let tex = device.makeTexture(descriptor: desc) else { return nil }
    tex.replace(
      region: MTLRegionMake3D(0, 0, 0, n, n, n),
      mipmapLevel: 0,
      slice: 0,
      withBytes: bytes,
      bytesPerRow: n * 4,
      bytesPerImage: n * n * 4
    )
    return tex
  }

  private func setupRenderWakeSource() {
    let src = DispatchSource.makeUserDataAddSource(queue: renderQueue)
    src.setEventHandler { [weak self] in
      self?.renderLatestFrameOnMetalQueue()
    }
    wakeSource = src
    src.resume()
  }

  // MARK: - Prop Setters

  func commitUpdatedProps() {
    if propLutBase64 != appliedLutBase64 || propLutSize != appliedLutSize {
      appliedLutBase64 = propLutBase64
      appliedLutSize = propLutSize
      setLutStrip(base64: propLutBase64, size: propLutSize)
    }
    setOpticalProps(
      lutIntensity: propLutIntensity,
      warmth: propWarmth,
      contrast: propContrast,
      exposureTrim: propExposureTrim,
      apertureBlur: propApertureBlur,
      vignetteStrength: propVignetteStrength,
      grainAmount: propGrainAmount,
      bloomAmount: propBloomAmount,
      showPeaking: propShowPeaking,
      showZebras: propShowZebras,
      mirror: propMirror
    )
  }

  func setLutStrip(base64: String?, size: Int) {
    let lutN = max(2, min(65, size))
    guard let base64, !base64.isEmpty, let decoded = Data(base64Encoded: base64) else {
      return
    }
    let expectedLen = lutN * lutN * lutN * 4
    guard decoded.count >= expectedLen else { return }

    // Repack 2D horizontal strip [y = g, x = b * n + r] into contiguous 3D slices [b][g][r]
    var volume = Data(count: expectedLen)
    let rowBytes = lutN * 4
    let stripStride = lutN * rowBytes
    let sliceStride = lutN * rowBytes
    decoded.withUnsafeBytes { srcRaw in
      volume.withUnsafeMutableBytes { dstRaw in
        guard let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
              let dst = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
        for b in 0..<lutN {
          for g in 0..<lutN {
            let srcOffset = g * stripStride + b * rowBytes
            let dstOffset = b * sliceStride + g * rowBytes
            memcpy(dst.advanced(by: dstOffset), src.advanced(by: srcOffset), rowBytes)
          }
        }
      }
    }

    os_unfair_lock_lock(&stateLock)
    pendingLutData = volume
    pendingLutSize = lutN
    uniforms.lutSize = Float(lutN)
    uniformsDirty = true
    os_unfair_lock_unlock(&stateLock)
    wakeSource?.add(data: 1)
  }

  func setOpticalProps(
    lutIntensity: Float,
    warmth: Float,
    contrast: Float,
    exposureTrim: Float,
    apertureBlur: Float,
    vignetteStrength: Float,
    grainAmount: Float,
    bloomAmount: Float,
    showPeaking: Bool,
    showZebras: Bool,
    mirror: Bool
  ) {
    os_unfair_lock_lock(&stateLock)
    uniforms.lutIntensity = lutIntensity
    uniforms.warmth = warmth
    uniforms.contrast = contrast
    uniforms.exposureTrim = exposureTrim
    uniforms.apertureBlur = apertureBlur
    uniforms.vignetteStrength = vignetteStrength
    uniforms.grainAmount = grainAmount
    uniforms.bloomAmount = bloomAmount
    uniforms.showPeaking = showPeaking ? 1.0 : 0.0
    uniforms.showZebras = showZebras ? 1.0 : 0.0
    mirrorProp = mirror
    uniformsDirty = true
    os_unfair_lock_unlock(&stateLock)
    wakeSource?.add(data: 1)
  }

  // MARK: - Render Loop (renderQueue only)

  private func uploadPendingLutIfNeeded(device: MTLDevice) {
    os_unfair_lock_lock(&stateLock)
    let data = pendingLutData
    let n = pendingLutSize
    pendingLutData = nil
    os_unfair_lock_unlock(&stateLock)

    guard let data else { return }
    let desc = MTLTextureDescriptor()
    desc.textureType = .type3D
    desc.pixelFormat = .rgba8Unorm
    desc.width = n
    desc.height = n
    desc.depth = n
    desc.usage = .shaderRead

    guard let tex = device.makeTexture(descriptor: desc) else { return }
    data.withUnsafeBytes { ptr in
      guard let base = ptr.baseAddress else { return }
      tex.replace(
        region: MTLRegionMake3D(0, 0, 0, n, n, n),
        mipmapLevel: 0,
        slice: 0,
        withBytes: base,
        bytesPerRow: n * 4,
        bytesPerImage: n * n * 4
      )
    }
    activeLutTex3D = tex
  }

  private func ycbcrMode(for pixelBuffer: CVPixelBuffer) -> Int32 {
    let fmt = CVPixelBufferGetPixelFormatType(pixelBuffer)
    let isBGRA = (fmt == kCVPixelFormatType_32BGRA)
    if isBGRA {
      return 0
    }
    let isFullRange =
      (fmt == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange) ||
      (fmt == kCVPixelFormatType_420YpCbCr10BiPlanarFullRange)

    var isBT601 = false
    if let matrix = CVBufferCopyAttachment(pixelBuffer, kCVImageBufferYCbCrMatrixKey, nil) as? String {
      if matrix == (kCVImageBufferYCbCrMatrix_ITU_R_601_4 as String) {
        isBT601 = true
      }
    }

    if isBT601 {
      return isFullRange ? 3 : 4
    }
    return isFullRange ? 1 : 2
  }

  private func renderLatestFrameOnMetalQueue() {
    guard let device,
          let commandQueue,
          let pipelineState,
          let textureCache else {
      return
    }

    uploadPendingLutIfNeeded(device: device)

    var newRotCW: Int32 = 0
    var newMirrored: ObjCBool = false
    if let owned = NbCopyLatestPixelBuffer(&lastSeq, &newRotCW, &newMirrored) {
      cachedPixelBuffer = owned
      cachedRotCW = newRotCW
      cachedMirrored = newMirrored.boolValue
    }

    guard let pixelBuffer = cachedPixelBuffer else {
      return
    }

    frameFlushCounter &+= 1
    if (frameFlushCounter % 120) == 0 {
      CVMetalTextureCacheFlush(textureCache, 0)
    }

    os_unfair_lock_lock(&stateLock)
    let canRender = isAppActive && isAttachedToWindow && drawableWidthPx > 0 && drawableHeightPx > 0
    var localUniforms = uniforms
    let localMirrorProp = mirrorProp
    let vW = Float(drawableWidthPx)
    let vH = Float(drawableHeightPx)
    uniforms.grainSeed = fmodf(uniforms.grainSeed + 1.0, 997.0)
    uniforms.zebraPhase = fmodf(uniforms.zebraPhase + 1.25, 14.0)
    uniformsDirty = false
    os_unfair_lock_unlock(&stateLock)

    guard canRender else { return }

    let fmt = CVPixelBufferGetPixelFormatType(pixelBuffer)
    let mode = ycbcrMode(for: pixelBuffer)
    let isBGRA = (mode == 0)

    let texW = CVPixelBufferGetWidth(pixelBuffer)
    let texH = CVPixelBufferGetHeight(pixelBuffer)
    guard texW > 0, texH > 0 else { return }

    var cvTex0: CVMetalTexture?
    var cvTex1: CVMetalTexture?
    var mtlTex0: MTLTexture?
    var mtlTex1: MTLTexture?

    if isBGRA {
      let status = CVMetalTextureCacheCreateTextureFromImage(
        kCFAllocatorDefault,
        textureCache,
        pixelBuffer,
        nil,
        .bgra8Unorm,
        texW,
        texH,
        0,
        &cvTex0
      )
      guard status == kCVReturnSuccess, let cvTex0, let t0 = CVMetalTextureGetTexture(cvTex0) else {
        return
      }
      mtlTex0 = t0
      mtlTex1 = dummyTex2D
    } else {
      let is10Bit =
        (fmt == kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange) ||
        (fmt == kCVPixelFormatType_420YpCbCr10BiPlanarFullRange)
      let yFmt: MTLPixelFormat = is10Bit ? .r16Unorm : .r8Unorm
      let uvFmt: MTLPixelFormat = is10Bit ? .rg16Unorm : .rg8Unorm

      let yW = CVPixelBufferGetWidthOfPlane(pixelBuffer, 0)
      let yH = CVPixelBufferGetHeightOfPlane(pixelBuffer, 0)
      let uvW = CVPixelBufferGetWidthOfPlane(pixelBuffer, 1)
      let uvH = CVPixelBufferGetHeightOfPlane(pixelBuffer, 1)

      let s0 = CVMetalTextureCacheCreateTextureFromImage(
        kCFAllocatorDefault, textureCache, pixelBuffer, nil, yFmt, yW, yH, 0, &cvTex0
      )
      let s1 = CVMetalTextureCacheCreateTextureFromImage(
        kCFAllocatorDefault, textureCache, pixelBuffer, nil, uvFmt, uvW, uvH, 1, &cvTex1
      )
      guard s0 == kCVReturnSuccess, s1 == kCVReturnSuccess,
            let cvTex0, let cvTex1,
            let t0 = CVMetalTextureGetTexture(cvTex0),
            let t1 = CVMetalTextureGetTexture(cvTex1) else {
        return
      }
      mtlTex0 = t0
      mtlTex1 = t1
    }

    guard let tex0 = mtlTex0,
          let tex1 = mtlTex1,
          let lutTex = activeLutTex3D ?? fallbackLutTex3D else {
      return
    }

    let rot = ((cachedRotCW % 360) + 360) % 360
    let orientedW = (rot == 90 || rot == 270) ? Float(texH) : Float(texW)
    let orientedH = (rot == 90 || rot == 270) ? Float(texW) : Float(texH)
    let viewAspect = vW / max(1.0, vH)
    let srcAspect = orientedW / max(1.0, orientedH)

    if viewAspect > srcAspect {
      localUniforms.scaleX = 1.0
      localUniforms.scaleY = srcAspect / viewAspect
    } else {
      localUniforms.scaleX = viewAspect / srcAspect
      localUniforms.scaleY = 1.0
    }
    localUniforms.rotCW = rot
    localUniforms.flipX = (localMirrorProp != cachedMirrored) ? 1.0 : 0.0
    localUniforms.ycbcrMode = mode

    guard let drawable = surfaceView.metalLayer.nextDrawable(),
          let commandBuffer = commandQueue.makeCommandBuffer() else {
      return
    }

    let passDesc = MTLRenderPassDescriptor()
    passDesc.colorAttachments[0].texture = drawable.texture
    passDesc.colorAttachments[0].loadAction = .dontCare
    passDesc.colorAttachments[0].storeAction = .store

    guard let encoder = commandBuffer.makeRenderCommandEncoder(descriptor: passDesc) else {
      return
    }

    encoder.setRenderPipelineState(pipelineState)
    encoder.setFragmentTexture(tex0, index: 0)
    encoder.setFragmentTexture(tex1, index: 1)
    encoder.setFragmentTexture(lutTex, index: 2)
    encoder.setFragmentBytes(&localUniforms, length: MemoryLayout<NbMetalUniforms>.stride, index: 0)
    encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
    encoder.endEncoding()

    // Retain pixelBuffer and CVMetalTexture wrappers until GPU finishes sampling
    let keepAlivePB = pixelBuffer
    let keepTex0 = cvTex0
    let keepTex1 = cvTex1
    commandBuffer.addCompletedHandler { _ in
      _ = keepAlivePB
      _ = keepTex0
      _ = keepTex1
    }

    commandBuffer.present(drawable)
    commandBuffer.commit()
  }

  private static let metalShaderSource = """
  #include <metal_stdlib>
  using namespace metal;

  struct NbUniforms {
    float lutSize;
    float lutIntensity;
    float warmth;
    float contrast;
    float exposureTrim;
    float apertureBlur;
    float vignetteStrength;
    float grainAmount;
    float grainSeed;
    float showPeaking;
    float showZebras;
    float zebraPhase;
    float viewWidth;
    float viewHeight;
    float scaleX;
    float scaleY;
    int rotCW;
    float flipX;
    int ycbcrMode;
    float bloomAmount;
  };

  struct VertexOut {
    float4 position [[position]];
    float2 screenUV;
  };

  constant float2 kNbPositions[4] = {
    float2(-1.0,  1.0),
    float2( 1.0,  1.0),
    float2(-1.0, -1.0),
    float2( 1.0, -1.0)
  };

  constant float2 kNbUvs[4] = {
    float2(0.0, 0.0),
    float2(1.0, 0.0),
    float2(0.0, 1.0),
    float2(1.0, 1.0)
  };

  constexpr sampler kNbLinearClamp(coord::normalized, address::clamp_to_edge, filter::linear);

  vertex VertexOut nbVertex(uint vid [[vertex_id]]) {
    uint idx = min(vid, 3u);
    VertexOut out;
    out.position = float4(kNbPositions[idx], 0.0, 1.0);
    out.screenUV = kNbUvs[idx];
    return out;
  }

  inline float2 screenToSourceUV(float2 screenUV, constant NbUniforms &u) {
    float vx = u.flipX > 0.5 ? (1.0 - screenUV.x) : screenUV.x;
    float vy = screenUV.y;
    float ux = (vx - 0.5) * u.scaleX + 0.5;
    float uy = (vy - 0.5) * u.scaleY + 0.5;

    float2 texUV;
    if (u.rotCW == 90) {
      texUV = float2(uy, 1.0 - ux);
    } else if (u.rotCW == 180) {
      texUV = float2(1.0 - ux, 1.0 - uy);
    } else if (u.rotCW == 270) {
      texUV = float2(1.0 - uy, ux);
    } else {
      texUV = float2(ux, uy);
    }
    return clamp(texUV, float2(0.0005), float2(0.9995));
  }

  inline float3 sampleCameraRGB(
    float2 screenUV,
    texture2d<float, access::sample> tex0,
    texture2d<float, access::sample> tex1,
    sampler smp,
    constant NbUniforms &u
  ) {
    float2 uv = screenToSourceUV(screenUV, u);
    if (u.ycbcrMode == 0) {
      return clamp(tex0.sample(smp, uv).rgb, 0.0, 1.0);
    }

    float yRaw = tex0.sample(smp, uv).r;
    float2 uvRaw = tex1.sample(smp, uv).rg;

    bool fullRange = (u.ycbcrMode == 1 || u.ycbcrMode == 3);
    bool bt601 = (u.ycbcrMode == 3 || u.ycbcrMode == 4);

    float y = fullRange ? yRaw : (yRaw - 0.0627451) * 1.1643836;
    float cb = fullRange ? (uvRaw.x - 0.5) : (uvRaw.x - 0.5019608) * 1.1383929;
    float cr = fullRange ? (uvRaw.y - 0.5) : (uvRaw.y - 0.5019608) * 1.1383929;

    float r, g, b;
    if (bt601) {
      r = y + 1.402 * cr;
      g = y - 0.344136 * cb - 0.714136 * cr;
      b = y + 1.772 * cb;
    } else {
      r = y + 1.5748 * cr;
      g = y - 0.187324 * cb - 0.468124 * cr;
      b = y + 1.8556 * cb;
    }
    return clamp(float3(r, g, b), 0.0, 1.0);
  }

  inline float lumaOf(float3 c) {
    return dot(c, float3(0.2126, 0.7152, 0.0722));
  }

  inline float hash12(float2 p) {
    float3 p3 = fract(float3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  fragment float4 nbFragment(
    VertexOut in [[stage_in]],
    texture2d<float, access::sample> tex0 [[texture(0)]],
    texture2d<float, access::sample> tex1 [[texture(1)]],
    texture3d<float, access::sample> lutTex [[texture(2)]],
    constant NbUniforms &u [[buffer(0)]]
  ) {
    float2 pxStep = float2(1.0 / max(1.0, u.viewWidth), 1.0 / max(1.0, u.viewHeight));

    float3 rgb = sampleCameraRGB(in.screenUV, tex0, tex1, kNbLinearClamp, u);

    if (u.apertureBlur > 0.01) {
      float2 cUV = in.screenUV - 0.5;
      float rDist = length(cUV);
      float edgeMask = smoothstep(0.18, 0.56, rDist) * u.apertureBlur;
      if (edgeMask > 0.01) {
        float rad = 2.5 + edgeMask * 4.5;
        float2 dx = float2(rad * pxStep.x, 0.0);
        float2 dy = float2(0.0, rad * pxStep.y);
        float3 bSum = rgb;
        bSum += sampleCameraRGB(in.screenUV + dx, tex0, tex1, kNbLinearClamp, u);
        bSum += sampleCameraRGB(in.screenUV - dx, tex0, tex1, kNbLinearClamp, u);
        bSum += sampleCameraRGB(in.screenUV + dy, tex0, tex1, kNbLinearClamp, u);
        bSum += sampleCameraRGB(in.screenUV - dy, tex0, tex1, kNbLinearClamp, u);
        rgb = mix(rgb, bSum * 0.2, edgeMask * 0.72);
      }
    }

    if (abs(u.exposureTrim) > 0.005) {
      float gain = exp2(clamp(u.exposureTrim, -2.5, 2.0));
      float3 gained = rgb * gain;
      float3 softKnee = gained / (1.0 + max(float3(0.0), gained - 0.72) * 0.48);
      rgb = clamp(softKnee, 0.0, 1.0);
    }

    if (abs(u.warmth) > 0.001) {
      rgb.r = clamp(rgb.r + u.warmth * 0.14, 0.0, 1.0);
      rgb.b = clamp(rgb.b - u.warmth * 0.14, 0.0, 1.0);
    }

    if (abs(u.contrast) > 0.001) {
      float cFactor = 1.0 + u.contrast * 0.45;
      rgb = clamp((rgb - 0.5) * cFactor + 0.5, 0.0, 1.0);
    }

    if (u.lutIntensity > 0.001) {
      float n = max(u.lutSize, 2.0);
      float3 lutCoord = (clamp(rgb, 0.0, 1.0) * (n - 1.0) + 0.5) / n;
      float3 graded = lutTex.sample(kNbLinearClamp, lutCoord).rgb;
      rgb = mix(rgb, graded, clamp(u.lutIntensity, 0.0, 1.0));
    }

    if (u.bloomAmount > 0.005) {
      float bAmt = clamp(u.bloomAmount, 0.0, 1.0);
      float minDim = max(1.0, min(u.viewWidth, u.viewHeight));
      float r1 = max(2.0, minDim * 0.011);
      float r2 = max(4.5, minDim * 0.026);
      float3 glowSum = float3(0.0);
      float totalW = 0.0;

      for (int k = 0; k < 8; k++) {
        float2 off;
        float w;
        if (k == 0) { off = float2(r1, r1) * pxStep; w = 1.0; }
        else if (k == 1) { off = float2(-r1, r1) * pxStep; w = 1.0; }
        else if (k == 2) { off = float2(r1, -r1) * pxStep; w = 1.0; }
        else if (k == 3) { off = float2(-r1, -r1) * pxStep; w = 1.0; }
        else if (k == 4) { off = float2(r2, 0.0) * pxStep; w = 0.72; }
        else if (k == 5) { off = float2(-r2, 0.0) * pxStep; w = 0.72; }
        else if (k == 6) { off = float2(0.0, r2) * pxStep; w = 0.72; }
        else { off = float2(0.0, -r2) * pxStep; w = 0.72; }

        float2 sUV = clamp(in.screenUV + off, float2(0.001), float2(0.999));
        float3 s = sampleCameraRGB(sUV, tex0, tex1, kNbLinearClamp, u);
        float sl = lumaOf(s);
        float hi = smoothstep(0.28, 0.96, sl);
        float hiPow = hi * sqrt(hi);
        glowSum += s * (hiPow * w);
        totalW += w;
      }

      float3 bloomGlow = (glowSum / max(totalW, 0.001)) * (bAmt * 1.18);
      bloomGlow *= float3(1.04, 1.0, 0.94);
      rgb = clamp(1.0 - (1.0 - rgb) * (1.0 - clamp(bloomGlow, 0.0, 0.92)), 0.0, 1.0);

      float lumAfter = lumaOf(rgb);
      float veil = bAmt * 0.11 * (1.0 - lumAfter * 0.45);
      rgb = clamp(mix(rgb, float3(0.95, 0.93, 0.91), veil), 0.0, 1.0);
    }

    if (u.vignetteStrength > 0.005) {
      float vDist = length(in.screenUV - 0.5);
      float vig = 1.0 - smoothstep(0.32, 0.78, vDist) * u.vignetteStrength;
      rgb *= vig;
    }

    if (u.grainAmount > 0.001) {
      float lum = lumaOf(rgb);
      float midWeight = 0.35 + 2.6 * lum * (1.0 - lum);
      float2 xy = in.screenUV * float2(u.viewWidth, u.viewHeight);
      float noise = hash12(xy + float2(u.grainSeed * 17.3, u.grainSeed * 43.7)) - 0.5;
      rgb = clamp(rgb + noise * u.grainAmount * 0.16 * midWeight, 0.0, 1.0);
    }

    if (u.showPeaking > 0.5) {
      float2 stepX = float2(2.0 * pxStep.x, 0.0);
      float2 stepY = float2(0.0, 2.0 * pxStep.y);
      float lL = lumaOf(sampleCameraRGB(in.screenUV - stepX, tex0, tex1, kNbLinearClamp, u));
      float lR = lumaOf(sampleCameraRGB(in.screenUV + stepX, tex0, tex1, kNbLinearClamp, u));
      float lU = lumaOf(sampleCameraRGB(in.screenUV - stepY, tex0, tex1, kNbLinearClamp, u));
      float lD = lumaOf(sampleCameraRGB(in.screenUV + stepY, tex0, tex1, kNbLinearClamp, u));
      float edge = abs(lR - lL) + abs(lD - lU);
      if (edge > 0.20) {
        float peakMix = clamp((edge - 0.20) * 3.2, 0.0, 0.92);
        rgb = mix(rgb, float3(0.15, 0.98, 0.68), peakMix);
      }
    }

    if (u.showZebras > 0.5) {
      float lumOut = lumaOf(rgb);
      if (lumOut > 0.94) {
        float2 xy = in.screenUV * float2(u.viewWidth, u.viewHeight);
        float sum = xy.x + xy.y + u.zebraPhase;
        float stripe = sum - 14.0 * floor(sum / 14.0);
        if (stripe < 5.0) {
          rgb = mix(rgb, float3(1.0, 0.28, 0.15), 0.80);
        }
      }
    }

    return float4(rgb, 1.0);
  }
  """
}
