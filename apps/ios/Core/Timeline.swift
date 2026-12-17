import Foundation

public struct SharedModel: Decodable, Identifiable, Equatable {
    public let id, provider, model: String
    public let visual: Bool
}

public struct PendingApproval: Decodable, Identifiable, Equatable {
    public let id, run, grant, name, connector, args: String
    public let expires: Int64
    public var deadline: Date { Date(timeIntervalSince1970:Double(expires)/1000) }
}

public struct WorkState: Decodable {
    public let votes: [String:String]?
    public let node: String?
    public let canBranch: Bool?
    public let approval: PendingApproval?
    public let phoneModels: [SharedModel]?
    public let defaultModel: String?
    public let visualModel: String?
    public let scheduleGrant, scheduleStamp, listStamp, customTitle: String?
    public let enabled: Bool
    public let originals: Bool?
    public let preview: Bool?
    public let mode, plan: String?
    public let revision, goalRevision: Int?
    public let goal: Goal?
    public struct Goal: Decodable {
        public let text, status: String
        public let turns: Int
    }
}
public struct QuoteSource: Decodable, Identifiable {
    public let originID, label: String
    public let replyID: String?
    public var id: String { replyID ?? originID }
}
public struct Reference: Codable, Equatable {
    public let originID, replyID: String?
    public let id, version, title, source, revision, scope: String?
    public let chars: Int?
    public let visual: Bool?
    public let visualModel: String?
    public var label: String {
        if replyID != nil, let source, source.hasPrefix("作品 · ") {
            return "回复 · " + source.dropFirst("作品 · ".count)
        }
        return title ?? source ?? "引用"
    }
}
public struct GoalRecord: Decodable, Identifiable {
    public let id, turns, updatedAt: Int
    public let text, status, reason: String
}

public struct ScheduledItem: Decodable, Identifiable {
    public let id, title, status, result: String
    public let revision: Int?
    public let nextAt: Int64?
    public let outcome, run: String?
}

public struct SchedulePreview: Decodable {
    public let anchor, nextAt: Int64
    public let prompt, rule, zone: String
}

public struct WorkResult: Decodable {
    public let schedulePreview: SchedulePreview?
    public let tasks: [ScheduledItem]?
    public let sources: [QuoteSource]?
    public let history: [GoalRecord]?
    public let next: Int?
    public let received: Int?
    public let attachment: Reference?
    public let uploadError: String?
    public struct SkillDetail: Decodable {
        public let category, summary, example: String?
    }
    public let skillDetails: [String:SkillDetail]?
    public let skills, materials: [Reference]?
    public let total: Int?
    public let limited: Bool?
    public let files: [String]?
    public let chunk, version: String?
    public let size: Int?
    public let image, body: String?
    public let truncated: Bool?
}
public struct Envelope: Decodable {
    public let sessionId: String
    public let seq: Int
    public let event: Event
    public struct Event: Decodable {
        public let eventId: String?
        public let runId: String
        public let payload: Payload
    }
    public struct Payload: Decodable {
        public let type: String
        public let origin, planId, mode: String?
        public let text, status, name, callId, result: String?
        public let references, materials: [Reference]?
        public let steps, options: [String]?
        public let markdown, question: String?
        public let version, series: Int?
        public let title: String?
        public let isError: Bool?
        public let totalTokens, promptTokens, completionTokens: Int?
        public let model, purpose, code: String?
        public let inputTokens, windowTokens, toolTokens, omittedGroups, shortenedToolResults: Int?
    }
}

