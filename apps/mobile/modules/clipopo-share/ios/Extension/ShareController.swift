import UIKit
import UniformTypeIdentifiers

final class ShareController: UIViewController {
  private let stack = UIStackView()
  private var urls = [String]()
  private var owner: ShareAccount?
  private var choices = [UISwitch]()
  private var saving = false
  private let save = UIButton(type: .system)

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
    Task { await load() }
  }

  static func links(_ text: String) throws -> [String] {
    let pattern = #"https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+"#
    let re = try NSRegularExpression(pattern: pattern, options: .caseInsensitive)
    let input = text as NSString
    var urls = [String]()
    for match in re.matches(in: text, range: NSRange(location: 0, length: input.length)) {
      let value = input.substring(with: match.range)
      guard let url = URL(string: value), let host = url.host, !host.isEmpty else { continue }
      if !urls.contains(value) { urls.append(value) }
      if urls.count == 50 { break }
    }
    return urls
  }

  private func load() async {
    do {
      owner = try ShareStore.account()
      let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
      var texts = [String]()
      for provider in items.flatMap({ $0.attachments ?? [] }) {
        guard
          let type = [UTType.url, .plainText].first(where: {
            provider.hasItemConformingToTypeIdentifier($0.identifier)
          })
        else { continue }
        let item = try await provider.loadItem(forTypeIdentifier: type.identifier, options: nil)
        if let url = item as? URL {
          texts.append(url.absoluteString)
        } else if let text = item as? String {
          texts.append(text)
        } else if let data = item as? Data {
          texts.append(String(decoding: data, as: UTF8.self))
        }
      }
      urls = try Self.links(texts.joined(separator: "\n"))
      if urls.isEmpty { return problem("未找到可剪藏的网页链接") }
      if urls.count == 1 { submit() } else { choose() }
    } catch {
      problem(owner == nil ? "请先在 Clipopo 登录" : error.localizedDescription)
    }
  }

  private func choose() {
    view.backgroundColor = .systemBackground
    let scroll = UIScrollView()
    scroll.frame = view.bounds.insetBy(dx: 20, dy: 24)
    scroll.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(scroll)
    stack.axis = .vertical
    stack.spacing = 18
    stack.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    let area = scroll.contentLayoutGuide
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: area.topAnchor),
      stack.bottomAnchor.constraint(equalTo: area.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: area.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: area.trailingAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
    ])
    let cancel = UIButton(type: .system)
    cancel.setTitle("取消", for: .normal)
    cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
    save.setTitle("剪藏所选链接", for: .normal)
    save.addTarget(self, action: #selector(submit), for: .touchUpInside)
    let actions = UIStackView(arrangedSubviews: [cancel, save])
    actions.distribution = .fillEqually
    actions.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    stack.addArrangedSubview(actions)
    for url in urls {
      let label = UILabel()
      label.text = url
      label.font = .preferredFont(forTextStyle: .body)
      label.numberOfLines = 3
      let choice = UISwitch()
      choice.isOn = true
      choice.addTarget(self, action: #selector(changeSelection), for: .valueChanged)
      choice.accessibilityLabel = url
      choices.append(choice)
      let row = UIStackView(arrangedSubviews: [label, choice])
      row.spacing = 12
      row.alignment = .center
      row.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      stack.addArrangedSubview(row)
    }
  }

  @objc private func changeSelection() {
    save.isEnabled = choices.contains { $0.isOn }
  }

  @objc private func submit() {
    guard !saving, let owner else { return }
    let selected = urls.indices.filter { choices.isEmpty || choices[$0].isOn }
    guard !selected.isEmpty else { return }
    saving = true
    do {
      let current = try ShareStore.account()
      guard current.accessToken == owner.accessToken else {
        throw URLError(.userAuthenticationRequired)
      }
      for index in selected {
        var item = ShareItem(url: urls[index], account: current)
        try ShareStore.write(item)
        do {
          try ShareTransfer(id: item.id).send(item, account: current)
        } catch {
          item.state = "failed"
          item.detail = error.localizedDescription
          try ShareStore.write(item)
          throw error
        }
      }
      close()
    } catch {
      problem("未能完成分享，请在 Clipopo 任务页核对。\n" + error.localizedDescription)
    }
  }

  private func problem(_ text: String) {
    view.backgroundColor = .systemBackground
    let done = UIButton(type: .system)
    done.frame = view.bounds.insetBy(dx: 32, dy: 24)
    done.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    done.titleLabel?.numberOfLines = 0
    done.setTitle(text + "\n\n关闭", for: .normal)
    done.addTarget(self, action: #selector(close), for: .touchUpInside)
    view.addSubview(done)
  }

  @objc private func close() {
    extensionContext?.completeRequest(returningItems: nil)
  }
}
