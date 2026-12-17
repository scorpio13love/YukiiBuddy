import AppKit

// Resolve installed applications only. Folder shortcuts and arbitrary launch URLs
// from Freefall's general-purpose resolver are deliberately not exposed here.
enum ApplicationLauncher {
    static func resolve(_ name: String) -> URL? {
        guard !name.isEmpty, !name.contains("/"), !name.contains(":") else { return nil }
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        let list: (String) -> [String] = { (try? fm.contentsOfDirectory(atPath: $0)) ?? [] }
        if case let .app(path)? = OpenTarget.resolve(name, home: home, isFolder: {_ in false}, list: list) {
            return URL(fileURLWithPath:path)
        }
        // Also accept localized Finder names and exact bundle identifiers.
        var matches: [URL] = []
        for dir in OpenTarget.appDirectories(home: home) {
            for item in list(dir) where item.lowercased().hasSuffix(".app") {
                let url = URL(fileURLWithPath:dir).appendingPathComponent(item)
                if fm.displayName(atPath:url.path).localizedCaseInsensitiveCompare(name) == .orderedSame ||
                    Bundle(url:url)?.bundleIdentifier == name { matches.append(url) }
            }
        }
        return matches.count == 1 ? matches.first : nil
    }

    // Insert literal document text without synthesizing Return or using the clipboard.
    static func insert(_ text: String, pid: pid_t, bundle: String, active: () -> Bool) -> Bool {
        guard pid > 0, !text.isEmpty,
              NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == bundle else { return false }
        let target = AXUIElementCreateApplication(pid)
        guard frontmost(target) else { return false }
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(target, kAXFocusedUIElementAttribute as CFString, &raw) == .success,
              let element = raw, CFGetTypeID(element) == AXUIElementGetTypeID() else { return false }
        let field = element as! AXUIElement
        var owner: pid_t = 0
        var role: CFTypeRef?
        guard AXUIElementGetPid(field, &owner) == .success, owner == pid,
              AXUIElementCopyAttributeValue(field, kAXRoleAttribute as CFString, &role) == .success,
              role as? String == "AXTextArea", active(), frontmost(target) else { return false }
        return AXUIElementSetAttributeValue(field, kAXSelectedTextAttribute as CFString, text as CFString) == .success
    }

