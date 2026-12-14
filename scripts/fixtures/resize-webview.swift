// Exercise the system WebKit used by the Tauri desktop app on macOS.
import AppKit
import WebKit

let args = CommandLine.arguments
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
    styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
window.titlebarAppearsTransparent = true
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let setup = try String(contentsOfFile: args[2], encoding: .utf8)
config.userContentController.addUserScript(WKUserScript(source: setup, injectionTime: .atDocumentStart, forMainFrameOnly: false))
let view = WKWebView(frame: .zero, configuration: config)
window.contentView = view
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
view.load(URLRequest(url: URL(string: args[1])!))

Task { @MainActor in
    do {
        for _ in 0..<200 {
            if (try? await view.evaluateJavaScript("!!document.querySelector('#workspaceSharedList')")) as? Bool == true { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        let scenario = try String(contentsOfFile: args[3], encoding: .utf8)
        let metrics = try await view.callAsyncJavaScript(scenario, arguments: [:], in: nil, contentWorld: .page)
        guard let json = metrics as? String else { exit(1) }
        print(json)
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("\(error)\n".utf8))
        exit(1)
    }
}
app.run()
