// Asks macOS whether the person at this Mac is its owner: Touch ID, or the login password without it.
// Electron's own promptTouchID has no password, so it cannot ask on a Mac without a sensor or with its lid closed.
// Exits with 0 for yes, 1 for no, and 2 when this Mac has no password to ask for. The host's side is electron/owner-touch.ts.
import Foundation
import LocalAuthentication

let context = LAContext()
var problem: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
  exit(problem?.code == LAError.passcodeNotSet.rawValue ? 2 : 1)
}
let reason = CommandLine.arguments.dropFirst().first ?? ""
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason.isEmpty ? "make this change" : reason) { yes, _ in exit(yes ? 0 : 1) }
RunLoop.main.run()
