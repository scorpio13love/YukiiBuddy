import AppKit
import FreefallClient
import FreefallCore

let session = CommandLine.arguments.contains("--session")

// The host serializes commands. Readability during dispatch means EOF or a protocol violation.
func connected() -> Bool {
    if !session { return true }
    var input = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
    return poll(&input, 1, 0) == 0
}

func run(_ request: [String: Any]) throws {
    guard let args = request["args"] as? [String: Any],
          let pid = args["target_pid"] as? Int32, pid > 0,
          let bundle = args["target_bundle"] as? String,
          let file = request["fence_file"] as? String,
          let generation = request["generation"] as? String,
          let grant = try JSONSerialization.jsonObject(with: Data(generation.utf8)) as? [String: Any],
          let expiry = grant["expires"] as? Double else { throw InputFailure.stopped }

    if grant["autonomous"] as? Bool == true {
        guard let blocked = grant["blocked"] as? [String],
              !blocked.contains(where: { $0.caseInsensitiveCompare(bundle) == .orderedSame })
        else { throw InputFailure.stopped }
    } else {
        guard grant["pid"] as? Int32 == pid, grant["bundle"] as? String == bundle
        else { throw InputFailure.stopped }
    }
    let target = AXUIElementCreateApplication(pid)
    func active() -> Bool {
        var raw: CFTypeRef?
        return connected() && Date().timeIntervalSince1970 * 1000 < expiry &&
            (try? String(contentsOfFile: file, encoding: .utf8)) == generation &&
            NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == bundle &&
            AXUIElementCopyAttributeValue(target, kAXFrontmostAttribute as CFString, &raw) == .success &&
            raw as? Bool == true
    }
    let events = try inputPlan(args)
    guard active(), CGEventPoster.canPost else { throw InputFailure.stopped }
    // Prefer literal insertion in editable document areas. Posted unicode events can
    // be acknowledged without changing the document, especially with an active IME.
    if args["action"] as? String == "type", let text = args["text"] as? String {
        var raw: CFTypeRef?
        if AXUIElementCopyAttributeValue(target, kAXFocusedUIElementAttribute as CFString, &raw) == .success,
           let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() {
            let field = raw as! AXUIElement
            var owner: pid_t = 0
            var role: CFTypeRef?
            var writable = DarwinBoolean(false)
            let selection = kAXSelectedTextAttribute as CFString
            if AXUIElementGetPid(field, &owner) == .success, owner == pid,
               AXUIElementCopyAttributeValue(field, kAXRoleAttribute as CFString, &role) == .success,
               role as? String == "AXTextArea",
               AXUIElementIsAttributeSettable(field, selection, &writable) == .success, writable.boolValue {
                guard active() else { throw InputFailure.stopped }
                // Never retry a write after an ambiguous AX failure.
                guard AXUIElementSetAttributeValue(field, selection, text as CFString) == .success
                else { throw InputFailure.failed }
                return
            }
        }
    }
    // Resolve before pressing any modifiers, including on non-US layouts.
    for key in events.compactMap({ $0.key }) {
        guard KeyboardLayout.shared.resolveStroke(key) != nil else { throw InputFailure.unsupported }
    }
    try dispatch(events, to: pid, poster: CGEventPoster(), active: active)
}

func respond(_ data: Data) {
    var reply: [String: Any] = [:]
    do {
        guard let request = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw InputFailure.failed }
        if session {
            guard let id = request["id"] as? Int else { throw InputFailure.failed }
            reply["id"] = id
        }
        try run(request)
        reply["ok"] = true
        reply["value"] = ["executed": true]
    } catch {
        reply["ok"] = false
        reply["error"] = (error as? InputFailure ?? .failed).rawValue
    }
    guard var output = try? JSONSerialization.data(withJSONObject: reply) else { return }
    output.append(10)
    FileHandle.standardOutput.write(output)
}

if session {
    while let line = readLine() {
        autoreleasepool { respond(Data(line.utf8)) }
    }
} else {
    respond(FileHandle.standardInput.readDataToEndOfFile())
}
