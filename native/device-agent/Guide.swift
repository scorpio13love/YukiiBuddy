import AppKit
import Speech
import AVFoundation

// Nonactivating controls keep keyboard focus in the working app.
final class Guide {
    let bar = NSPanel()
    let ring = NSPanel()
    let label = NSTextField(labelWithString: "")
    private var step = 0
    var hide: Timer?

    init() {
        for panel in [bar, ring] {
            panel.styleMask = [.borderless, .nonactivatingPanel]
            panel.level = .floating
            panel.hidesOnDeactivate = false
            panel.ignoresMouseEvents = true
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.contentView?.wantsLayer = true
            panel.contentView?.layer?.cornerRadius = 20
        }
        bar.setContentSize(NSSize(width: 290, height: 40))
        bar.contentView?.layer?.backgroundColor = NSColor(white: 0.10, alpha: 0.94).cgColor
        bar.hasShadow = true
        bar.ignoresMouseEvents = false
        let stop = NSButton(title: "停止并接管", target: self, action: #selector(takeOver))
        stop.frame = NSRect(x: 185, y: 5, width: 99, height: 30)
        stop.isBordered = false
        stop.image = NSImage(systemSymbolName: "stop.circle.fill", accessibilityDescription: nil)
        stop.imagePosition = .imageLeading
        stop.contentTintColor = .white
        stop.appearance = NSAppearance(named: .darkAqua)
        stop.toolTip = "紧急停止 ⌃⌥X"
        bar.contentView?.addSubview(stop)
        label.textColor = .white
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.frame = NSRect(x: 19, y: 11, width: 164, height: 19)
        bar.contentView?.addSubview(label)
        ring.setContentSize(NSSize(width: 40, height: 40))
        ring.hasShadow = false
        ring.contentView?.layer?.borderColor = NSColor.systemBlue.cgColor
        ring.contentView?.layer?.borderWidth = 3
        ring.contentView?.layer?.backgroundColor = NSColor.systemBlue.withAlphaComponent(0.14).cgColor
        update([:])
    }

    @objc private func takeOver() {
        emit(["action":"takeover"])
    }

    func update(_ data: [String:Any]) {
        guard let display = NSScreen.screens.first else { return }
        let area = display.visibleFrame
        let actions = ["point":"指示位置", "open":"打开应用", "inspect":"观察窗口", "click":"点击", "move":"移动指针", "drag":"拖动",
                       "scroll":"滚动", "type":"输入文字", "key":"按键"]
        let action = actions[data["action"] as? String ?? ""] ?? "控制中"
        if data["action"] != nil { step += 1 }
        label.stringValue = step == 0 ? "YukiiBuddy  ·  已连接" : "YukiiBuddy  ·  \(step)  \(action)"
        var y = area.maxY - 54
        hide?.invalidate()
        ring.orderOut(nil)
        if let x = data["x"] as? Double, let top = data["y"] as? Double {
            let point = NSPoint(x:x, y:display.frame.maxY-top)
            if display.frame.contains(point) {
                if point.y > y - 24 { y = area.minY + 14 }
                ring.setFrameOrigin(NSPoint(x:point.x-20,y:point.y-20))
                ring.orderFrontRegardless()
                hide = Timer.scheduledTimer(withTimeInterval: data["action"] as? String == "point" ? 2.5 : 0.7, repeats:false) { [weak self] _ in
                    self?.ring.orderOut(nil)
                }
            }
        }
        bar.setFrameOrigin(NSPoint(x:area.midX-145,y:y))
        bar.orderFrontRegardless()
    }
}

func emit(_ event: [String:String]) {
    guard var bytes = try? JSONSerialization.data(withJSONObject:event) else { return }
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}

// Never fall back to server recognition. The renderer receives only the current hypothesis.
final class Dictation {
    let engine = AVAudioEngine()
    let request = SFSpeechAudioBufferRecognitionRequest()
    let recognizer = SFSpeechRecognizer(locale:Locale(identifier:"zh-CN"))
    var task: SFSpeechRecognitionTask?

    func start() {
        guard recognizer?.supportsOnDeviceRecognition == true else { fail("unavailable") }
        AVCaptureDevice.requestAccess(for:.audio) { granted in
            guard granted else { self.fail("microphone") }
            SFSpeechRecognizer.requestAuthorization { status in
                guard status == .authorized else { self.fail("speech") }
                DispatchQueue.main.async { self.listen() }
            }
        }
    }
    func fail(_ code:String) -> Never {
        emit(["error":code])
        exit(1)
    }
    func listen() {
        guard let recognizer, recognizer.isAvailable else { fail("unavailable") }
        let input = engine.inputNode
        let format = input.outputFormat(forBus:0)
        guard format.sampleRate > 0, format.channelCount > 0 else { fail("microphone") }
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        input.installTap(onBus:0,bufferSize:1024,format:format) { buffer,_ in self.request.append(buffer) }
        task = recognizer.recognitionTask(with: request) { result,error in
            if let result {
                emit(["text":String(result.bestTranscription.formattedString.prefix(1000))])
                if result.isFinal { exit(0) }
            }
            if error != nil { self.fail("unavailable") }
        }
        do { try engine.start() } catch { fail("microphone") }
        emit(["status":"listening"])
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let voice = CommandLine.arguments.contains("--voice")
let guide = voice ? nil : Guide()
let dictation = voice ? Dictation() : nil
dictation?.start()
DispatchQueue.global().async {
    while let line = readLine() {
        if let data = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String:Any] {
            DispatchQueue.main.async { guide?.update(data) }
        }
    }
    exit(0)
}
app.run()