public struct Turn: Identifiable {
    public let id: String
    public var editable = false
    public var canRegenerate: Bool {
        editable && status == "completed" && !answer.isEmpty && references.isEmpty &&
        !input.trimmingCharacters(in:.whitespacesAndNewlines).hasPrefix("/")
    }
    public var input = "", answer = "", status = "queued"
    public var references: [Reference] = []
    public var planId: String?
    public var isPlanning = false
    public var planInvalidated = false
    public var document:String?
    public var documentVersion, documentSeries:Int?
    public var question:String?
    public var options:[String] = []
    public var hasPlan:Bool { document != nil || !steps.isEmpty }
    public var steps: [String] = []
    public var title = ""
    // Keep only diagnostic metadata, never the raw SSE payload.
    public struct Usage {
        public let model, purpose: String
        public let input, output, total: Int
    }
    public struct Budget {
        public let input, window, tools, omitted, shortened: Int
    }
    public var calls: [Usage] = []
    public var budget: Budget?
    public var errorCode: String?
    public var tokens: Int { calls.reduce(0) { $0 + $1.total } }
    public struct ProgressStep: Decodable {
        public let step, status:String
    }
    private struct Receipt: Decodable {
        struct Value: Decodable { let plan:[ProgressStep] }
        let value:Value
    }
    public var progress:[ProgressStep] = []
    mutating func updateProgress(_ result:String) {
        guard let plan = try? JSONDecoder().decode(Receipt.self,from:Data(result.utf8)).value.plan,
              !plan.isEmpty, plan.allSatisfy({ ["pending","in_progress","completed"].contains($0.status) })
        else { return }
        progress = plan
    }
    public var tools: [Operation] = []
    public struct Operation: Identifiable {
        public let id: String
        public let name: String
        public var result: String?
        public var failed = false
        public var label: String {
            ["bash":"运行脚本","write":"写入文件","read":"读取文件","edit":"修改文件",
             "office_read":"读取办公文档","office_create_xlsx":"创建工作簿","office_save_version":"保存文档版本",
             "job_output":"检查任务结果","glob":"查找文件","grep":"搜索内容"][name] ?? name
        }
        fileprivate func outputs(remote: Bool) -> [String] {
            let script = ["bash","job_output"].contains(name)
            guard !failed, script || ["office_create_xlsx","office_save_version","write","edit"].contains(name),
                  let result, let json = try? JSONSerialization.jsonObject(with:Data(result.utf8)) as? [String:Any],
                  json["ok"] as? Bool == true, let value = json["value"] as? [String:Any],
                  (value["location"] as? String == "node") == remote else { return [] }
            if script {
                guard value["status"] as? String == "completed", value["exitCode"] as? Int == 0 else { return [] }
                return value["artifacts"] as? [String] ?? []
            }
            return [value["path"] as? String].compactMap { $0 }
        }
    }
    public var deliveries: [String] { files(remote:false) }
    public var nodeDeliveries: [String] { files(remote:true) }
    private func files(remote: Bool) -> [String] {
        var seen = Set<String>()
        return tools.flatMap { $0.outputs(remote:remote) }.filter { path in
            path.components(separatedBy:"/").allSatisfy { !$0.isEmpty && !$0.hasPrefix(".") } &&
            ["docx","xlsx","pptx","pdf","png","jpg","jpeg","csv","tsv","txt","md"].contains((path as NSString).pathExtension.lowercased()) &&
            seen.insert(path).inserted
        }
    }
}

public struct Timeline {
    private var sessionID: String?
    public private(set) var seq = 0
    public private(set) var turns: [Turn] = []
    public private(set) var tokens = 0
    public init() {}
    public mutating func apply(_ e: Envelope) throws {
        if let sessionID, sessionID != e.sessionId { throw ConnectionError.invalid }
        guard e.seq > seq else { return }
        guard e.seq == seq + 1 else { throw ConnectionError.gap }
        let id = e.event.runId, p = e.event.payload
        if !turns.contains(where: { $0.id == id }) { turns.append(Turn(id:id)) }
        guard let index = turns.lastIndex(where: { $0.id == id }) else { return }
        switch p.type {
        case "message.user":
            turns[index].input = p.text ?? ""
            turns[index].planId = p.planId
            turns[index].isPlanning = p.mode == "plan" || turns[index].input.hasPrefix("/plan ")
            turns[index].editable = p.origin == nil && p.planId == nil && !turns[index].input.isEmpty
            turns[index].references = (p.references ?? []) + (p.materials ?? [])
        case "plan.invalidated": turns[index].planInvalidated = true
        case "plan.entered":
            turns[index].isPlanning = true
        case "plan.question":
            turns[index].isPlanning = true
            turns[index].question = p.question
            turns[index].options = p.options ?? []
        case "plan.ready":
            turns[index].document = p.markdown
            turns[index].documentVersion = p.version
            turns[index].documentSeries = p.series
            turns[index].isPlanning = true
            turns[index].title = p.title ?? "计划"
            turns[index].steps = p.steps ?? []
        case "message.delta": turns[index].answer += p.text ?? ""
        case "run.status": turns[index].status = p.status ?? "running"
        case "model.usage":
            if let total = p.totalTokens {
                tokens += total
                turns[index].calls.append(.init(model:p.model ?? "未知模型", purpose:p.purpose ?? "answer",
                    input:p.promptTokens ?? 0, output:p.completionTokens ?? 0, total:total))
            }
        case "context.budget":
            if let input = p.inputTokens, let window = p.windowTokens {
                turns[index].budget = .init(input:input, window:window, tools:p.toolTokens ?? 0,
                    omitted:p.omittedGroups ?? 0, shortened:p.shortenedToolResults ?? 0)
            }
        case "run.error":
            let code = p.code ?? ""
            turns[index].errorCode = code.range(of:"^[A-Z0-9_]{1,64}$", options:.regularExpression) == nil ? "UNKNOWN" : code
        case "tool.start":
            if let call = p.callId { turns[index].tools.append(.init(id:call,name:p.name ?? "工具")) }
        case "tool.result":
            if let i = turns[index].tools.lastIndex(where: { $0.id == p.callId }) {
                turns[index].tools[i].result = p.result
                turns[index].tools[i].failed = p.isError == true
                if turns[index].tools[i].name == "update_plan", p.isError == false, let result = p.result {
                    turns[index].updateProgress(result)
                }
            }
        default: break
        }
        sessionID = e.sessionId
        seq = e.seq
    }
}
