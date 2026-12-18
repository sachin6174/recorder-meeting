import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// Saves a JPEG screenshot of the recorded display at a fixed interval while a
/// recording is running.
///
/// Screenshots are taken with `SCScreenshotManager` rather than sampled from
/// the video stream, because ScreenCaptureKit stops delivering stream frames
/// while the screen is static, which would leave gaps in the series.
@available(macOS 15.0, *)
final class PeriodicScreenshotCapturer: @unchecked Sendable {
    static let defaultInterval: TimeInterval = 10
    static let jpegQuality = 0.7

    private let filter: SCContentFilter
    private let configuration: SCStreamConfiguration
    private let folderURL: URL
    private let interval: TimeInterval
    private var task: Task<Void, Never>?

    init(filter: SCContentFilter, displaySize: CGSize, folderURL: URL, interval: TimeInterval = defaultInterval) {
        self.filter = filter
        self.folderURL = folderURL
        self.interval = interval

        let configuration = SCStreamConfiguration()
        configuration.width = Int(displaySize.width)
        configuration.height = Int(displaySize.height)
        configuration.showsCursor = true
        configuration.captureResolution = .nominal
        configuration.captureDynamicRange = .SDR
        self.configuration = configuration
    }

    /// Takes the first screenshot immediately, then one every `interval` seconds.
    func start() {
        guard task == nil else { return }
        DiagnosticLog.write("Screenshots every \(Int(interval))s into \(folderURL.path)")

        task = Task.detached { [self] in
            let startDate = Date()
            var index = 0
            while !Task.isCancelled {
                await capture(elapsedSeconds: Double(index) * interval)
                index += 1

                // Schedule against the start time so slow captures do not drift the series.
                let delay = startDate.addingTimeInterval(Double(index) * interval).timeIntervalSinceNow
                if delay > 0 {
                    do {
                        try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                    } catch {
                        break
                    }
                }
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    private func capture(elapsedSeconds: TimeInterval) async {
        do {
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
            try FileManager.default.createDirectory(at: folderURL, withIntermediateDirectories: true)
            let fileURL = folderURL.appendingPathComponent(
                RecordingHelpers.screenshotFileName(elapsedSeconds: elapsedSeconds)
            )
            try Self.writeJPEG(image, to: fileURL)
        } catch {
            DiagnosticLog.write("Screenshot at \(Int(elapsedSeconds))s failed: \(error.localizedDescription)")
        }
    }

    private static func writeJPEG(_ image: CGImage, to url: URL) throws {
        guard let destination = CGImageDestinationCreateWithURL(
            url as CFURL, UTType.jpeg.identifier as CFString, 1, nil
        ) else {
            throw ScreenshotError.cannotCreateFile
        }
        let options = [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary
        CGImageDestinationAddImage(destination, image, options)
        guard CGImageDestinationFinalize(destination) else {
            throw ScreenshotError.cannotCreateFile
        }
    }

    enum ScreenshotError: LocalizedError {
        case cannotCreateFile

        var errorDescription: String? {
            "The screenshot JPEG could not be written."
        }
    }
}
