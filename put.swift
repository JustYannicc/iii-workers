// Puts a made-up text on the clipboard, with the marks given: put TEXT [TYPE ...]. Password managers set such marks.
import AppKit

let arguments = CommandLine.arguments
let board = NSPasteboard.general
let marks = arguments.dropFirst(2).map { NSPasteboard.PasteboardType($0) }
board.clearContents()
board.declareTypes([.string] + marks, owner: nil)
for mark in marks { board.setString("", forType: mark) }
board.setString(arguments[1], forType: .string)
print("put:", (board.types ?? []).map(\.rawValue).joined(separator: ", "))
