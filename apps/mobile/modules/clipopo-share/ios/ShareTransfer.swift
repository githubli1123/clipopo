import Foundation
import os

// A separate identifier for each upload lets iOS wake the host after the extension exits.
final class ShareTransfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  static let timeout: TimeInterval = 86400
  static let prefix = "com.clipopo.mobile.share."
  private static let logger = Logger(subsystem: "com.clipopo.mobile", category: "share")
  private let id: String
  private let completion: (() -> Void)?
  private var response = Data()
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: Self.prefix + id)
    config.sharedContainerIdentifier = ShareStore.group
    config.timeoutIntervalForResource = Self.timeout
    config.sessionSendsLaunchEvents = true
    config.isDiscretionary = false
    config.httpShouldSetCookies = false
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  init(id: String, completion: (() -> Void)? = nil) {
    self.id = id
    self.completion = completion
    super.init()
  }

  func reconnect() { _ = session }

  func send(_ item: ShareItem, account: ShareAccount) throws {
    guard item.belongs(to: account),
      let endpoint = URL(string: account.origin + "/v1/clip-jobs"),
      endpoint.scheme == "https"
        || (endpoint.scheme == "http"
          && ["localhost", "127.0.0.1", "[::1]"].contains(endpoint.host ?? ""))
    else {
      throw URLError(.badURL)
    }
    let file = try ShareStore.path(id, "body")
    let body = try JSONEncoder().encode(["url": item.url, "targetRunner": "auto"])
    try body.write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer " + account.accessToken, forHTTPHeaderField: "Authorization")
    session.uploadTask(with: request, fromFile: file).resume()
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    if response.count < 1_048_576 { response.append(data) }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    defer { if completion == nil { session.finishTasksAndInvalidate() } }
    do {
      var item = try ShareStore.read(id)
      guard item.state == "queued" else { return }
      let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
      let envelope = try? JSONSerialization.jsonObject(with: response) as? [String: Any]
      if error == nil, (200...299).contains(status), envelope?["ok"] as? Bool == true,
        let value = envelope?["value"] as? [String: Any]
      {
        if value["code"] as? String == "ACCEPTED", let job = value["job"] as? [String: Any],
          job["userId"] as? String == item.userId, let jobId = job["id"] as? String, !jobId.isEmpty
        {
          try ShareStore.remove(id)
          return
        }
        if value["code"] as? String == "DUPLICATE_BOOKMARK",
          let doc = value["docId"] as? String, !doc.isEmpty
        {
          item.state = "duplicate"
          item.docId = doc
          try ShareStore.write(item)
          return
        }
      }
      item.state = "failed"
      let detail = (envelope?["error"] as? [String: Any])?["message"] as? String
      item.detail = error?.localizedDescription ?? detail ?? "未收到任务确认（HTTP \(status)）"
      try ShareStore.write(item)
    } catch {
      Self.logger.error(
        "Could not update share queue: \(error.localizedDescription,privacy:.private)")
    }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    session.finishTasksAndInvalidate()
    if let completion { DispatchQueue.main.async { completion() } }
  }
}
