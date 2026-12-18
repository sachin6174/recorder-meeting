import AppKit
import AVFoundation
import CoreMedia
import ScreenCaptureKit
import VideoToolbox

@available(macOS 15.0, *)
final class RecordingEngine: NSObject, SCStreamDelegate, SCStreamOutput, @unchecked Sendable {
    enum State: Equatable {
        case idle
        case starting
        case recording(URL)
        case stopping(URL)
        case failed(String)

        var isBusy: Bool {
            switch self {
            case .starting, .recording, .stopping: true
            case .idle, .failed: false
            }
        }
    }

    private(set) var state: State = .idle {
        didSet { DispatchQueue.main.async { [weak self] in self?.onStateChange?(self?.state ?? .idle) } }
    }

    var onStateChange: ((State) -> Void)?
    private var stream: SCStream?
    private var assetWriter: AVAssetWriter?
    private var videoWriterInput: AVAssetWriterInput?
    private var audioWriterInput: AVAssetWriterInput?
    private var micWriterInput: AVAssetWriterInput?
    private var activeURL: URL?
    private var isWriterStarted = false
    private let writerQueue = DispatchQueue(label: "com.sachinkumar.InterviewRecorder.writerQueue")
    private var startWatchdog: Task<Void, Never>?
    private var screenshotCapturer: PeriodicScreenshotCapturer?

    func start() async {
        guard !state.isBusy else { return }
        DiagnosticLog.write("Start requested")
        state = .starting

        do {
            let outputURL = try makeOutputURL()
            DiagnosticLog.write("Output prepared: \(outputURL.path)")
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            DiagnosticLog.write("Shareable content loaded: \(content.displays.count) display(s)")
            guard let display = preferredDisplay(from: content.displays) else {
                throw RecorderError.noDisplay
            }

            let ownBundleID = Bundle.main.bundleIdentifier
            let excludedApps = content.applications.filter { $0.bundleIdentifier == ownBundleID }
            let filter = SCContentFilter(
                display: display,
                excludingApplications: excludedApps,
                exceptingWindows: []
            )

            let configuration = SCStreamConfiguration()
            configuration.width = RecordingCompressionProfile.width
            configuration.height = RecordingCompressionProfile.height
            configuration.minimumFrameInterval = CMTime(
                value: 1,
                timescale: CMTimeScale(RecordingCompressionProfile.framesPerSecond)
            )
            configuration.queueDepth = 6
            configuration.showsCursor = true
            configuration.showMouseClicks = true
            configuration.sourceRect = CGRect(x: 0, y: 0, width: display.width, height: display.height)
            configuration.destinationRect = RecordingHelpers.aspectFit(
                source: CGSize(width: display.width, height: display.height)
            )
            configuration.captureResolution = .nominal
            configuration.captureDynamicRange = .SDR

            configuration.capturesAudio = true
            configuration.excludesCurrentProcessAudio = true
            configuration.sampleRate = RecordingCompressionProfile.audioSampleRate
            configuration.channelCount = RecordingCompressionProfile.audioChannelCount
            configuration.captureMicrophone = true

            let writer = try AVAssetWriter(outputURL: outputURL, fileType: .mp4)
            writer.shouldOptimizeForNetworkUse = true

            let videoSettings: [String: Any] = [
                AVVideoCodecKey: AVVideoCodecType.hevc,
                AVVideoWidthKey: RecordingCompressionProfile.width,
                AVVideoHeightKey: RecordingCompressionProfile.height,
                AVVideoEncoderSpecificationKey: [
                    kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder as String: true
                ],
                AVVideoCompressionPropertiesKey: [
                    kVTCompressionPropertyKey_AverageBitRate as String: RecordingCompressionProfile.videoBitRate,
                    kVTCompressionPropertyKey_ProfileLevel as String: kVTProfileLevel_HEVC_Main_AutoLevel,
                    kVTCompressionPropertyKey_ExpectedFrameRate as String: RecordingCompressionProfile.framesPerSecond,
                    kVTCompressionPropertyKey_MaxKeyFrameInterval as String:
                        RecordingCompressionProfile.framesPerSecond * RecordingCompressionProfile.keyFrameIntervalSeconds,
                    kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration as String:
                        RecordingCompressionProfile.keyFrameIntervalSeconds,
                    kVTCompressionPropertyKey_AllowFrameReordering as String: true,
                    kVTCompressionPropertyKey_RealTime as String: true
                ]
            ]
            guard writer.canApply(outputSettings: videoSettings, forMediaType: .video) else {
                throw RecorderError.unsupportedCompression
            }
            let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
            videoInput.expectsMediaDataInRealTime = true

            let systemAudioSettings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: RecordingCompressionProfile.audioSampleRate,
                AVNumberOfChannelsKey: RecordingCompressionProfile.audioChannelCount,
                AVEncoderBitRateKey: RecordingCompressionProfile.systemAudioBitRate
            ]
            let audioInput = AVAssetWriterInput(mediaType: .audio, outputSettings: systemAudioSettings)
            audioInput.expectsMediaDataInRealTime = true

            let microphoneAudioSettings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: RecordingCompressionProfile.audioSampleRate,
                AVNumberOfChannelsKey: RecordingCompressionProfile.audioChannelCount,
                AVEncoderBitRateKey: RecordingCompressionProfile.microphoneAudioBitRate
            ]
            let micInput = AVAssetWriterInput(mediaType: .audio, outputSettings: microphoneAudioSettings)
            micInput.expectsMediaDataInRealTime = true

