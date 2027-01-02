// Observe actual AppKit input independently of the dictation app.
import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
final class App: NSObject, NSApplicationDelegate {
    let view = NSTextView(frame: NSRect(x: 0, y: 0, width: 600, height: 300))
    var window: NSWindow!

    func applicationDidFinishLaunching(_: Notification) {
        window = NSWindow(contentRect: NSRect(x: 200, y: 300, width: 600, height: 300),
                          styleMask: [.titled], backing: .buffered, defer: false)
        let menu = NSMenu(), item = NSMenuItem(), edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        item.submenu = edit
        menu.addItem(item)
        NSApp.mainMenu = menu
        window.contentView = view
        focus()
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in self.tick() }
    }

    func focus() {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
    }

    func tick() {
        let order = directory.appendingPathComponent("order")
        let pending = try? String(contentsOf: order, encoding: .utf8)
        if let command = pending {
            if command == "clear" { view.string = ""; focus() }
            if command == "quit" {
                try? FileManager.default.removeItem(at: order)
                NSApp.terminate(nil)
                return
            }
        }
        let state: [String: Any] = ["text": view.string, "key": window.isKeyWindow && NSApp.isActive]
        try? JSONSerialization.data(withJSONObject: state)
            .write(to: directory.appendingPathComponent("state.json"), options: .atomic)
        if pending != nil { try? FileManager.default.removeItem(at: order) }
    }
}

let app = NSApplication.shared, delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
