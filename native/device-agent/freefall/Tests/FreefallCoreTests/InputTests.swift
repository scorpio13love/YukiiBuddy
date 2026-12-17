import Testing
import FreefallClient
@testable import YukiiInput

@Test func shortcutForms() throws {
    let args: [[String:Any]] = [
        ["key":"cmd+shift+g"], ["key":"⌘⇧G"], ["key":"g","command":true,"shift":true]
    ]
    for var request in args {
        request["action"] = "key"
        let events = try inputPlan(request)
        #expect(events.filter { $0.kind == .keyDown }.compactMap { $0.key } == ["cmd","shift","g"])
        let recorder = RecordingPoster()
        #expect(throws: InputFailure.stopped) {
            try dispatch(events, to: 42, poster: recorder) { recorder.log.count < 2 }
        }
        #expect(recorder.log.map { $0.0.kind } == [.keyDown,.keyDown,.keyUp,.keyUp])
        #expect(recorder.log.compactMap { $0.0.key } == ["cmd","shift","shift","cmd"])
    }
}
