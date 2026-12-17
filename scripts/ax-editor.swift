// Local benchmark only. A real AppKit text view with one private output file.
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 340),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
let editor = NSTextView(frame: window.contentView!.bounds)
editor.isRichText = false
window.contentView?.addSubview(editor)
window.title = "YukiiBuddy · 输入与保存测试"
window.center()
let folder = URL(fileURLWithPath:CommandLine.arguments[1])
class Document: NSObject, NSTextViewDelegate {
    func textDidChange(_ notification: Notification) { window.isDocumentEdited = true }
    @objc func saveDocument(_ sender: Any?) {
        do {
            try editor.string.write(to: folder.appendingPathComponent("report.txt"), atomically:true, encoding:.utf8)
            window.isDocumentEdited = false
        } catch { exit(2) }
    }
}
let document = Document()
editor.delegate = document
let menu = NSMenu()
let entry = menu.addItem(withTitle:"文件", action:nil, keyEquivalent:"")
let file = NSMenu(title:"文件")
file.addItem(withTitle:"保存", action:#selector(Document.saveDocument(_:)), keyEquivalent:"s").target = document
entry.submenu = file
app.mainMenu = menu
window.makeKeyAndOrderFront(nil)
window.makeFirstResponder(editor)
app.activate(ignoringOtherApps:true)
Timer.scheduledTimer(withTimeInterval:0.2, repeats:true) { timer in
    if getppid() == 1 { exit(0) }
    guard app.isActive, window.isKeyWindow else { return }
    let size = CGDisplayBounds(CGMainDisplayID()).size
    try? "\(Int(size.width)) \(Int(size.height))".write(to:folder.appendingPathComponent("ready"),atomically:true,encoding:.utf8)
    timer.invalidate()
}
app.run()
