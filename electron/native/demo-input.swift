// Demo recorder input log: one JSON line on stdout per click or key press while a demo take is rolling.
//
// Listen-only event tap: nothing is blocked, changed or injected. A key press is logged as a time and a sound class
// (key, space, return, delete) and never as the key or character; macOS does not deliver keys typed into secure fields
// to a tap at all. The one exception is a shortcut: with Command, Control or Option held, "c" names it ("⌘⇧K") so the
// video can show it. Plain typing, shifted or not, never carries a name. Status goes to stderr: "ready" once the tap is live, "error:permission" when Input Monitoring is not
// granted. Exits when stdin closes or when the parent process (argv[1]) is gone.
import CoreGraphics
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)
let parent = CommandLine.arguments.count > 1 ? pid_t(CommandLine.arguments[1]) ?? 0 : 0

func status(_ line: String) { FileHandle.standardError.write("\(line)\n".data(using: .utf8)!) }
func now() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }
func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object), let line = String(data: data, encoding: .utf8) else { return }
  print(line)
}

if !CGPreflightListenEventAccess() {
  _ = CGRequestListenEventAccess()
  status("error:permission")
  exit(2)
}

// Key names on the ANSI layout by virtual key code. Unknown codes are left unnamed.
let keyNames: [Int64: String] = [
  0: "A", 1: "S", 2: "D", 3: "F", 4: "H", 5: "G", 6: "Z", 7: "X", 8: "C", 9: "V", 11: "B", 12: "Q", 13: "W", 14: "E", 15: "R",
  16: "Y", 17: "T", 18: "1", 19: "2", 20: "3", 21: "4", 22: "6", 23: "5", 24: "=", 25: "9", 26: "7", 27: "-", 28: "8", 29: "0",
  30: "]", 31: "O", 32: "U", 33: "[", 34: "I", 35: "P", 37: "L", 38: "J", 39: "'", 40: "K", 41: ";", 42: "\\", 43: ",", 44: "/",
  45: "N", 46: "M", 47: ".", 50: "`", 36: "↩", 48: "⇥", 49: "Space", 51: "⌫", 53: "esc", 117: "⌦", 123: "←", 124: "→", 125: "↓", 126: "↑",
  122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8", 101: "F9", 109: "F10", 103: "F11", 111: "F12",
]
func combo(_ event: CGEvent, _ code: Int64) -> String? {
  let f = event.flags
  guard f.contains(.maskCommand) || f.contains(.maskControl) || f.contains(.maskAlternate), let key = keyNames[code] else { return nil }
  var out = ""
  if f.contains(.maskControl) { out += "⌃" }
  if f.contains(.maskAlternate) { out += "⌥" }
  if f.contains(.maskShift) { out += "⇧" }
  if f.contains(.maskCommand) { out += "⌘" }
  return out + key
}

let mask: CGEventMask = (1 << CGEventType.leftMouseDown.rawValue) | (1 << CGEventType.rightMouseDown.rawValue) | (1 << CGEventType.keyDown.rawValue)
let callback: CGEventTapCallBack = { _, type, event, _ in
  switch type {
  case .leftMouseDown, .rightMouseDown:
    let p = event.location
    emit(["k": "click", "t": now(), "x": Double(p.x), "y": Double(p.y), "b": type == .rightMouseDown ? "right" : "left"])
  case .keyDown:
    if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 { break }
    let code = event.getIntegerValueField(.keyboardEventKeycode)
    let sound: String
    switch code {
    case 49: sound = "space"
    case 36, 76: sound = "return"
    case 51, 117: sound = "delete"
    default: sound = "key"
    }
    if let name = combo(event, code) { emit(["k": "key", "t": now(), "s": sound, "c": name]) }
    else { emit(["k": "key", "t": now(), "s": sound]) }
  default:
    break
  }
  return Unmanaged.passUnretained(event)
}

guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: mask, callback: callback, userInfo: nil) else {
  status("error:permission")
  exit(2)
}
let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)

// Stop with the parent: stdin closing (the normal stop) or the parent disappearing (a crash).
FileHandle.standardInput.readabilityHandler = { handle in
  if handle.availableData.isEmpty { exit(0) }
}
Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
  if parent > 0 && kill(parent, 0) != 0 { exit(0) }
}
status("ready")
CFRunLoopRun()