            guard writer.canAdd(videoInput), writer.canAdd(audioInput), writer.canAdd(micInput) else {
                throw RecorderError.cannotConfigureMediaInputs
            }
            writer.add(videoInput)
            writer.add(audioInput)
            writer.add(micInput)

            DiagnosticLog.write(
                "Compression profile: \(RecordingCompressionProfile.codecName), " +
                "\(RecordingCompressionProfile.width)x\(RecordingCompressionProfile.height), " +
                "\(RecordingCompressionProfile.framesPerSecond) fps, " +
                "\(RecordingCompressionProfile.totalBitRate / 1_000) kbps total, " +
                "estimated \(Int(RecordingCompressionProfile.estimatedFileSizeMegabytes(seconds: 3_600).rounded())) MB/hour"
            )

            self.assetWriter = writer
            self.videoWriterInput = videoInput
            self.audioWriterInput = audioInput
            self.micWriterInput = micInput
            self.isWriterStarted = false
            self.activeURL = outputURL
            self.screenshotCapturer = PeriodicScreenshotCapturer(
                filter: filter,
                displaySize: CGSize(width: display.width, height: display.height),
                folderURL: RecordingHelpers.screenshotFolderURL(forVideo: outputURL)
            )

            let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
            try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: writerQueue)
            try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: writerQueue)
            try stream.addStreamOutput(self, type: .microphone, sampleHandlerQueue: writerQueue)

            self.stream = stream
            try await stream.startCapture()
            DiagnosticLog.write("SCStream startCapture returned successfully")
            scheduleStartWatchdog()
        } catch {
            DiagnosticLog.write("Start failed: \(error.localizedDescription)")
            cleanup(removeIncompleteFile: true)
            state = .failed(error.localizedDescription)
        }
    }

    func stop() async {
        guard case let .recording(url) = state, let stream else { return }
        state = .stopping(url)
        screenshotCapturer?.stop()
        screenshotCapturer = nil

        DiagnosticLog.write("Stop requested")
        var stopError: Error?
        do {
            try await stream.stopCapture()
            DiagnosticLog.write("SCStream stopCapture returned successfully")
        } catch {
            // Still finalize the file below: whatever was written stays playable.
            DiagnosticLog.write("Stop failed: \(error.localizedDescription)")
            stopError = error
        }
        self.stream = nil
        await finishWriter()
        cleanup(removeIncompleteFile: false)

        if let stopError {
            state = .failed("Could not stop cleanly: \(stopError.localizedDescription)")
        } else {
            state = .idle
        }
    }

    /// Ends any recording in progress and waits until its file is finalized, so
    /// quitting never cuts off a video that is still starting or being written.
    func stopForTermination() async {
        // Up to about 15 seconds, enough for a start to settle and a file to finalize.
        for _ in 0..<150 {
            switch state {
            case .recording:
                await stop()
            case .starting, .stopping:
                try? await Task.sleep(nanoseconds: 100_000_000)
            case .idle, .failed:
                return
            }
        }
        DiagnosticLog.write("Gave up waiting for the recording to finish before quitting")
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of outputType: SCStreamOutputType) {
        guard sampleBuffer.isValid else { return }

        writerQueue.async { [weak self] in
            guard let self, let writer = self.assetWriter else { return }

            if !self.isWriterStarted {
                guard outputType == .screen, sampleBuffer.imageBuffer != nil else { return }
                let pts = sampleBuffer.presentationTimeStamp
                guard pts.isValid && !pts.isIndefinite else { return }

                guard writer.startWriting() else {
                    let reason = writer.error?.localizedDescription ?? "unknown error"
                    DiagnosticLog.write("AVAssetWriter could not start writing: \(reason)")
                    self.assetWriter = nil
                    Task { await self.abortStart(reason: "The recording file could not be written: \(reason)") }
                    return
                }
                writer.startSession(atSourceTime: pts)
                self.isWriterStarted = true
                self.startWatchdog?.cancel()
                self.startWatchdog = nil

                DiagnosticLog.write("AVAssetWriter started session at source time \(pts.seconds)s")
                DispatchQueue.main.async { [weak self] in
                    guard let self, case .starting = self.state, let url = self.activeURL else { return }
                    self.state = .recording(url)
                    self.screenshotCapturer?.start()
                }
            }

            guard self.isWriterStarted, writer.status == .writing else { return }

            switch outputType {
            case .screen:
                if let input = self.videoWriterInput, input.isReadyForMoreMediaData, sampleBuffer.imageBuffer != nil {
                    input.append(sampleBuffer)
                }
            case .audio:
                if let input = self.audioWriterInput, input.isReadyForMoreMediaData {
                    input.append(sampleBuffer)
                }
            case .microphone:
                if let input = self.micWriterInput, input.isReadyForMoreMediaData {
                    input.append(sampleBuffer)
                }
            @unknown default:
                break
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DiagnosticLog.write("Capture stream stopped with error: \(error.localizedDescription)")
        Task { await self.handleUnexpectedStop(error) }
    }

    /// The system ended capture (display unplugged, sharing stopped from the menu
    /// bar, and so on). Finalize the file so the recording made so far is kept.
    private func handleUnexpectedStop(_ error: Error) async {
        guard case let .recording(url) = state else { return }
        state = .stopping(url)
        screenshotCapturer?.stop()
        screenshotCapturer = nil
        stream = nil
        await finishWriter()
        cleanup(removeIncompleteFile: false)
        DiagnosticLog.write("Recording kept after capture stopped: \(url.path)")
        state = .failed("Screen capture stopped: \(error.localizedDescription). The recording so far was saved.")
    }

    private func abortStart(reason: String) async {
        guard case .starting = state else { return }
        if let stream {
            try? await stream.stopCapture()
        }
        cleanup(removeIncompleteFile: true)
        state = .failed(reason)
    }

    private func finishWriter() async {
        await withCheckedContinuation { continuation in
            writerQueue.async { [weak self] in
                guard let self, let writer = self.assetWriter else {
                    continuation.resume()
                    return
                }

                self.videoWriterInput?.markAsFinished()
                self.audioWriterInput?.markAsFinished()
                self.micWriterInput?.markAsFinished()

                if writer.status == .writing {
                    writer.finishWriting {
                        if writer.status == .completed {
                            DiagnosticLog.write("AVAssetWriter finished writing")
                        } else {
                            DiagnosticLog.write(
                                "AVAssetWriter failed to finalize: \(writer.error?.localizedDescription ?? "unknown error")"
                            )
                        }
                        self.assetWriter = nil
                        self.videoWriterInput = nil
                        self.audioWriterInput = nil
                        self.micWriterInput = nil
                        continuation.resume()
                    }
                } else {
                    DiagnosticLog.write("AVAssetWriter was not writing (status: \(writer.status.rawValue))")
                    self.assetWriter = nil
                    self.videoWriterInput = nil
                    self.audioWriterInput = nil
                    self.micWriterInput = nil
                    continuation.resume()
                }
            }
        }
    }

    private func scheduleStartWatchdog() {
        startWatchdog?.cancel()
        startWatchdog = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled, let self, case .starting = self.state else { return }
            DiagnosticLog.write("Recording output did not start within five seconds")
            if let stream = self.stream {
                try? await stream.stopCapture()
            }
            self.cleanup(removeIncompleteFile: true)
            self.state = .failed("The screen stream opened, but video samples were not received within five seconds. See ~/Library/Logs/InterviewRecorder/recorder.log for details.")
        }
    }

    private func preferredDisplay(from displays: [SCDisplay]) -> SCDisplay? {
        let mainID = CGMainDisplayID()
        return displays.first(where: { $0.displayID == mainID }) ?? displays.first
    }

    private func makeOutputURL() throws -> URL {
        let rootFolder = URL(fileURLWithPath: "/Library/Application Support/screensessions", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: rootFolder, withIntermediateDirectories: true)
            // The folder can exist but belong to another user; only use it if we can write there.
            guard FileManager.default.isWritableFile(atPath: rootFolder.path) else {
                throw CocoaError(.fileWriteNoPermission)
            }
            return rootFolder.appendingPathComponent(RecordingHelpers.fileName())
        } catch {
            let userAppSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
            let fallbackFolder = userAppSupport.appendingPathComponent("screensessions", isDirectory: true)
            try FileManager.default.createDirectory(at: fallbackFolder, withIntermediateDirectories: true)
            return fallbackFolder.appendingPathComponent(RecordingHelpers.fileName())
        }
    }

    private func cleanup(removeIncompleteFile: Bool) {
        startWatchdog?.cancel()
        startWatchdog = nil
        screenshotCapturer?.stop()
        screenshotCapturer = nil
        let url = activeURL
        stream = nil
        assetWriter = nil
        videoWriterInput = nil
        audioWriterInput = nil
        micWriterInput = nil
        isWriterStarted = false
        activeURL = nil
        if removeIncompleteFile, let url {
            try? FileManager.default.removeItem(at: url)
        }
    }

    enum RecorderError: LocalizedError {
        case noDisplay
        case unsupportedCompression
        case cannotConfigureMediaInputs

        var errorDescription: String? {
            switch self {
            case .noDisplay: "No display is available to record."
            case .unsupportedCompression:
                "This Mac could not start the hardware-accelerated HEVC compressor."
            case .cannotConfigureMediaInputs:
                "The compressed video and audio tracks could not be configured."
            }
        }
    }
}
