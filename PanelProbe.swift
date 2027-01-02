import AppKit
import FluidAudio
import SwiftData
import SwiftUI
import os

// Use the app's own AppKit run loop, without opening onboarding or starting input.
@main
@MainActor
final class PanelProbe {
    nonisolated static let enabled = CommandLine.arguments.contains("--panel-probe")
    nonisolated static let counts = OSAllocatedUnfairLock(initialState: [String: Int]())

    nonisolated static func mark(_ name: String) {
        if enabled { counts.withLock { $0[name, default: 0] += 1 } }
    }

    static func main() {
        guard enabled, let part = CommandLine.arguments.last else {
            VoiceInkApp.main()
            return
        }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        AppDefaults.registerDefaults()
        Task { @MainActor in
            do {
                try await PanelProbe().run(part)
                exit(0)
            } catch {
                print("PROBE error \(type(of: error))")
                fflush(stdout)
                exit(1)
            }
        }
        app.run()
    }

    private var engine: VoiceInkEngine?
    private var ui: RecorderUIManager?
    private var target: NSWindow?
    private var model: FluidAudioModel?
    private var service: FluidAudioTranscriptionService?
    private let panels = NSHashTable<NSPanel>.weakObjects()
    private let roots = NSHashTable<NSView>.weakObjects()
    private let layers = NSHashTable<CALayer>.weakObjects()

    private func wait(_ ms: Int) async throws {
        try await Task.sleep(for: .milliseconds(ms))
    }

    // Do not hold a panel across the await or the next measurement.
    private func visiblePanel(_ part: String) {
        guard let panel = NSApp.windows.compactMap({ $0 as? NSPanel }).first(where: {
            guard $0.isVisible else { return false }
            switch part {
            case "mini": return $0 is MiniRecorderPanel
            case "notch": return $0 is NotchRecorderPanel
            case "learn": return NSStringFromClass(type(of: $0)).contains("AutoLearnSuggestionPanel")
            default: return type(of: $0) == NSPanel.self
            }
        }), let root = panel.contentView else { fail("no-visible-panel") }
        panels.add(panel)
        roots.add(root)
        if let layer = root.layer { layers.add(layer) }
        Self.mark("shown")
    }

    private func fail(_ reason: String) -> Never {
        print("PROBE error \(reason)")
        fflush(stdout)
        exit(1)
    }

    private func sample(_ label: String) async {
        let events = Self.counts.withLock { $0 }
        let detail = events.keys.sorted().map { "\($0)=\(events[$0]!)" }.joined(separator: " ")
        print("PROBE sample \(label) weakPanels=\(panels.allObjects.count) weakRoots=\(roots.allObjects.count) weakLayers=\(layers.allObjects.count) \(detail)")
        fflush(stdout)
        // Leave the main actor available to run timers and release views during heap inspection.
        let reply = await Task.detached { readLine() }.value
        guard reply == "next" else { fail("sampler-disconnected") }
    }

