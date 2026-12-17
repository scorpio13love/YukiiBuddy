import Foundation
import FreefallClient
import FreefallCore

enum InputFailure: String, Error {
    case invalid = "DEVICE_INVALID_KEY_COMBINATION"
    case unsupported = "DEVICE_KEY_UNSUPPORTED"
    case stopped = "DEVICE_STOPPED"
    case failed = "DEVICE_ACTION_FAILED"
}

// Yukii's only translation layer. Existing callers can still pass modifier booleans.
func inputPlan(_ args: [String: Any]) throws -> [OSEvent] {
    let command: Command
    switch args["action"] as? String {
    case "type":
        guard let text = args["text"] as? String, !text.isEmpty,
              !text.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { throw InputFailure.failed }
        command = .type(text: text)
    case "key":
        guard let value = args["key"] as? String else { throw InputFailure.invalid }
        var chord = value.trimmingCharacters(in: .whitespacesAndNewlines)
        for symbol in ["⌘", "⇧", "⌥", "⌃"] {
            chord = chord.replacingOccurrences(of: symbol, with: symbol + "+")
        }
        // Preserve Yukii's existing Delete (forward) and Backspace semantics.
        if chord == "Delete" { chord = "forwarddelete" }
        guard let keys = Keys.parseCombo(chord) else { throw InputFailure.unsupported }
        let main = keys.filter { !Keys.isModifier($0) }
        guard main.count == 1 else { throw InputFailure.invalid }
        var modifiers = keys.filter(Keys.isModifier)
        for name in ["command", "shift", "option", "control"] where args[name] as? Bool == true {
            if let key = Keys.normalize(name), !modifiers.contains(key) { modifiers.append(key) }
        }
        guard Set(modifiers).count == modifiers.count else { throw InputFailure.invalid }
        command = .press(keys: modifiers + main)
    default:
        throw InputFailure.failed
    }
    var held = HeldState()
    return try EventPlanner.plan(command, mapping: nil, held: &held)
}

func dispatch(_ events: [OSEvent], to pid: Int32, poster: EventPoster, active: () -> Bool) throws {
    // Revocation never leaves a modifier held. Only releases may follow a stop.
    var pressed: [String] = []
    defer {
        for key in pressed.reversed() {
            try? poster.post(OSEvent(.keyUp, key: key), to: .process(pid))
        }
    }
    for event in events {
        guard active() else { throw InputFailure.stopped }
        try poster.post(event, to: .process(pid))
        if let key = event.key {
            if event.kind == .keyDown { pressed.append(key) }
            if event.kind == .keyUp { pressed.removeAll { $0 == key } }
        }
    }
}
