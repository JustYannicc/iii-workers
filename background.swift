// Lets macOS fetch an address for this program, in two ways: does the rule for a user hold there too?
//   background URL        its download service
//   background URL media  its player
import AVFoundation
import Foundation
final class D: NSObject, URLSessionDownloadDelegate {
  func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo at: URL) { print((try? String(contentsOf: at, encoding: .utf8)) ?? ""); exit(0) }
  func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError e: Error?) { print("error \(e?.localizedDescription ?? "-")"); exit(1) }
}
if CommandLine.arguments.count > 2 {
  let asset = AVURLAsset(url: URL(string: CommandLine.arguments[1])!)
  Task { do { print("tracks \(try await asset.load(.tracks).count)") } catch { print("error \(error.localizedDescription)") }; exit(0) }
  DispatchQueue.main.asyncAfter(deadline: .now() + 15) { print("no answer"); exit(1) }
  dispatchMain()
}
let c = URLSessionConfiguration.background(withIdentifier: "guest.\(UUID().uuidString)"); c.timeoutIntervalForResource = 12
URLSession(configuration: c, delegate: D(), delegateQueue: nil).downloadTask(with: URL(string: CommandLine.arguments[1])!).resume()
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { print("no answer"); exit(1) }
dispatchMain()