    static func run(_ args: [String:Any]) async -> [String:Any]? {
        guard let fence = args["fence"] as? String,
              let generation = args["generation"] as? String,
              let data = generation.data(using:.utf8),
              let lease = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let expiry = lease["expires"] as? Double else { return nil }
        func active() -> Bool {
            Date().timeIntervalSince1970 * 1000 < expiry &&
              (try? String(contentsOfFile:fence, encoding:.utf8)) == generation
        }
        if args["listApps"] as? Bool == true {
            guard active(), lease["autonomous"] as? Bool == true, lease["observe"] as? Bool == true,
                  let command = lease["command"] as? String, !command.hasPrefix("phone:"),
                  lease["isolatedBundle"] == nil, let blocked = lease["blocked"] as? [String] else { return nil }
            var seen = Set<String>()
            var apps = [[String:String]]()
            for app in NSWorkspace.shared.runningApplications {
                guard app.activationPolicy == .regular, !app.isTerminated,
                      let id = app.bundleIdentifier, let name = app.localizedName,
                      !blocked.contains(where: { $0.caseInsensitiveCompare(id) == .orderedSame }),
                      seen.insert(id.lowercased()).inserted else { continue }
                apps.append(["name": name, "bundle": id])
            }
            guard active() else { return nil }
            return ["apps": apps]
        }
        guard let name = args["app"] as? String else { return nil }
        if let text = args["insert"] as? String, let pid = args["pid"] as? Int32 {
            if lease["autonomous"] as? Bool == true {
                guard let blocked = lease["blocked"] as? [String],
                      !blocked.contains(where: { $0.caseInsensitiveCompare(name) == .orderedSame }) else { return nil }
            } else {
                guard lease["pid"] as? Int32 == pid, lease["bundle"] as? String == name else { return nil }
            }
            return ["executed": insert(text, pid: pid, bundle: name, active: active)]
        }
        guard active(), lease["autonomous"] as? Bool == true,
              let blocked = lease["blocked"] as? [String], let url = resolve(name),
              url.standardizedFileURL == url.resolvingSymlinksInPath().standardizedFileURL,
              let id = Bundle(url:url)?.bundleIdentifier else { return nil }
        guard !blocked.contains(where: { $0.caseInsensitiveCompare(id) == .orderedSame }) else {
            return ["blocked":true]
        }
        // Inspect an existing instance without sending it a reopen event (which can create a window).
        if args["preferRunning"] as? Bool == true, args["document"] == nil, lease["isolatedBundle"] == nil {
            let running = NSRunningApplication.runningApplications(withBundleIdentifier: id)
                .filter { !$0.isTerminated && $0.bundleURL?.path == url.path }
            if !running.isEmpty {
                let front = running.first { $0.isActive }
                guard let app = front ?? (running.count == 1 ? running.first : nil), active(),
                      app.isActive || app.activate(options: []) else { return nil }
                return await focused(app, id: id, active: active)
            }
        }
        let config = NSWorkspace.OpenConfiguration()
        if args["document"] == nil, let pid = args["previous"] as? Int32,
           let prior = NSRunningApplication(processIdentifier:pid), prior.bundleIdentifier == id,
           prior.bundleURL?.path == url.path, active(), prior.activate(options:[]) {
            return await focused(prior, id:id, active:active)
        }
        #if YUKII_TEST_DESKTOP
        if let isolated = lease["isolatedBundle"] as? String {
            guard id == isolated else { return ["blocked":true] }
            // Benchmark only. Never attach to an unrelated running instance.
            let instances = NSRunningApplication.runningApplications(withBundleIdentifier: id)
            if let previous = args["previous"] as? Int32, previous > 0 {
                guard instances.count == 1, instances.first?.processIdentifier == previous else { return nil }
            } else if !instances.isEmpty { return nil }
            config.arguments = ["-ApplePersistenceIgnoreState", "YES"]
        }
        #endif
        config.activates = true
        config.promptsUserIfNeeded = false
        let workspace = NSWorkspace.shared
        let app: NSRunningApplication
        do {
            guard active() else { return nil }
            if let document = args["document"] as? String {
                let file = URL(fileURLWithPath:document)
                // Foundation may drop /private from a canonical /private/var path.
                guard let canonical = realpath(document, nil) else { return nil }
                defer { free(canonical) }
                guard String(cString: canonical) == document else { return nil }
                app = try await workspace.open([file], withApplicationAt:url, configuration:config)
            } else {
                app = try await workspace.openApplication(at:url, configuration:config)
            }
        } catch { return nil }
        #if YUKII_TEST_DESKTOP
        if lease["isolatedBundle"] != nil, let previous = args["previous"] as? Int32,
           previous > 0, app.processIdentifier != previous { return nil }
        #endif
        guard active(), app.bundleIdentifier == id, app.bundleURL?.path == url.path else { return nil }
        _ = app.activate(options:[])
        return await focused(app, id:id, active:active)
    }

    // System-wide AX queries may time out even when the target app is responsive.
    static func frontmost(_ target: AXUIElement) -> Bool {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(target, kAXFrontmostAttribute as CFString, &value) == .success &&
            value as? Bool == true
    }

    // NSWorkspace can cache the foreground app for the lifetime of a CLI run loop.
    static func focused(_ app: NSRunningApplication, id:String, active:()->Bool) async -> [String:Any]? {
        let target = AXUIElementCreateApplication(app.processIdentifier)
        for _ in 0..<60 {
            guard active() else { return nil }
            if !app.isTerminated, frontmost(target) {
                return ["pid":app.processIdentifier, "bundle":id]
            }
            try? await Task.sleep(nanoseconds:50_000_000)
        }
        return nil
    }
}
