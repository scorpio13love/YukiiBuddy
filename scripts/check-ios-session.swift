import Foundation

@main
struct SessionCheck {
    @MainActor static func main() throws {
        let decoder = JSONDecoder()
        // Rename only the visible label. Gateway source identity must survive a round trip.
        let quoted = try decoder.decode(Reference.self,from:Data(#"{"replyID":"r","source":"作品 · 简报"}"#.utf8))
        precondition(quoted.label == "回复 · 简报")
        let encoded = try JSONEncoder().encode(quoted)
        let restoredQuote = try decoder.decode(Reference.self,from:encoded)
        precondition(restoredQuote.source == "作品 · 简报" && restoredQuote.replyID == "r")
        let root = Access(origin:URL(string:"https://example.invalid")!,pin:nil,cookie:"test",sid:"a",binding:UUID().uuidString)
        let session = Session(access:root)
        var plans = Timeline()
        func planEvent(_ payload:String, run:String = "p") throws {
            try plans.apply(decoder.decode(Envelope.self,from:Data("""
            {"sessionId":"a","seq":\(plans.seq+1),"event":{"runId":"\(run)","payload":\(payload)}}
            """.utf8)))
        }
        try planEvent(#"{"type":"message.user","mode":"plan","text":"预算"}"#)
        precondition(plans.turns[0].isPlanning)
        session.preparePlanAdjustment(plans.turns[0])
        precondition(session.intent == "plan" && session.draft.contains("整理"))
        try planEvent(#"{"type":"plan.ready","steps":["计算","核对"]}"#)
        session.draft = "保留草稿"
        session.preparePlanAdjustment(plans.turns[0])
        precondition(session.draft == "保留草稿")
        session.clearDraft()
        session.preparePlanAdjustment(plans.turns[0])
        precondition(session.draft.contains("调整"))
        session.clearDraft()
        try planEvent(#"{"type":"message.user","planId":"p","mode":"default"}"#,run:"e")
        precondition(plans.turns[1].planId == "p" && !plans.turns[1].isPlanning)
        try planEvent(#"{"type":"plan.invalidated"}"#)
        precondition(plans.turns[0].planInvalidated)
        for status in ["in_progress","completed"] {
            try planEvent(#"{"type":"tool.start","callId":"\#(status)","name":"update_plan"}"#,run:"e")
            try planEvent(#"{"type":"tool.result","callId":"\#(status)","isError":false,"result":"{\"ok\":true,\"value\":{\"plan\":[{\"step\":\"核对\",\"status\":\"\#(status)\"}]}}"}"#,run:"e")
            precondition(plans.turns[1].progress.map(\.status) == [status])
        }
        let other = Conversation(id:"b",title:"Second",archived:false)
        func event(_ id:String,_ n:Int) throws -> Envelope {
            try decoder.decode(Envelope.self,from:Data("""
            {"sessionId":"\(id)","seq":\(n),"event":{"runId":"\(id)","payload":{"type":"message.delta","text":"\(id)"}}}
            """.utf8))
        }
        session.draft = "/computer test"
        session.deferSend()
        precondition(session.deadline == nil)
        session.draft = "pending"
        session.deferSend()
        precondition(session.deadline != nil)
        session.expireDeferred()
        precondition(session.deadline == nil && session.draft == "pending")
        session.deferSend()
        session.draft = "edited"
        precondition(session.deadline == nil)
        session.deferSend()
        session.select(other)
        precondition(session.deadline == nil)
        session.select(nil)
        precondition(session.draft == "edited" && session.deadline == nil)
        session.draft = "first"
        session.positions = [2]
        session.refs = [try decoder.decode(Reference.self,from:Data(#"{"id":"demo","version":"1","title":"简报"}"#.utf8))]
        session.intent = "goal"
        try session.timeline.apply(event("a",1))
        session.select(other)
        precondition(session.draft.isEmpty && session.timeline.seq == 0 && session.refs.isEmpty && session.intent == "send")
        let restored = Session(access:root)
        precondition(restored.positions == [2] && session.positions.isEmpty)
        precondition(restored.draft == "first" && restored.refs.first?.label == "简报" && restored.intent == "goal")
        precondition(restored.deadline == nil && restored.timeline.seq == 0)
        precondition(restored.hasDraft)
        restored.clearDraft()
        precondition(!restored.hasDraft && restored.positions.isEmpty)
        try planEvent(#"{"type":"message.user","mode":"default","text":"讨论"}"#,run:"auto")
        try planEvent(#"{"type":"plan.entered"}"#,run:"auto")
        try planEvent(#"{"type":"plan.question","question":"场地？","options":["室内","户外"]}"#,run:"auto")
        precondition(plans.turns.last!.isPlanning && plans.turns.last!.options == ["室内","户外"])
        try planEvent(###"{"type":"plan.ready","title":"预算","steps":[],"markdown":"## 预算","version":2}"###,run:"revision")
        precondition(plans.turns.last!.document == "## 预算" && plans.turns.last!.documentVersion == 2)
        restored.intent = "plan"
        precondition(restored.hasDraft)
        restored.clearDraft()
        precondition(Session(access:root).draft.isEmpty)
        session.draft = "second"
        try session.timeline.apply(event("b",1))
        try session.timeline.apply(event("b",2))
        session.select(nil)
        precondition(session.draft == "first" && session.timeline.seq == 1 && session.refs.first?.label == "简报" && session.intent == "goal")
        do {
            try session.timeline.apply(event("b",2))
            fatalError("Unexpected cross-session delta")
        } catch ConnectionError.invalid {}
        try session.timeline.apply(event("a",1))
        try session.timeline.apply(event("a",2))
        precondition(session.timeline.turns.first?.answer == "aa")
        session.select(other)
        precondition(session.draft == "second" && session.timeline.turns.first?.answer == "bb")
        session.select(nil,revoked:true)
        session.select(other)
        precondition(session.draft.isEmpty && session.timeline.seq == 0 && session.refs.isEmpty && session.intent == "send")
        print("Swift draft, cursor, late delivery and revocation checks passed")
    }
}
