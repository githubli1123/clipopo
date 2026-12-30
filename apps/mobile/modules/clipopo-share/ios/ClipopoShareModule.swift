import ExpoModulesCore

public final class ClipopoShareModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClipopoShare")
    AsyncFunction("getSession") { () -> String? in try ShareStore.session() }
    AsyncFunction("saveSession") { (value: String?) in try ShareStore.save(value) }
    AsyncFunction("list") { () -> String in try ShareStore.list() }
    AsyncFunction("resolve") { (id: String, docId: String?) in
      var item = try ShareStore.read(id)
      guard try item.belongs(to: ShareStore.account()), item.state != "queued" else {
        throw URLError(.noPermissionsToReadFile)
      }
      if let docId {
        item.state = "duplicate"
        item.docId = docId
        item.detail = nil
        try ShareStore.write(item)
      } else {
        try ShareStore.remove(id)
      }
    }
  }
}

public final class ClipopoTransferSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    let id = String(identifier.dropFirst(ShareTransfer.prefix.count))
    guard identifier.hasPrefix(ShareTransfer.prefix), UUID(uuidString: id) != nil else {
      completionHandler()
      return
    }
    ShareTransfer(id: id, completion: completionHandler).reconnect()
  }
}
