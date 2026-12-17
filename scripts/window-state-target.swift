import AppKit

// Exercise a real sheet without posting keyboard events to the user's desktop.
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 430),
                      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
window.title = "YukiiBuddy · 窗口状态测试"
window.center()
let editor = NSTextView(frame: window.contentView!.bounds)
window.contentView?.addSubview(editor)
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 300, height: 120),
                    styleMask: [.titled], backing: .buffered, defer: false)
panel.contentView?.addSubview(NSTextField(labelWithString: "保存测试文档"))
DispatchQueue.global().async {
    while let action = readLine() {
        DispatchQueue.main.async {
            switch action {
            case "edit":
                editor.string = "report 731"
                window.isDocumentEdited = true
            case "sheet":
                window.beginSheet(panel) { response in
                    guard response == .OK else { return }
                    let url = folder.appendingPathComponent("sample.txt")
                    do {
                        try Data(editor.string.utf8).write(to: url, options: .withoutOverwriting)
                        window.isDocumentEdited = false
                    } catch { exit(2) }
                }
            case "hide":
                app.hide(nil)
                Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { timer in
                    guard app.isHidden && !app.isActive else { return }
                    timer.invalidate()
                    try? Data().write(to: folder.appendingPathComponent("hidden"))
                }
            case "system":
                let savePanel = NSSavePanel()
                savePanel.directoryURL = folder
                savePanel.beginSheetModal(for: window) { _ in }
            case "save": window.endSheet(panel, returnCode: .OK)
            default: break
            }
        }
    }
    exit(0)
}
app.run()
