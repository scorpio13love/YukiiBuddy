import Foundation
import BuddyCore

func equal<T: Equatable>(_ a:T,_ b:T) { precondition(a == b) }
func rejects<T>(_ action:@autoclosure () throws -> T) {
    do { _ = try action(); fatalError("Expected error") } catch {}
}
@main

struct ClientTests {
    static func testGatewayList() throws {
        let token = String(repeating:"a",count:64)
        let tokenLink = try Invite.link(address:"https://example.com/api",code:token)
        equal(try Invite(tokenLink).origin.absoluteString,"https://example.com")
        rejects(try Invite.link(address:"https://example.com",code:String(token.dropLast())))
        let code = "abcdef0123456789abcd"
        let link = try Invite.link(address: "https://example.com:4433/api/", code: code)
        equal(try Invite(link).origin.absoluteString, "https://example.com:4433")
        for bad in ["http://example.com","https://user@example.com","https://example.com/#other","https://example.com/private"] {
            rejects(try Invite.link(address: bad, code: code))
        }
        func fixture(_ host: String, _ id: String) throws -> Data {
            try JSONSerialization.data(withJSONObject:[
                "origin":"https://" + host, "sid":"same", "binding":id, "cookie":"fixture-" + id
            ])
        }
        var list = try GatewayList.load(fixture("local.test","a"))
        let first = list.active!
        list.select(try JSONDecoder().decode(Access.self,from:fixture("remote.test","b")))
        list = try GatewayList.load(JSONEncoder().encode(list))
        equal(list.active?.origin.host,"remote.test")
        list.select(first)
        equal(list.entries.count,2)
        equal(list.active?.origin.host,"local.test")
        list.forgetActive()
        equal(list.active == nil,true)
        equal(list.entries.map { $0.origin.host },["remote.test"])
        rejects(try GatewayList.load(Data()))
    }
    static func main() throws {
        if CommandLine.arguments.contains("--contract") { try testContract() }
        try testGatewayList()
        try testInvite()
        try testReplay()
        try testMessageActions()
        try testDiagnostics()
        try testDeliveries()
        try testResumeAtEveryBoundary()
        print("Invite and replay tests passed")
    }
    struct Contract: Decodable {
        let events: [Envelope]
        let view: View
        struct View: Decodable {
            let seq: Int
            let sessionId: String
            let runs: [Run]
        }
        struct Run: Decodable {
            let id, input, status: String
            let usage: Int
            let blocks: [Block]
        }
        struct Block: Decodable {
            let kind: String
            let name, result, text: String?
        }
    }
    static func testContract() throws {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let fixture = try JSONDecoder().decode(Contract.self, from: data)
        var timeline = Timeline()
        for e in fixture.events {
            equal(e.sessionId,fixture.view.sessionId)
            try timeline.apply(e)
            try timeline.apply(e)
        }
        equal(timeline.seq,fixture.view.seq)
        equal(timeline.turns.count,fixture.view.runs.count)
        equal(timeline.tokens,14)
        equal(timeline.tokens,fixture.view.runs.reduce(0) { $0+$1.usage })
        for (turn,run) in zip(timeline.turns,fixture.view.runs) {
            equal(turn.id,run.id)
            equal(turn.input,run.input)
            equal(turn.status,run.status)
            equal(turn.answer,run.blocks.compactMap { $0.text }.joined())
            equal(turn.answer,"收到 ✅")
            let tools=run.blocks.filter { $0.kind=="tool" }
            equal(turn.tools.count,tools.count)
            for (tool,block) in zip(turn.tools,tools) {
                equal(tool.name,block.name)
                equal(tool.result,block.result)
            }
        }
    }
    static func testInvite() throws {
        let code = String(repeating:"a",count:20), pin = String(repeating:"b",count:64)
        let link = try Invite("https://buddy.example:4344/#\(code).\(pin)")
        equal(link.origin.absoluteString,"https://buddy.example:4344")
        equal(link.pin,pin)
        for value in ["http://a/#"+code,"https://a/path#"+code,"https://a/#"+code+".bad","https://user@a/#"+code] {
            rejects(try Invite(value))
        }
    }
    static func testDeliveries() throws {
        var view = Timeline()
        func apply(_ payload:[String:Any]) throws {
            let event:[String:Any] = ["sessionId":"s","seq":view.seq+1,"event":["runId":"r","payload":payload]]
            let data = try JSONSerialization.data(withJSONObject:event)
            try view.apply(JSONDecoder().decode(Envelope.self,from:data))
        }
        for failed in [true,false] {
            let id = String(view.seq)
            try apply(["type":"tool.start","callId":id,"name":"bash"])
            let result = #"{"ok":true,"value":{"status":"completed","exitCode":0,"artifacts":["表.xlsx","表.xlsx","../secret.pdf","run.py","文档.docx"]}}"#
            try apply(["type":"tool.result","callId":id,"result":result,"isError":failed])
            equal(view.turns[0].deliveries,failed ? [] : ["表.xlsx","文档.docx"])
        }
        try apply(["type":"tool.start","callId":"node","name":"write"])
        let remote = #"{"ok":true,"value":{"location":"node","path":"节点.md"}}"#
        try apply(["type":"tool.result","callId":"node","result":remote,"isError":false])
        equal(view.turns[0].nodeDeliveries,["节点.md"])
        equal(view.turns[0].deliveries,["表.xlsx","文档.docx"])
    }
    static func testDiagnostics() throws {
        var view = Timeline()
        let payloads = [
            #"{"type":"context.budget","inputTokens":80,"windowTokens":1024}"#,
            #"{"type":"model.usage","totalTokens":12,"purpose":"summary"}"#,
            #"{"type":"model.usage","totalTokens":30,"model":"test"}"#,
            #"{"type":"run.error","code":"private path/file"}"#,
            #"{"type":"run.error","code":"MODEL_INVALID_TOOL"}"#
        ]
        for (i, payload) in payloads.enumerated() {
            let data = Data("""
            {"sessionId":"s","seq":\(i+1),"event":{"runId":"\(i<4 ? "a":"b")","payload":\(payload)}}
            """.utf8)
            let event = try JSONDecoder().decode(Envelope.self, from:data)
            try view.apply(event)
            try view.apply(event)
        }
        equal(view.turns.map(\.tokens), [42,0])
        equal(view.turns.first?.calls.first?.purpose, "summary")
        equal(view.turns.first?.budget?.input, 80)
        equal(view.turns.last?.budget?.input, nil)
        equal(view.turns.map(\.errorCode), ["UNKNOWN","MODEL_INVALID_TOOL"])
    }
    static func testMessageActions() throws {
        var view = Timeline()
        let prompts = [
            #"{"text":"hello"}"#, #"{"text":"/plan sample"}"#,
            #"{"text":"with file","materials":[{"source":"test"}]}"#,
            #"{"text":"goal","origin":"goal"}"#, #"{"text":"execute","planId":"plan"}"#
        ]
        for (i,prompt) in prompts.enumerated() {
            let user = #"{"type":"message.user","# + prompt.dropFirst()
            for payload in [user,#"{"type":"message.delta","text":"ok"}"#,#"{"type":"run.status","status":"completed"}"#] {
                let data = Data("""
                {"sessionId":"s","seq":\(view.seq+1),"event":{"runId":"\(i)","payload":\(payload)}}
                """.utf8)
                try view.apply(JSONDecoder().decode(Envelope.self,from:data))
            }
        }
        equal(view.turns.map(\.editable), [true,true,true,false,false])
        equal(view.turns.map(\.canRegenerate), [true,false,false,false,false])
        let data = Data(#"{"history":[{"id":12,"turns":1,"updatedAt":1700000000000,"text":"sample","status":"blocked","reason":"missing"}],"next":12}"#.utf8)
        let page = try JSONDecoder().decode(WorkResult.self,from:data)
        equal(page.history?.first?.reason,"missing")
        equal(page.next,12)
    }
    static func testReplay() throws {
        var view = Timeline()
        func event(_ n:Int) throws -> Envelope {
            try JSONDecoder().decode(Envelope.self,from:Data("""
            {"sessionId":"s","seq":\(n),"event":{"runId":"r","payload":{"type":"message.delta","text":"字"}}}
            """.utf8))
        }
        try view.apply(event(1)); try view.apply(event(1))
        rejects(try view.apply(event(3)))
        try view.apply(event(2))
        equal(view.turns[0].answer,"字字")
    }
    static func testResumeAtEveryBoundary() throws {
        let events = try ["B","01 ","B02"," ✅","N01 ","N02"].enumerated().map { i, text in
            try JSONDecoder().decode(Envelope.self,from:Data("""
            {"sessionId":"s","seq":\(i+1),"event":{"runId":"\(i < 4 ? "b" : "n")","payload":{"type":"message.delta","text":"\(text)"}}}
            """.utf8))
        }
        for cut in 0...events.count {
            var view = Timeline()
            for event in events.prefix(cut) { try view.apply(event) }
            if cut + 1 < events.count {
                rejects(try view.apply(events[cut+1]))
                equal(view.seq,cut)
            }
            // Reconnect with an overlapping page, then replay again after another interruption.
            for event in events.dropFirst(max(0,cut-1)) { try view.apply(event) }
            for event in events { try view.apply(event) }
            equal(view.seq,events.count)
            equal(view.turns.map(\.answer),["B01 B02 ✅","N01 N02"])
        }
    }
}
