import ExpoModulesCore
import Foundation

public final class NbDoubleExposureModule: Module {
  private let engine = DoubleExposureEngine()
  private let workQueue = DispatchQueue(label: "com.unbound.notboringcamera.doubleexposure", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("NbDoubleExposure")

    AsyncFunction("processDoubleExposure") { (firstUri: String, secondUri: String, outputUri: String, paramsJson: String, promise: Promise) in
      let params = DoubleExposureParameters.parse(json: paramsJson)
      self.workQueue.async {
        do {
          let result = try self.engine.process(
            firstUri: firstUri,
            secondUri: secondUri,
            outputUri: outputUri,
            params: params,
            maxLongEdge: nil
          )
          promise.resolve([
            "uri": result.uri,
            "width": result.width,
            "height": result.height,
            "durationMs": result.durationMs
          ])
        } catch {
          promise.reject("ERR_DOUBLE_EXPOSURE", error.localizedDescription)
        }
      }
    }

    AsyncFunction("renderPreview") { (firstUri: String, secondUri: String, outputUri: String, paramsJson: String, promise: Promise) in
      let params = DoubleExposureParameters.parse(json: paramsJson)
      self.workQueue.async {
        do {
          let result = try self.engine.process(
            firstUri: firstUri,
            secondUri: secondUri,
            outputUri: outputUri,
            params: params,
            maxLongEdge: 960.0
          )
          promise.resolve([
            "uri": result.uri,
            "width": result.width,
            "height": result.height,
            "durationMs": result.durationMs
          ])
        } catch {
          promise.reject("ERR_DOUBLE_EXPOSURE_PREVIEW", error.localizedDescription)
        }
      }
    }

    AsyncFunction("computeAutoAlignment") { (firstUri: String, secondUri: String, promise: Promise) in
      self.workQueue.async {
        do {
          let offset = try self.engine.computeAutoAlignment(firstUri: firstUri, secondUri: secondUri)
          promise.resolve([
            "offsetX": offset.dx,
            "offsetY": offset.dy
          ])
        } catch {
          promise.reject("ERR_AUTO_ALIGN", error.localizedDescription)
        }
      }
    }

    Function("cancelProcessing") {
      self.engine.cancel()
    }
  }
}
