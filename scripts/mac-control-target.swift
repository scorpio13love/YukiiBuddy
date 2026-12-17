// Disposable single-field app. Emit only fixed test outcomes, never entered text.
import AppKit

func mark(_ text: String) {
    FileHandle.standardOutput.write(Data((text + "\n").utf8))
}
final class DragArea: NSView {
    override func mouseDown(with event: NSEvent) { mark("down") }
    override func mouseDragged(with event: NSEvent) { mark("dragging") }
    override func mouseUp(with event: NSEvent) {
        mark(event.locationInWindow.x < 370 ? "interrupted" : "finished")
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 180),
                      styleMask: [.titled], backing: .buffered, defer: false)
window.title = "YukiiBuddy · 本机输入验收"
window.center()
let field = NSTextField(frame: NSRect(x: 40, y: 68, width: 400, height: 44))
field.font = .systemFont(ofSize: 18)
field.placeholderString = "仅供本轮验收，请勿输入个人资料"
window.contentView!.addSubview(field)
window.contentView!.addSubview(DragArea(frame: NSRect(x: 20, y: 10, width: 440, height: 50)))
window.makeKeyAndOrderFront(nil)
window.makeFirstResponder(nil)
app.activate(ignoringOtherApps: true)
let monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) { event in
    if event.type == .leftMouseDown && field.frame.contains(event.locationInWindow) { mark("clicked") }
    if event.type == .keyDown && event.keyCode == 48 { mark("tab") }
    return event
}
let observer = NotificationCenter.default.addObserver(forName: NSControl.textDidChangeNotification,object: field,queue: .main) { _ in
    if field.stringValue == "YUKII731" { mark("typed") }
}
let point = window.convertPoint(toScreen: NSPoint(x:field.frame.midX,y:field.frame.midY))
mark("point \(Int(point.x)) \(Int(NSScreen.screens[0].frame.height - point.y))")
let dir = URL(fileURLWithPath:CommandLine.arguments[1])
Timer.scheduledTimer(withTimeInterval:0.1,repeats:true) { _ in
    if FileManager.default.fileExists(atPath:dir.appendingPathComponent("animate").path) {
        let phase = CGFloat(ProcessInfo.processInfo.systemUptime.truncatingRemainder(dividingBy: 1))
        window.contentView!.wantsLayer = true
        window.contentView!.layer?.backgroundColor = NSColor(calibratedHue: phase, saturation: 1, brightness: 1, alpha: 1).cgColor
    } else if FileManager.default.fileExists(atPath:dir.appendingPathComponent("move").path) {
        field.setFrameOrigin(NSPoint(x: 40, y: 121))
    }
    let focus = dir.appendingPathComponent("focus")
    if FileManager.default.fileExists(atPath:focus.path) {
        try? FileManager.default.removeItem(at:focus)
        window.makeKeyAndOrderFront(nil)
        app.activate(ignoringOtherApps:true)
    }
    if app.isActive { try? Data().write(to:dir.appendingPathComponent("active")) }
    else { try? FileManager.default.removeItem(at:dir.appendingPathComponent("active")) }
}
app.run()
