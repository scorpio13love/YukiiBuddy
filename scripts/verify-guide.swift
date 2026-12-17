import AppKit

// Test only the helper's geometry. Do not read titles, screen pixels or input devices.
let original = NSWorkspace.shared.frontmostApplication?.processIdentifier
let guide = Process()
let pipe = Pipe()
guide.standardInput = pipe
guide.executableURL = URL(fileURLWithPath:"native/device-agent/target/release/yukii-automation-guide")
try guide.run()
defer { if guide.isRunning { guide.terminate() } }
func visible() -> Int {
    let list = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String:Any]]
    return list?.filter { $0[kCGWindowOwnerPID as String] as? Int32 == guide.processIdentifier }.count ?? 0
}
func expect(_ count:Int) throws {
    for _ in 0..<35 {
        if visible() == count && NSWorkspace.shared.frontmostApplication?.processIdentifier == original { return }
        Thread.sleep(forTimeInterval:0.05)
    }
    throw NSError(domain:"Guide expected \(count) windows and unchanged focus, got \(visible())",code:1)
}
try expect(1)
pipe.fileHandleForWriting.write(Data("{\"action\":\"click\",\"x\":300,\"y\":300}\n".utf8))
try expect(2)
try expect(1)
try pipe.fileHandleForWriting.close()
guide.waitUntilExit()
try expect(0)
print("Non-activating guide, disappearing highlight and teardown passed")
