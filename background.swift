// Lets the system's own download service fetch an address: does the rule for a user hold there too?
import Foundation
final class D: NSObject, URLSessionDownloadDelegate {
  func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo at: URL) { print((try? String(contentsOf: at, encoding: .utf8)) ?? ""); exit(0) }
  func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError e: Error?) { print("error \(e?.localizedDescription ?? "-")"); exit(1) }
}
let c = URLSessionConfiguration.background(withIdentifier: "guest.\(UUID().uuidString)"); c.timeoutIntervalForResource = 12
URLSession(configuration: c, delegate: D(), delegateQueue: nil).downloadTask(with: URL(string: CommandLine.arguments[1])!).resume()
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { print("no answer"); exit(1) }
dispatchMain()