    private func prepare(_ part: String) async throws {
        switch part {
        case "mini", "notch":
            let store = try ModelContainer(for: Transcription.self,
                configurations: ModelConfiguration(isStoredInMemoryOnly: true))
            let whisper = WhisperModelManager(modelsDirectory: AppDirectories.downloads)
            let models = TranscriptionModelManager(whisperModelManager: whisper,
                fluidAudioModelManager: FluidAudioModelManager())
            let engine = VoiceInkEngine(modelContext: store.mainContext,
                whisperModelManager: whisper, transcriptionModelManager: models)
            let ui = RecorderUIManager()
            ui.configure(engine: engine, recorder: engine.recorder)
            engine.recorderUIManager = ui
            ui.recorderPanelStyle = part == "mini" ? .mini : .notch
            UserDefaults.standard.set(true, forKey: RecorderDisplaySettingsKeys.showLiveTranscript)
            self.engine = engine
            self.ui = ui
        case "capture":
            // Only our own window is eligible. No desktop permission or external content.
            let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 840, height: 540),
                styleMask: [.titled], backing: .buffered, defer: false)
            window.contentView = NSTextField(wrappingLabelWithString:
                String(repeating: "A sample line for text recognition. 12345\n", count: 25))
            window.orderFrontRegardless()
            target = window
            try await wait(500)
            guard await ScreenCaptureService().captureAndExtractText() != nil else {
                fail("capture-positive-control")
            }
            Self.mark("control")
        case "stream":
            guard let model = TranscriptionModelRegistry.models.first(where: {
                $0.name == "parakeet-ultra"
            }) as? FluidAudioModel else { fail("model-missing") }
            let manager = FluidAudioModelManager()
            manager.startDownload(model)
            repeat { try await wait(500) } while manager.isFluidAudioModelDownloading(model)
            guard manager.isFluidAudioModelDownloaded(model) else {
                print("PROBE skip model-download")
                fflush(stdout)
                exit(77)
            }
            self.model = model
            service = FluidAudioTranscriptionService()
        case "notify", "learn": break
        default: fail("unknown-part")
        }
    }

    private func round(_ part: String, _ index: Int) async throws {
        switch part {
        case "mini", "notch":
            guard let engine, let ui else { fail("no-engine") }
            ui.isRecorderPanelVisible = true
            engine.recordingState = .starting
            try await wait(70)
            engine.recordingState = .recording
            try await wait(110)
            for i in 1...9 {
                engine.partialTranscript += "The sample text grows on each update \(i). "
                try await wait(55)
            }
            visiblePanel(part)
            if index == 1 { await sample("shown") }
            engine.partialTranscript = ""
            engine.recordingState = .transcribing
            try await wait(285)
            engine.recordingState = .enhancing
            try await wait(320)
            engine.recordingState = .idle
            await ui.dismissRecorderPanel()
        case "notify":
            let manager = NotificationManager.shared
            let id = manager.showNotification(title: "Using input \(index)", type: .info)
            try await wait(390)
            visiblePanel(part)
            if index == 1 { await sample("shown") }
            manager.dismissNotification(ifCurrent: id)
            try await wait(260)
        case "learn":
            let controller = AutoLearnSuggestionController.shared
            controller.update([AutoLearnSuggestion(replacementText: "MacBook",
                originals: [.init(id: UUID(), text: "mac book")])])
            try await wait(420)
            visiblePanel(part)
            if index == 1 { await sample("shown") }
            controller.update([])
        case "capture":
            let task = Task { @MainActor in
                _ = await ScreenCaptureService().captureAndExtractText()
                Self.mark(Task.isCancelled ? "cancelled" : "earlyReturn")
            }
            try await wait(50)
            task.cancel()
            await task.value
        case "stream":
            guard let service, let model else { fail("no-model") }
            let provider = FluidAudioStreamingProvider(fluidAudioService: service)
            // The engine also prepares a batch fallback while streaming starts.
            let fallback = Task { try await service.loadModel(for: model) }
            try await provider.connect(model: model, language: "en")
            try await fallback.value
            try await provider.sendAudioChunk(Data(count: 3200))
            await provider.disconnect()
            await service.cleanup()
            Self.mark("disconnected")
        default: fail("unknown-part")
        }
    }

    private func run(_ part: String) async throws {
        try await prepare(part)
        try await wait(1500)
        await sample("0")
        let clock = ContinuousClock()
        for index in 1...100 {
            try await round(part, index)
            let finished = clock.now
            try await wait(90)
            if index.isMultiple(of: 10) { await sample(String(index)) }
            if index == 100 {
                try await clock.sleep(until: finished.advanced(by: .seconds(10)))
                await sample("idle")
            }
        }
        let events = Self.counts.withLock { $0 }
        if ui != nil {
            for key in ["meter", "scrolls", "timerTicks"] where (events[key] ?? 0) == 0 {
                fail("missing-" + key)
            }
        }
        if part == "capture" && (events["cancelledShot"] ?? 0) + (events["visionCancel"] ?? 0) == 0 {
            fail("no-cancellation-during-screenshot-or-vision")
        }
    }
}
