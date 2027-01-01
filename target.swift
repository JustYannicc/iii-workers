// A text window that writes down what stands in it, and does what a file tells it. It stands in for the app one dictates into.
import AppKit
let dir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSTemporaryDirectory()
// What it does with a paste: takes it, takes it and loses it, or never hears the keys.
var mode = "takes", busy = false
final class Field: NSTextView {
  override func paste(_ sender: Any?) { if mode == "loses" { _ = NSPasteboard.general.string(forType: .string) } else { super.paste(sender) } }
}
// Another program that keeps writing the clipboard while the dictation app saves and restores it.
func disturb() {
  Thread.detachNewThread { let big = String(repeating: "x", count: 2_000_000); var n = 0
    while busy { let b = NSPasteboard.general; b.clearContents(); b.setString("other \(n) " + big, forType: .string); n += 1; usleep(2000) } }
}
final class App: NSObject, NSApplicationDelegate {
  let view = Field(frame: NSRect(x: 0, y: 0, width: 600, height: 300)); var window: NSWindow!; var escapes = 0; var pasteItem: NSMenuItem!
  func applicationDidFinishLaunching(_: Notification) {
    window = NSWindow(contentRect: NSRect(x: 200, y: 300, width: 600, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
    let menu = NSMenu(), item = NSMenuItem(), edit = NSMenu(title: "Edit")
    pasteItem = edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"); item.submenu = edit; menu.addItem(item); NSApp.mainMenu = menu
    window.contentView = view; window.makeKeyAndOrderFront(nil); window.makeFirstResponder(view); NSApp.activate(ignoringOtherApps: true)
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { if $0.keyCode == 53 { self.escapes += 1 }; return $0 }
    Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in self.tick() }
  }
  func tick() {
    let front = NSWorkspace.shared.frontmostApplication?.localizedName ?? "?"
    let state: [String: Any] = ["text": view.string, "front": front, "key": window.isKeyWindow, "escapes": escapes, "trusted": AXIsProcessTrusted()]
    try? JSONSerialization.data(withJSONObject: state).write(to: URL(fileURLWithPath: dir + "/state.json"), options: .atomic)
    let order = dir + "/order.txt"; guard let o = try? String(contentsOfFile: order, encoding: .utf8) else { return }
    try? FileManager.default.removeItem(atPath: order); let p = o.split(separator: "|").map(String.init)
    switch p[0] {
    case "replace": let r = (view.string as NSString).range(of: p[1], options: .backwards); if r.location != NSNotFound { view.insertText(p[2], replacementRange: r) }
    case "clear": view.string = ""; NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil); window.makeFirstResponder(view)
    case "mode": mode = p[1]; pasteItem.keyEquivalent = mode == "deaf" ? "" : "v"
    case "busy": busy = true; disturb()
    case "calm": busy = false
    case "away": NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Library/CoreServices/Finder.app"))
    case "escape": for d in [true, false] { CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: d)?.post(tap: .cghidEventTap) }
    default: break }
  }
}
let app = NSApplication.shared, delegate = App(); app.delegate = delegate; app.setActivationPolicy(.regular); app.run()
