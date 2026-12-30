// The words on one display, for "when words show up on screen" schedules (electron/screen-words.ts).
// Prints {"text": …} on each look, or {"blocked": …} and quits. Everything stays on this Mac. SkimpCode's own windows are
// left out, or a schedule would see its own words in the list of schedules.
//   islx-screen-words <interval ms> <display id, 0 for the main one> <process id to leave out>
import Foundation
import ScreenCaptureKit
import Vision

func say(_ line: [String: String]) {
  guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
  FileHandle.standardOutput.write(data + Data([10]))
}
func block(_ why: String) -> Never { say(["blocked": why]); exit(1) }

let args = CommandLine.arguments.dropFirst().map { Int($0) ?? 0 }
guard args.count == 3 else { block("usage") }
let pause = UInt64(max(1000, args[0])) * 1_000_000
let wanted = args[1] > 0 ? CGDirectDisplayID(args[1]) : CGMainDisplayID()
let parent = getppid()

func words(in image: CGImage) -> String {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  try? VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

@available(macOS 14.0, *)
func watch() async {
  // Gone with the app, even when it could not say goodbye.
  while getppid() == parent {
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      if let display = content.displays.first(where: { $0.displayID == wanted }) ?? content.displays.first {
        let own = content.applications.filter { $0.processID == pid_t(args[2]) }
        let config = SCStreamConfiguration()
        config.width = display.width * 2
        config.height = display.height * 2
        config.showsCursor = false
        let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
        say(["text": words(in: try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config))])
      }
    } catch { block(error.localizedDescription) }
    try? await Task.sleep(nanoseconds: pause)
  }
}

guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else { block("macOS has not allowed Screen Recording for SkimpCode.") }
if #available(macOS 14.0, *) {
  Task {
    await watch()
    exit(0)
  }
} else { block("Needs macOS 14 or newer.") }
dispatchMain()
