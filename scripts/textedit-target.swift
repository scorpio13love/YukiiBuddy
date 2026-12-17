import AppKit

// Never drive a pre-existing window. Check the disposable document before each action.
let file = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
guard let app = NSWorkspace.shared.frontmostApplication,
      app.bundleIdentifier == "com.apple.TextEdit" else { exit(1) }
let target = AXUIElementCreateApplication(app.processIdentifier)
func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}
guard let focus = attribute(target, "AXFocusedWindow"),
      CFGetTypeID(focus) == AXUIElementGetTypeID() else { exit(2) }
let window = focus as! AXUIElement
guard let document = attribute(window, "AXDocument") as? String,
      let url = URL(string: document), url.isFileURL,
      url.resolvingSymlinksInPath().path == file.path else { exit(2) }
if CommandLine.arguments.last == "--selection" {
    guard let raw = attribute(target, "AXFocusedUIElement"), CFGetTypeID(raw) == AXUIElementGetTypeID(),
          let range = attribute(raw as! AXUIElement, "AXSelectedTextRange"),
          CFGetTypeID(range) == AXValueGetTypeID() else { exit(5) }
    var span = CFRange()
    guard AXValueGetValue(range as! AXValue, .cfRange, &span) else { exit(6) }
    print(span.length)
    exit(0)
}
if CommandLine.arguments.count == 3 {
    guard (attribute(window, "AXSheets") as? [AXUIElement] ?? []).isEmpty,
          String(app.processIdentifier) == CommandLine.arguments[2],
          let button = attribute(window, "AXCloseButton"), CFGetTypeID(button) == AXUIElementGetTypeID()
    else { exit(3) }
    guard AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString) == .success else { exit(4) }
}
print(app.processIdentifier)
