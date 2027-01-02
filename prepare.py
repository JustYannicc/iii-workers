"""Instrument the pinned checkout in the disposable macOS job."""
from pathlib import Path
from shutil import copyfile
import sys

app = Path(sys.argv[1]) / "VoiceInk"
changes = {}


def change(path, old, new):
    file = app / (path + ".swift")
    source = changes.get(file) or file.read_text()
    if source.count(old) != 1:
        raise SystemExit(f"Unexpected source in {file}: {old}")
    changes[file] = source.replace(old, new)


change("App/VoiceInk", "@main\n", "")
change("Features/Recording/Capture/Recorder", "func audioMeterSnapshot() -> AudioMeter {",
       """func audioMeterSnapshot() -> AudioMeter {
        if PanelProbe.enabled {
            PanelProbe.mark("meter")
            return AudioMeter(averagePower: 0.5 + 0.45 * sin(Date.timeIntervalSinceReferenceDate * 14), peakPower: 0.98)
        }""")
components = "Features/Recording/Components/RecorderComponents"
change(components, "currentDot = (currentDot + 1)",
       'PanelProbe.mark("timerTicks")\n            currentDot = (currentDot + 1)')
change(components, 'proxy.scrollTo("bottom", anchor: .bottom)',
       'PanelProbe.mark("scrolls")\n                proxy.scrollTo("bottom", anchor: .bottom)')

# Use the process-only ScreenCaptureKit source. Preserve selection, scaling,
# screenshot, Vision, and all the cancellation points in ScreenCaptureService.
capture = "Infrastructure/SystemIntegration/ScreenCapture/ScreenCaptureService"
change(capture, "let focusedWindowHint = makeFocusedWindowHint(",
       "let focusedWindowHint = PanelProbe.enabled ? nil : makeFocusedWindowHint(")
change(capture, "let content = try await SCShareableContent.excludingDesktopWindows",
       "let content: SCShareableContent\n"
       "            if PanelProbe.enabled { content = try await SCShareableContent.currentProcess }\n"
       "            else { content = try await SCShareableContent.excludingDesktopWindows")
change(capture, "onScreenWindowsOnly: true)\n            try Task.checkCancellation()",
       "onScreenWindowsOnly: true) }\n            try Task.checkCancellation()")
change(capture, "return processID != currentPID &&",
       "return (PanelProbe.enabled ? processID == currentPID : processID != currentPID) &&")
change(capture, "contentFilter: filter, configuration: configuration)",
       'contentFilter: filter, configuration: configuration)\n            PanelProbe.mark("shot")'
       '\n            if Task.isCancelled { PanelProbe.mark("cancelledShot") }')
change(capture, "try requestHandler.perform([request])",
       'PanelProbe.mark("vision")\n                try requestHandler.perform([request])')
change(capture, "request.cancel()", 'PanelProbe.mark("visionCancel")\n            request.cancel()')

if "--check" not in sys.argv:
    for file, source in changes.items():
        file.write_text(source)
    copyfile("PanelProbe.swift", app / "PanelProbe.swift")
