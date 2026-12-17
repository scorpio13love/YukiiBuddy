import BuddyCore
import Foundation

@MainActor func run() async throws {
    guard let link = readLine() else { throw ConnectionError.invalid }
    let invite = try Invite(link)
    let pairing = Client(origin:invite.origin,pin:invite.pin)
    defer { pairing.close() }
    let access = try await pairing.pair(invite)
    // Mirror the app: the stream negotiates TLS independently on a fresh connection.
    let client = Client(origin:access.origin,pin:access.pin)
    defer { client.close() }
    if CommandLine.arguments.contains("--approvals") {
        guard access.origin.host == "127.0.0.1" else { throw ConnectionError.invalid }
        FileHandle.standardOutput.write(Data("paired\n".utf8))
        guard readLine() == "ready" else { throw ConnectionError.invalid }
        var view = Timeline(), ids = [String]()
        for allow in [true,false] {
            let file = allow ? "first.txt" : "second.txt"
            try await pairing.send(access,text:"仅调用一次 read 读取 " + file + " 并回答原文。若拒绝则只回答已拒绝，不重试。",id:UUID())
            try await client.stream(access,after:view.seq) { event in
                ids.append(event.event.eventId ?? "")
                try view.apply(event)
                return view.turns.last?.status == "waiting_approval"
            }
            // Reconnect after the request event. The live snapshot must restore the pending action.
            let cursor = view.seq
            var pending: PendingApproval?
            let observer = Task { @MainActor in
                try await client.stream(access,after:cursor,workspace:{ pending = $0.approval }) { _ in false }
            }
            defer { observer.cancel() }
            for _ in 0..<100 {
                if pending != nil { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            guard let request = pending, request.run == view.turns.last?.id,
                  request.name == "read", request.args.contains(file) else { throw ConnectionError.invalid }
            try await pairing.decide(access,sid:access.sid,request:request,allow:allow)
            try await client.stream(access,after:cursor) { event in
                ids.append(event.event.eventId ?? "")
                try view.apply(event)
                return event.event.payload.type == "run.status" && ["completed","failed","waiting_approval"].contains(view.turns.last?.status ?? "")
            }
            guard let turn = view.turns.last, turn.status == "completed",
                  turn.tools.count == 1, turn.tools.first?.failed == !allow else { throw ConnectionError.invalid }
        }
        print(String(decoding:try JSONEncoder().encode([access.sid:ids]),as:UTF8.self))
        return
    }
    let visual = CommandLine.arguments.contains("--mock-vision")
    let uploads = visual || CommandLine.arguments.contains("--uploads")
    if uploads || CommandLine.arguments.contains("--office") {
        guard access.origin.host == "127.0.0.1" else { throw ConnectionError.invalid }
        FileHandle.standardOutput.write(Data("paired\n".utf8))
        guard readLine() == "ready" else { throw ConnectionError.invalid }
        var timeline = Timeline(), ids = [String]()
        if uploads {
            let dir = URL(fileURLWithPath:ProcessInfo.processInfo.environment["TMPDIR"]!)
            var refs = [Reference]()
            for ext in visual ? ["png"] : ["png","pdf","docx","xlsx","pptx"] {
                let name = "input." + ext
                let bytes = try Data(contentsOf:dir.appendingPathComponent(name))
                refs.append(try await client.upload(access,sid:access.sid,name:name,data:bytes,visualModel:visual ? "openai · fixture-vision" : nil))
                FileHandle.standardError.write(Data("Uploaded \(ext) \(bytes.count) bytes\n".utf8))
            }
            let body = String(decoding:try JSONEncoder().encode(refs),as:UTF8.self)
            _ = try await client.work(access,sid:access.sid,body:["action":"send","refs":body,"modeRevision":"0",
                "text":visual ? "描述图片" : "按 PNG、PDF、Word、Excel、PPT 的顺序分别读出五个附件里的六位数字，只输出数字，空格分隔。不要调用工具。",
                "commandId":UUID().uuidString.lowercased()])
        } else {
            try await client.send(access,text:"为春季读书会生成一套本地办公文件，包含两页 PPTX、活动通知 DOCX、预算 XLSX。幻灯片和通知均含春季读书会，表格含预算金额列，数据自行拟定。",id:UUID())
        }
        var granted = false, advertised = false
        for attempt in 0...3 {
            do {
                try await client.stream(access,after:timeline.seq,workspace:{ granted = $0.originals == true; advertised = $0.visualModel != nil }) { event in
                    ids.append(event.event.eventId ?? "")
                    try timeline.apply(event)
                    return ["completed","cancelled","failed","waiting_approval"].contains(timeline.turns.last?.status ?? "")
                }
                break
            } catch {
                if attempt == 3 { throw error }
                try await Task.sleep(for:.seconds(1))
            }
        }
        let count = timeline.turns.last?.deliveries.count ?? 0
        FileHandle.standardError.write(Data("SSE events \(ids.count), deliveries \(count), export \(granted)\n".utf8))

        guard let turn = timeline.turns.last, turn.status == "completed" else { throw ConnectionError.invalid }
        if uploads {
            guard !granted, advertised == visual, turn.references.count == (visual ? 1 : 5), turn.tools.isEmpty else { throw ConnectionError.invalid }
            print(String(decoding:try JSONEncoder().encode([access.sid:ids]),as:UTF8.self))
            print(turn.answer.trimmingCharacters(in:.whitespacesAndNewlines))
            return
        }
        guard granted else { throw ConnectionError.invalid }
        var types = Set<String>()
        let listing = try await client.work(access,sid:access.sid,body:["action":"files"])
        for path in turn.deliveries where listing.files?.contains(path) == true {
            let ext = (path as NSString).pathExtension.lowercased()
            guard ["pptx","docx","xlsx"].contains(ext) else { continue }
            let bytes = try await client.original(access,sid:access.sid,path:path)
            try bytes.write(to:URL(fileURLWithPath:ProcessInfo.processInfo.environment["TMPDIR"]!).appendingPathComponent("verified."+ext))
            types.insert(ext)
        }
        guard types.count == 3 else { throw ConnectionError.invalid }
        print(String(decoding:try JSONEncoder().encode([access.sid:ids]),as:UTF8.self))
        return
    }
    if CommandLine.arguments.contains("--push") {
        guard access.origin.host == "127.0.0.1", try await client.pushAvailable(access) else {
            throw ConnectionError.invalid
        }
        try await client.setPush(access,token:Data(repeating:0xab,count:32))
        var timeline = Timeline()
        try await client.stream(access,after:0) { event in
            try timeline.apply(event)
            return timeline.turns.last?.status == "completed"
        }
        guard timeline.turns.count == 1, timeline.turns.first?.answer == "SSE OK" else {
            throw ConnectionError.invalid
        }
        try await client.setPush(access,token:nil)
        print("Swift push registration, SSE and opt-out passed")
        return
    }
    var choice: SharedModel?
    if CommandLine.arguments.contains("--manage") {
        guard access.origin.host == "127.0.0.1" else { throw ConnectionError.invalid }
        FileHandle.standardOutput.write(Data("paired\n".utf8))
        guard readLine() == "ready" else { throw ConnectionError.invalid }
        var latest: WorkState?
        let observer = Task { @MainActor in
            try await client.stream(access,after:0,workspace:{ latest = $0 }) { _ in false }
        }
        defer { observer.cancel() }
        func waitForChange(_ previous:String?) async throws {
            for _ in 0..<100 {
                if let stamp = latest?.listStamp, stamp != previous { return }
                try await Task.sleep(for:.milliseconds(50))
            }
            throw ConnectionError.gap
        }
        try await waitForChange(nil)
        let first = try await client.work(access,sid:access.sid,body:["action":"files","sort":"name","query":"page-"])
        guard first.total == 105, first.files?.count == 100, first.next == 100 else { throw ConnectionError.invalid }
        let last = try await client.work(access,sid:access.sid,body:["action":"files","sort":"name","query":"page-","offset":"100"])
        guard last.files?.count == 5, last.next == nil, last.files?.last == "page-104.txt" else { throw ConnectionError.invalid }
        let match = try await client.work(access,sid:access.sid,body:["action":"files","query":"PAGE-104"])
        guard match.files == ["page-104.txt"] else { throw ConnectionError.invalid }
        let file = try await client.work(access,sid:access.sid,body:["action":"preview","path":"page-104.txt"])
        guard file.body == "fixture-104" else { throw ConnectionError.invalid }
        choice = latest?.phoneModels?.first
        guard choice != nil else { throw ConnectionError.invalid }
        for (field,value) in [("title","Mobile"),("pinned","true"),("archived","true"),("archived","false"),("pinned","false")] {
            let stamp = latest?.listStamp
            guard let item = try await pairing.directory(access).items.first else { throw ConnectionError.invalid }
            try await pairing.organize(access,item:item,field:field,value:value)
            try await waitForChange(stamp)
            guard let updated = try await pairing.directory(access).items.first,
                  updated.title == "Mobile", latest?.customTitle == "Mobile",
                  field != "pinned" || updated.pinned == (value == "true"),
                  field != "archived" || updated.archived == (value == "true") else { throw ConnectionError.invalid }
        }
        let stamp = latest?.listStamp
        guard let previous = latest?.scheduleStamp else { throw ConnectionError.invalid }
        FileHandle.standardOutput.write(Data("updated\n".utf8))
        try await waitForChange(stamp)
        for _ in 0..<100 where latest?.scheduleStamp == previous {
            try await Task.sleep(for:.milliseconds(50))
        }
        let tasks = try await client.work(access,sid:access.sid,body:["action":"schedules"]).tasks
        guard latest?.scheduleStamp != previous, tasks?.count == 1, tasks?.first?.title == "每隔30分钟整理",
              tasks?.first?.nextAt != nil else { throw ConnectionError.invalid }
        for status in ["paused","active","cancelled"] {
            let list = try await client.work(access,sid:access.sid,body:["action":"schedules"])
            guard let item = list.tasks?.first, let revision = item.revision, let grant = latest?.scheduleGrant,
                  let before = latest?.scheduleStamp else { throw ConnectionError.invalid }
            _ = try await client.work(access,sid:access.sid,body:["action":"changeSchedule","id":item.id,
                "grant":grant,"revision":String(revision),"status":status])
            for _ in 0..<100 where latest?.scheduleStamp == before { try await Task.sleep(for:.milliseconds(50)) }
            guard latest?.scheduleStamp != before else { throw ConnectionError.gap }
            let refreshed = try await client.work(access,sid:access.sid,body:["action":"schedules"])
            guard status == "cancelled" ? refreshed.tasks?.isEmpty == true : refreshed.tasks?.first?.status == status
                else { throw ConnectionError.invalid }
        }
        guard let grant = latest?.scheduleGrant else { throw ConnectionError.invalid }
        let id = UUID().uuidString.lowercased()
        var form = ["action":"previewSchedule","id":id,"grant":grant,"source":"30分钟后整理待办"]
        let draft = try await client.work(access,sid:access.sid,body:form)
        guard let preview = draft.schedulePreview, preview.prompt == "整理待办",
              preview.nextAt - preview.anchor == 1800000 else { throw ConnectionError.invalid }
        form["action"] = "createSchedule"
        form["anchor"] = String(preview.anchor)
        form["nextAt"] = String(preview.nextAt)
        for _ in 0..<2 { _ = try await client.work(access,sid:access.sid,body:form) }
        let created = try await client.work(access,sid:access.sid,body:["action":"schedules"])
        guard created.tasks?.count == 1, created.tasks?.first?.id == id,
              created.tasks?.first?.nextAt == preview.nextAt else { throw ConnectionError.invalid }
        _ = try await client.work(access,sid:access.sid,body:["action":"changeSchedule","id":id,
            "grant":grant,"revision":"1","status":"cancelled"])
        guard latest?.customTitle == "Desktop" else { throw ConnectionError.invalid }
    }
    if CommandLine.arguments.contains("--references") {
        var events = [String:[String]]()
        var refs = [Reference]()
        var codes = [String]()
        for kind in ["history","replies"] {
            let sid = try await client.create(access,id:UUID())
            let code = String(Int.random(in:100000...999999))
            codes.append(code)
            let prompt = "这是一份用于检查跨对话引用功能的合成材料。请不要调用任何工具，也不要输出解释、标点、标签或下面的提示文字。只原样输出这条消息最后的六位编号 "+code
            try await pairing.send(access,text:prompt,id:UUID(),sid:sid)
            var source = Timeline()
            try await client.stream(access,after:0,sid:sid) { event in
                events[sid,default:[]].append(event.event.eventId ?? "")
                try source.apply(event)
                return ["failed","completed"].contains(source.turns.last?.status ?? "")
            }
            let list = try await client.work(access,sid:access.sid,body:["action":"sources","kind":kind,"query":code])
            guard let item = list.sources?.first, item.originID == sid else { throw ConnectionError.invalid }
            var body = ["action":"quote","originID":item.originID]
            body["replyID"] = item.replyID
            let preview = try await client.work(access,sid:access.sid,body:body)
            guard let ref = preview.attachment, !ref.label.contains(code), preview.body?.contains(code) == true else { throw ConnectionError.invalid }
            refs.append(ref)
        }
        let encoded = String(decoding:try JSONEncoder().encode(refs),as:UTF8.self)
        _ = try await client.work(access,sid:access.sid,body:["action":"send","refs":encoded,"modeRevision":"0",
            "commandId":UUID().uuidString.lowercased(),"text":"读取引用的正文，按对话、作品顺序各取一个六位编号，只回答两个编号，用空格分隔。不要调用工具。"])
        var target = Timeline()
        try await client.stream(access,after:0) { event in
            events[access.sid,default:[]].append(event.event.eventId ?? "")
            try target.apply(event)
            return ["completed","failed"].contains(target.turns.last?.status ?? "")
        }
        guard let result = target.turns.first, result.references.count == 2, result.tools.isEmpty,
              result.answer.split(whereSeparator:{ $0.isWhitespace }).map(String.init) == codes else { throw ConnectionError.invalid }
        print(String(decoding:try JSONEncoder().encode(events),as:UTF8.self))
        return
    }
    let info = try await client.directory(access)
    guard info.canCreate, info.items.map({$0.id}) == [access.sid] else { throw ConnectionError.invalid }
    let command = UUID()
    let second = try await client.create(access,id:command)
    let duplicate = try await client.create(access,id:command)
    guard second == duplicate, second != access.sid else { throw ConnectionError.invalid }
    var ids = [String](), otherIDs = [String]()
    var view = Timeline()
    let id = UUID()
    let question = "17 × 23 等于多少？只回答数字，不调用工具。"
    if let choice {
        _ = try await pairing.work(access,sid:access.sid,body:["action":"send","text":question,
            "refs":"[]","phoneModel":choice.id,"commandId":id.uuidString.lowercased(),"modeRevision":"0"])
    } else {
        try await pairing.send(access,text:question,id:id)
    }
    try await client.stream(access,after:0) { event in
        ids.append(event.event.eventId ?? "")
        try view.apply(event)
        return event.event.payload.type == "message.delta"
    }
    let cursor = view.seq
    // Switch away from a running session and resume it from its own cursor.
    var other = Timeline()
    try await pairing.send(access,text:"31 × 19 等于多少？只回答数字，不调用工具。",id:UUID(),sid:second)
    try await client.stream(access,after:0,sid:second) { event in
        otherIDs.append(event.event.eventId ?? "")
        try other.apply(event)
        return ["completed","failed"].contains(other.turns.last?.status ?? "")
    }
    let matches = try await client.directory(access,search:"31 × 19")
    guard matches.items.map({$0.id}) == [second], other.turns.first?.answer.trimmingCharacters(in:.whitespacesAndNewlines) == "589" else { throw ConnectionError.invalid }
    try await client.stream(access,after:cursor) { event in
        ids.append(event.event.eventId ?? "")
        try view.apply(event)
        return ["completed","failed"].contains(view.turns.last?.status ?? "")
    }
    guard view.turns.count == 1,view.turns.first?.answer.trimmingCharacters(in:.whitespacesAndNewlines) == "391" else { throw ConnectionError.invalid }
    if CommandLine.arguments.contains("--manage"), let run = view.turns.first?.id {
        var received: String?
        let observer = Task { @MainActor in
            try await client.stream(access,after:view.seq,workspace:{ received = $0.votes?[run] }) { _ in false }
        }
        defer { observer.cancel() }
        _ = try await client.work(access,sid:access.sid,body:["action":"feedback","run":run,"vote":"up",
            "reasons":"quality,speed","detail":"feedback-probe-only"])
        for _ in 0..<100 where received != "up" { try await Task.sleep(for:.milliseconds(50)) }
        guard received == "up" else { throw ConnectionError.gap }
    }
    var sessions = [access.sid:ids,second:otherIDs]
    if CommandLine.arguments.contains("--branches") {
        let history = try await client.work(access,sid:access.sid,body:["action":"goalHistory"])
        guard history.history?.isEmpty == true, history.next == nil else { throw ConnectionError.invalid }
        guard let source = view.turns.first, source.canRegenerate else { throw ConnectionError.invalid }
        for retry in [false,true] {
            let command = UUID()
            let target = try await client.branch(access,sid:access.sid,run:source.id,retry:retry,command:command)
            let duplicate = try await client.branch(access,sid:access.sid,run:source.id,retry:retry,command:command)
            guard target.id == duplicate.id, sessions[target.id] == nil else { throw ConnectionError.invalid }
            var branch = Timeline()
            var workEnabled: Bool?
            try await client.stream(access,after:0,sid:target.id,workspace:{ workEnabled = $0.enabled }) { event in
                sessions[target.id,default:[]].append(event.event.eventId ?? "")
                try branch.apply(event)
                return ["completed","failed"].contains(branch.turns.last?.status ?? "")
            }
            guard branch.turns.count == 1, let answer = branch.turns.first, answer.status == "completed",
                  answer.input == source.input, answer.answer.trimmingCharacters(in:.whitespacesAndNewlines) == "391",
                  answer.tools.isEmpty, !answer.calls.isEmpty == retry, workEnabled == false else {
                throw ConnectionError.invalid
            }
        }
    }
    print(String(decoding: try JSONEncoder().encode(sessions),as:UTF8.self))
    if let choice, view.turns.first?.calls.contains(where:{ $0.model == choice.model }) != true {
        throw ConnectionError.invalid
    }
    for stream in [view, other] {
        guard let turn = stream.turns.first, turn.tokens == stream.tokens, turn.tokens > 0,
              turn.budget != nil, turn.errorCode == nil else { throw ConnectionError.invalid }
    }
    print("Swift SSE resumed at \(cursor), events \(view.seq), tokens \(view.tokens)")
}
do { try await run() } catch {
    FileHandle.standardError.write(Data("Probe failed: \(type(of:error)) \((error as NSError).code)\n".utf8))
    exit(1)
}
