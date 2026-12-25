// Both Shift keys at once, or, with "typing", two capitals typed with one Shift after the other.
import CoreGraphics
import Foundation

func key(_ code: CGKeyCode, _ down: Bool, _ flags: UInt64) {
    let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
    event.flags = CGEventFlags(rawValue: flags)
    event.post(tap: .cghidEventTap)
    usleep(120_000)
}
let shift = CGEventFlags.maskShift.rawValue, left: UInt64 = 0x2, right: UInt64 = 0x4
print("allowed to press keys: \(CGPreflightPostEventAccess()), to see windows: \(CGPreflightScreenCaptureAccess())")
if CommandLine.arguments.contains("typing") {
    key(56, true, shift | left); key(0, true, shift | left); key(0, false, shift | left)
    key(60, true, shift | left | right); key(56, false, shift | right)
    key(1, true, shift | right); key(1, false, shift | right); key(60, false, 0)
} else {
    key(56, true, shift | left); key(60, true, shift | left | right)
    print("both down: \(String(CGEventSource.flagsState(.combinedSessionState).rawValue, radix: 16))")
    key(60, false, shift | left); key(56, false, 0)
}
