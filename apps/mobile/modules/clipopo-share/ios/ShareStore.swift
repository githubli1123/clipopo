import Foundation
import Security

struct ShareAccount: Decodable {
  struct User: Decodable { let id: String }
  let user: User
  let origin: String
  let accessToken: String
}

struct ShareItem: Codable {
  let id: String
  let userId: String
  let origin: String
  let url: String
  let createdAt: Double
  var state = "queued"
  var docId: String?
  var detail: String?

  init(url: String, account: ShareAccount) {
    self.url = url
    self.id = UUID().uuidString
    self.userId = account.user.id
    self.origin = account.origin
    self.createdAt = Date().timeIntervalSince1970 * 1000
  }

  func belongs(to account: ShareAccount) -> Bool {
    userId == account.user.id && origin == account.origin
  }
}

enum ShareStore {
  static let group = "group.com.clipopo.mobile"
  static let files = FileManager.default
  private static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "Clipopo",
      kSecAttrAccount as String: "account", kSecAttrAccessGroup as String: group,
    ]
  }

  static func session() throws -> String? {
    var request = query
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
    return String(decoding: data, as: UTF8.self)
  }

  static func save(_ value: String?) throws {
    var status: OSStatus
    if let value {
      let update: [String: Any] = [
        kSecValueData as String: Data(value.utf8),
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      ]
      status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
      if status == errSecItemNotFound {
        status = SecItemAdd(query.merging(update) { _, v in v } as CFDictionary, nil)
      }
    } else {
      status = SecItemDelete(query as CFDictionary)
      if status == errSecItemNotFound { return }
    }
    guard status == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
    }
  }

  static func account() throws -> ShareAccount {
    guard let value = try session() else { throw URLError(.userAuthenticationRequired) }
    return try JSONDecoder().decode(ShareAccount.self, from: Data(value.utf8))
  }

  static func directory() throws -> URL {
    guard let root = files.containerURL(forSecurityApplicationGroupIdentifier: group) else {
      throw CocoaError(.fileNoSuchFile)
    }
    var dir = root.appendingPathComponent("Shares", isDirectory: true)
    try files.createDirectory(at: dir, withIntermediateDirectories: true)
    var flags = URLResourceValues()
    flags.isExcludedFromBackup = true
    try dir.setResourceValues(flags)
    return dir
  }

  static func path(_ id: String, _ ext: String = "json") throws -> URL {
    guard UUID(uuidString: id) != nil else { throw CocoaError(.fileReadInvalidFileName) }
    return try directory().appendingPathComponent(id).appendingPathExtension(ext)
  }

  static func write(_ item: ShareItem) throws {
    try JSONEncoder().encode(item).write(
      to: path(item.id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  static func read(_ id: String) throws -> ShareItem {
    try JSONDecoder().decode(ShareItem.self, from: Data(contentsOf: path(id)))
  }

  static func remove(_ id: String) throws {
    let file = try path(id, "body")
    if files.fileExists(atPath: file.path) { try files.removeItem(at: file) }
    try files.removeItem(at: path(id))
  }

  static func list() throws -> String {
    let owner = try account()
    let urls = try files.contentsOfDirectory(at: directory(), includingPropertiesForKeys: nil)
    var items = [ShareItem]()
    for url in urls where url.pathExtension == "json" {
      let id = url.deletingPathExtension().lastPathComponent
      var item: ShareItem
      do { item = try read(id) } catch CocoaError.fileReadNoSuchFile { continue }
      guard item.belongs(to: owner) else { continue }
      if item.state == "queued"
        && Date().timeIntervalSince1970 - item.createdAt / 1000 > ShareTransfer.timeout + 300
      {
        item.state = "failed"
        item.detail = "系统上传超时，请先核对云端任务再重试"
        try write(item)
      }
      items.append(item)
    }
    return String(decoding: try JSONEncoder().encode(items), as: UTF8.self)
  }
}
