import AppKit
import ScreenCaptureKit
import Vision

@main
struct Observe {
    // launchDate can be nil for locally launched apps. Use the kernel process start time.
    static func startTime(_ pid: pid_t) -> UInt64? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
              info.pbi_start_tvsec > 0 else { return nil }
        return info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec
    }

    static func attr(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, key as CFString, &result) == .success else { return nil }
        return result
    }
    static func rect(_ node: AXUIElement) -> CGRect? {
        var point = CGPoint.zero, size = CGSize.zero
        guard let p = attr(node, "AXPosition"), let s = attr(node, "AXSize"),
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID(),
              AXValueGetValue(p as! AXValue, .cgPoint, &point),
              AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
        return CGRect(origin: point, size: size)
    }

    // Only walk the focused window. Never request AXValue from text inputs.
    static func controls(pid: pid_t, frame: CGRect, visit: ((AXUIElement, [String:Any]) -> Void)? = nil) -> ([[String:Any]], Bool) {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        func enabled(_ node: AXUIElement, role: String) -> Bool {
            if let flag = attr(node, "AXEnabled") as? Bool { return flag }
            if role == "AXScrollArea" { return true }
            // TextEdit omits AXEnabled. Check editability without reading the document.
            guard role == "AXTextArea" else { return false }
            var writable = DarwinBoolean(false)
            return AXUIElementIsAttributeSettable(node, kAXValueAttribute as CFString, &writable) == .success
                && writable.boolValue
        }
        // A visible rectangle can still be covered by another control in this window.
        func hit(_ node: AXUIElement, at rect: CGRect) -> Bool {
            var current: AXUIElement?
            guard AXUIElementCopyElementAtPosition(app, Float(rect.midX.rounded(.down)), Float(rect.midY.rounded(.down)), &current) == .success else { return false }
            for _ in 0..<5 {
                guard let candidate = current else { return false }
                if CFEqual(candidate,node) { return true }
                guard let parent = attr(candidate,"AXParent"), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return false }
                current = (parent as! AXUIElement)
            }
            return false
        }
        guard let raw = attr(app,"AXFocusedWindow"), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return ([],false) }
        let window = raw as! AXUIElement
        guard rect(window) == frame else { return ([],false) }
        let roles: Set<String> = ["AXButton","AXRadioButton","AXCheckBox","AXTextField","AXTextArea","AXPopUpButton","AXScrollArea"]
        var queue = [window], index = 0, items = [[String:Any]](), secure = false
        let deadline = ProcessInfo.processInfo.systemUptime + 0.65
        while index < queue.count && ProcessInfo.processInfo.systemUptime < deadline {
            let node = queue[index]
            index += 1
            var owner: pid_t = 0
            guard AXUIElementGetPid(node,&owner) == .success, owner == pid else { continue }
            if attr(node,"AXSubrole") as? String == "AXSecureTextField" || attr(node,"AXProtectedContent") as? Bool == true {
                secure = true
                continue
            }
            if queue.count < 600, let children = attr(node,"AXChildren") as? [AXUIElement] {
                queue.append(contentsOf: children.prefix(600-queue.count))
            }
            guard items.count < 40, let role = attr(node,"AXRole") as? String, roles.contains(role),
                  enabled(node, role: role), let r = rect(node), !r.isEmpty, frame.contains(r) else { continue }
            let name = ["AXTitle","AXDescription","AXPlaceholderValue"].compactMap { attr(node,$0) as? String }.first { !$0.isEmpty }
            let fallback = ["AXTextArea": "文本编辑区", "AXScrollArea": "滚动区域"]
            guard let name = name ?? fallback[role], name.count <= 90, hit(node, at:r) else { continue }
            var item: [String:Any] = ["role":role,"name":name,"bounds":[r.minX,r.minY,r.width,r.height],
                                     "focused":attr(node,"AXFocused") as? Bool == true]
            if ["AXCheckBox","AXRadioButton"].contains(role), let state = attr(node,"AXValue") as? NSNumber {
                item["selected"] = state.boolValue
            }
            var names: CFArray?
            if role != "AXScrollArea", AXUIElementCopyActionNames(node, &names) == .success,
               let secondary = (names as? [String])?.filter({ $0.hasPrefix("AX") }),
               !secondary.isEmpty { item["actions"] = Array(secondary.prefix(8)) }
            visit?(node, item)
            items.append(item)
        }
        return (items,secure)
    }

    // Resolve again in the focused window. Handles never cross the process boundary.
    static func edit(_ request: [String:Any], pid: pid_t, bundle: String, frame: CGRect,
                     focused: () -> Bool) -> Bool {
        guard let target = request["control"] as? [String:Any],
              let fence = request["fence"] as? String, let generation = request["generation"] as? String,
              let grant = try? JSONSerialization.jsonObject(with: Data(generation.utf8)) as? [String:Any],
              let expiry = grant["expires"] as? Double, grant["observe"] as? Bool == true,
              let command = grant["command"] as? String, !command.hasPrefix("phone:") else { return false }
        if grant["autonomous"] as? Bool == true {
            guard let blocked = grant["blocked"] as? [String],
                  !blocked.contains(where: { $0.caseInsensitiveCompare(bundle) == .orderedSame }) else { return false }
        } else if grant["pid"] as? Int32 != pid || grant["bundle"] as? String != bundle { return false }
        var matches = [AXUIElement]()
        let (_, protected) = controls(pid: pid, frame: frame) { node, item in
            if NSDictionary(dictionary: item).isEqual(to: target) { matches.append(node) }
        }
        guard !protected, matches.count == 1, let node = matches.first else { return false }
        func active() -> Bool {
            focused() && Date().timeIntervalSince1970 * 1000 < expiry &&
                (try? String(contentsOfFile: fence, encoding: .utf8)) == generation &&
                attr(node, "AXSubrole") as? String != "AXSecureTextField" &&
                attr(node, "AXProtectedContent") as? Bool != true
        }
        guard target["role"] as? String != "AXScrollArea" else { return false }
        func focus() -> Bool {
            if attr(node, "AXFocused") as? Bool == true { return active() }
            var writable = DarwinBoolean(false)
            guard AXUIElementIsAttributeSettable(node, kAXFocusedAttribute as CFString, &writable) == .success,
                  writable.boolValue, active() else { return false }
            return AXUIElementSetAttributeValue(node, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success
        }
        if request["edit"] as? String == "focus_element" { return focus() }
        if let action = request["secondary"] as? String {
            guard (target["actions"] as? [String])?.contains(action) == true, active() else { return false }
            return AXUIElementPerformAction(node, action as CFString) == .success
        }
        guard let role = target["role"] as? String, ["AXTextArea","AXTextField"].contains(role),
              let text = request["text"] as? String, active() else { return false }
        if request["edit"] as? String == "type" {
            // Focus can replace a field. Never redirect typed content to a different node.
            let selectedText = kAXSelectedTextAttribute as CFString
            var writable = DarwinBoolean(false)
            let app = AXUIElementCreateApplication(pid)
            guard !text.isEmpty, active(), focus(), active(),
                  let current = attr(app, "AXFocusedUIElement"), CFEqual(node, current),
                  AXUIElementIsAttributeSettable(node, selectedText, &writable) == .success,
                  writable.boolValue, active() else { return false }
            return AXUIElementSetAttributeValue(node, selectedText, text as CFString) == .success
        }
        if request["edit"] as? String == "set_value" {
            // Some document editors accept AXValue but don't mark the document edited.
            // Replace the selection through the editor's text insertion path instead.
            if role == "AXTextArea" {
                guard let length = attr(node, "AXNumberOfCharacters") as? Int else { return false }
                var entire = CFRange(location:0, length:length)
                guard let range = AXValueCreate(.cfRange, &entire), active(),
                      AXUIElementSetAttributeValue(node, kAXSelectedTextRangeAttribute as CFString, range) == .success,
                      active() else { return false }
                return AXUIElementSetAttributeValue(node, kAXSelectedTextAttribute as CFString, text as CFString) == .success
            }
            return AXUIElementSetAttributeValue(node, kAXValueAttribute as CFString, text as CFString) == .success
        }
        // AX offsets count UTF-16 units. Search locally, never return document contents.
        guard !text.isEmpty, let source = attr(node,"AXValue") as? NSString else { return false }
        let prefix = request["prefix"] as? String ?? "", suffix = request["suffix"] as? String ?? ""
        let needle = prefix + text + suffix
        let hit = source.range(of: needle, options: .literal)
        guard hit.location != NSNotFound, hit.location == source.range(of: needle, options: [.literal,.backwards]).location else { return false }
        var range = CFRange(location:hit.location + prefix.utf16.count, length:text.utf16.count)
        let selection = request["selection"] as? String ?? "text"
        if selection == "cursor_after" { range.location += range.length }
        if selection != "text" { range.length = 0 }
        guard let value = AXValueCreate(.cfRange, &range), active() else { return false }
        return AXUIElementSetAttributeValue(node, kAXSelectedTextRangeAttribute as CFString, value) == .success
    }

    static func recognize(_ image: CGImage, frame: CGRect) throws -> [[String: Any]] {
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        try VNImageRequestHandler(cgImage: image).perform([request])
        var lines = [[String: Any]]()
        for observation in (request.results ?? []).prefix(40) {
            guard let candidate = observation.topCandidates(1).first, candidate.confidence >= 0.5 else { continue }
            let box = observation.boundingBox
            lines.append(["text": String(candidate.string.prefix(90)),
                          "x": Int(frame.minX + box.midX * frame.width),
                          "y": Int(frame.minY + (1 - box.midY) * frame.height)])
        }
        return lines
    }

    // Local-only comparison buffer. Ignore small changes such as a blinking caret.
    static func thumbnail(_ image: CGImage) -> Data? {
        guard let context = CGContext(data: nil, width: 96, height: 64, bitsPerComponent: 8,
            bytesPerRow: 384, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue), let bytes = context.data else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: 96, height: 64))
        return Data(bytes: bytes, count: 384 * 64)
    }

    static func similar(_ a: Data, _ b: Data) -> Bool {
        guard a.count == 384 * 64, b.count == a.count else { return false }
        var changed = 0
        for i in stride(from: 0, to: a.count, by: 4) {
            if (0..<3).contains(where: { abs(Int(a[i+$0]) - Int(b[i+$0])) > 18 }) {
                changed += 1
                if changed > 12 { return false }
            }
        }
        return true
    }

    static func main() async {
        #if OCR_TEST
        let blank = Data(repeating: 0, count: 384 * 64)
        var changed = blank
        changed[0] = 255
        precondition(similar(blank, changed))
        for i in 0..<16 { changed[i*4+1] = 255 }
        precondition(!similar(blank, changed) && !similar(blank, Data()))
        let image = NSImage(size: NSSize(width: 600, height: 300))
        image.lockFocus()
        NSColor.white.setFill()
        NSRect(x: 0, y: 0, width: 600, height: 300).fill()
        let label = "YUKII 85491" as NSString
        let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 42), .foregroundColor: NSColor.black]
        label.draw(at: CGPoint(x: 60, y: 210), withAttributes: attributes)
        image.unlockFocus()
        let lines = try! recognize(image.cgImage(forProposedRect: nil, context: nil, hints: nil)!,
                                 frame: CGRect(x: 100, y: 200, width: 600, height: 300))
        precondition(lines.contains { line in
            (line["text"] as? String)?.contains("85491") == true &&
            (235...355).contains(line["x"] as! Int) && (240...290).contains(line["y"] as! Int)
        })
        print("Synthetic macOS OCR and screen coordinates passed")
        #else
        if CommandLine.arguments.contains("--session") {
            // Keep the main actor available for AppKit between requests.
            while let line = await Task.detached(operation: { readLine() }).value {
                let args = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String:Any] ?? [:]
                var reply: [String:Any] = ["ok":false]
                if let id = args["id"] as? Int {
                    reply["id"] = id
                    if authorizedRead(args), let value = await observe(args), authorizedRead(args) {
                        reply["ok"] = true
                        reply["value"] = value
                    }
                }
                guard var data = try? JSONSerialization.data(withJSONObject: reply) else { return }
                data.append(10)
                FileHandle.standardOutput.write(data)
            }
            return
        }
        guard let args = try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [String:Any] else { return }
        let value: Any?
        if args["open"] as? Bool == true {
            value = await ApplicationLauncher.run(args)
        } else {
            value = await observe(args)
        }
        guard let value, let data = try? JSONSerialization.data(withJSONObject:["ok":true,"value":value]) else { return }
        FileHandle.standardOutput.write(data)
        #endif
    }

    #if !OCR_TEST
    // A resident reader has no edit, launch, OCR or screenshot commands.
    static func authorizedRead(_ args: [String:Any]) -> Bool {
        guard args["controlsOnly"] as? Bool == true, args["includeText"] as? Bool == false,
              args["open"] == nil, args["edit"] == nil, args["visual"] == nil,
              let pid = args["pid"] as? Int32, pid > 0, let bundle = args["bundle"] as? String,
              let path = args["fence"] as? String, let generation = args["generation"] as? String,
              (try? String(contentsOfFile: path, encoding: .utf8)) == generation,
              let grant = try? JSONSerialization.jsonObject(with: Data(generation.utf8)) as? [String:Any],
              let command = grant["command"] as? String, !command.hasPrefix("phone:"),
              grant["observe"] as? Bool == true, let expiry = grant["expires"] as? Double,
              Date().timeIntervalSince1970 * 1000 < expiry else { return false }
        if grant["autonomous"] as? Bool == true {
            guard let blocked = grant["blocked"] as? [String] else { return false }
            return !blocked.contains { $0.caseInsensitiveCompare(bundle) == .orderedSame }
        }
        return grant["pid"] as? Int32 == pid && grant["bundle"] as? String == bundle
    }

    static func observe(_ args: [String:Any]) async -> Any? {
        guard #available(macOS 14, *), CGPreflightScreenCaptureAccess(),
              let pid = args["pid"] as? Int32, let bundle = args["bundle"] as? String else { return nil }
        func focused() -> Bool {
            let app = NSWorkspace.shared.frontmostApplication
            return app?.processIdentifier == pid && app?.bundleIdentifier == bundle
        }
        // Only expose flags for the same focused window. Never request its document URL or title.
        func windowState(_ frame: CGRect) -> [String:Bool] {
            let app = AXUIElementCreateApplication(pid)
            guard let raw = attr(app, "AXFocusedWindow"), CFGetTypeID(raw) == AXUIElementGetTypeID(),
                  rect(raw as! AXUIElement) == frame else { return [:] }
            let node = raw as! AXUIElement
            var flags = [String:Bool]()
            let children = attr(node, "AXChildren") as? [AXUIElement]
            let sheet = children?.contains { attr($0, "AXRole") as? String == "AXSheet" }
            if sheet == true || attr(node,"AXRole") as? String == "AXSheet" ||
               attr(node,"AXModal") as? Bool == true {
                flags["modal"] = true
            } else if sheet == false, attr(node,"AXModal") as? Bool == false {
                flags["modal"] = false
            }
            flags["edited"] = attr(node,"AXEdited") as? Bool
            // AppKit exposes the unsaved dot on the close button of standard document windows.
            if flags["edited"] == nil, let close = attr(node, "AXCloseButton"),
               CFGetTypeID(close) == AXUIElementGetTypeID() {
                flags["edited"] = attr(close as! AXUIElement, "AXEdited") as? Bool
            }
            return flags
        }
        func target() async throws -> SCWindow? {
            let list = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            // Multiple documents may be open. Reject overlapping candidates with identical bounds.
            let app = AXUIElementCreateApplication(pid)
            guard let raw = attr(app, "AXFocusedWindow"), CFGetTypeID(raw) == AXUIElementGetTypeID(),
                  let bounds = rect(raw as! AXUIElement) else { return nil }
            let windows = list.windows.filter {
                $0.windowLayer == 0 && $0.owningApplication?.processID == pid && $0.frame == bounds
            }
            guard focused(), windows.count == 1, let window = windows.first,
                  window.owningApplication?.bundleIdentifier == bundle,
                  CGDisplayBounds(CGMainDisplayID()).contains(window.frame) else { return nil }
            return window
        }
        do {
            guard focused(), let window = try await target() else { return nil }
            let frame = window.frame
            if args["edit"] != nil {
                guard args["window"] as? UInt32 == window.windowID, args["launch"] as? UInt64 == startTime(pid) else { return nil }
                let executed = edit(args, pid: pid, bundle: bundle, frame: frame, focused: focused)
                return ["executed": executed]
            }
            let config = SCStreamConfiguration()
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            let visual = args["visual"] as? Bool == true
            let (items, secure) = visual ? ([], false) : controls(pid: pid, frame: frame)
            if secure { return nil }
            // Preserve Retina detail for small document text. Keep OCR buffers bounded.
            let longest = max(frame.width, frame.height)
            let scale = visual ? min(1, 1280 / longest) : min(2, 3072 / longest)
            config.width = Int(frame.width * scale)
            config.height = Int(frame.height * scale)
            func snapshot() async throws -> CGImage {
                try await SCScreenshotManager.captureImage(
                    contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
            }
            let result: Any
            if visual {
                let checking = args["check"] as? Bool == true
                func authorized() -> Bool {
                    guard focused(), let path = args["fence"] as? String,
                          let generation = args["generation"] as? String,
                          let expiry = args["expires"] as? Double,
                          Date().timeIntervalSince1970 * 1000 < expiry else { return false }
                    return (try? String(contentsOfFile: path, encoding: .utf8)) == generation
                }
                // Local identity only. No window title, document path or AX content leaves this check.
                guard authorized(), let processStart = startTime(pid) else { return nil }
                let context = String(processStart) + "-" + String(describing: windowState(frame)["modal"])
                if args["identityOnly"] as? Bool == true {
                    let app = AXUIElementCreateApplication(pid)
                    guard let expected = args["context"] as? String, authorized(),
                          let raw = attr(app, "AXFocusedUIElement"), CFGetTypeID(raw) == AXUIElementGetTypeID()
                    else { return nil }
                    let field = raw as! AXUIElement
                    guard attr(field, "AXSubrole") as? String != "AXSecureTextField",
                          attr(field, "AXProtectedContent") as? Bool != true else { return nil }
                    result = expected == context && args["window"] as? UInt32 == window.windowID &&
                        args["bounds"] as? [Double] == [frame.minX, frame.minY, frame.width, frame.height]
                } else if checking {
                    if let expected = args["context"] as? String, expected != context { return false }
                    guard args["window"] as? UInt32 == window.windowID,
                          args["bounds"] as? [Double] == [frame.minX, frame.minY, frame.width, frame.height],
                          let encoded = args["thumbnail"] as? String, let expected = Data(base64Encoded: encoded),
                          authorized(), let current = thumbnail(try await snapshot()), authorized() else { return nil }
                    let prior = args["state"] as? [String:Bool]
                    result = similar(expected, current) && (prior == nil || prior == windowState(frame))
                } else {
                    // Require three matching samples, bounded even for video or endless animation.
                    var anchor: Data?, stable = 0
                    var selected: CGImage?
                    for attempt in 0..<8 {
                        if attempt > 0 { try await Task.sleep(nanoseconds: 100_000_000) }
                        guard authorized(), let current = try await target(), current.windowID == window.windowID,
                              current.frame == frame, authorized() else { return nil }
                        let sample = try await snapshot()
                        guard let pixels = thumbnail(sample), authorized() else { return nil }
                        if let anchor, similar(anchor, pixels) {
                            stable += 1
                        } else {
                            anchor = pixels
                            stable = 1
                        }
                        if stable == 3 { selected = sample; break }
                    }
                    guard let image = selected, let pixels = thumbnail(image) else {
                        return ["unstable": true]
                    }
                    guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.8]),
                          jpeg.count <= 700000 else { return nil }
                    var payload = ["context":context, "thumbnail": pixels.base64EncodedString(), "jpeg": jpeg.base64EncodedString(), "window": window.windowID,
                              "bounds": [frame.minX, frame.minY, frame.width, frame.height]] as [String: Any]
                    // A screenshot grant alone never enables accessibility metadata.
                    if args["includeControls"] as? Bool == true {
                        guard authorized(), let launch = startTime(pid) else { return nil }
                        let (controls, protected) = controls(pid: pid, frame: frame)
                        guard !protected, authorized() else { return nil }
                        payload["state"] = windowState(frame)
                        payload["controls"] = controls
                        payload["launch"] = launch
                    }
                    result = payload
                }
            } else {
                guard let launched = startTime(pid) else { return nil }
                let skipCapture = args["controlsOnly"] as? Bool == true ||
                    (!items.isEmpty && args["includeText"] as? Bool != true)
                var lines = [[String:Any]]()
                if !skipCapture {
                    let image = try await snapshot()
                    // Vision performs synchronous work and may call back onto the main queue.
                    lines = try recognize(image, frame: frame)
                }
                result = ["state":windowState(frame), "lines":lines, "controls":items,"window":window.windowID,
                          "launch":launched,
                          "bounds":[frame.minX, frame.minY, frame.width, frame.height]] as [String:Any]
            }
            guard let current = try await target(), current.windowID == window.windowID,
                  current.frame == frame else { return nil }
            return result
        } catch { return nil }
    }
    #endif
}
