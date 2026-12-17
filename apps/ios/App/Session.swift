import SwiftUI
import Security
import CryptoKit
#if os(iOS)
import UIKit
import UserNotifications
#endif

private func draftDigest(_ text: String) -> String {
    SHA256.hash(data:Data(text.utf8)).map { String(format:"%02x",$0) }.joined()
}

private func draftFolder(for access: Access) -> URL? {
    FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask).first?
        .appendingPathComponent("Drafts")
        .appendingPathComponent(draftDigest(access.origin.absoluteString + "|" + access.binding))
}

private enum Vault {
    static let query: [String:Any] = [
        kSecClass as String:kSecClassGenericPassword,
        kSecAttrService as String:"local.yukiibuddy.mobile",
        kSecAttrAccount as String:"connection"
    ]
    static func read() throws -> GatewayList {
        var item: CFTypeRef?
        var options = query
        options[kSecReturnData as String] = true
        let status = SecItemCopyMatching(options as CFDictionary,&item)
        if status == errSecItemNotFound { return GatewayList() }
        guard status == errSecSuccess, let data = item as? Data else { throw ConnectionError.invalid }
        // Migrate only when the Keychain still holds a single legacy pairing.
        if let original = try? JSONDecoder().decode(Access.self,from:data),
           let folder = draftFolder(for:original) {
            let legacy = folder.deletingLastPathComponent().appendingPathComponent(draftDigest(original.binding))
            if FileManager.default.fileExists(atPath:legacy.path) {
                try FileManager.default.moveItem(at:legacy,to:folder)
            }
        }
        return try GatewayList.load(data)
    }
    static func save(_ value: Access?) throws {
        var list = try read()
        if let value { list.select(value) } else { list.forgetActive() }
        var item = query
        let data = try JSONEncoder().encode(list)
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let update = SecItemUpdate(query as CFDictionary,[kSecValueData as String:data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw ConnectionError.invalid }
        guard SecItemAdd(item as CFDictionary,nil) == errSecSuccess else { throw ConnectionError.invalid }
    }
}

@MainActor final class Session: ObservableObject {
    @Published var access: Access?
    var replaceSession: ((Session) -> Void)?
    var gateways: [Access] { (try? Vault.read().entries) ?? [] }

    func switchGateway(_ next: Access? = nil) {
        guard !busy, let replaceSession else { return }
        if let next {
            do { try Vault.save(next) }
            catch { notice = "无法保存连接，请解锁后重试。"; return }
        }
        persistDraft()
        cancelDeferred()
        generation = UUID()
        client?.close()
        client = nil
        access = nil
        self.replaceSession = nil
        replaceSession(Session(access:next))
    }

    init(access: Access? = try? Vault.read().active) {
        self.access = access
        if let id = access?.sid { restoreDraft(id) }
    }

    private struct Draft: Codable {
        let text: String
        let references: [Reference]
        let intent: String
        let positions: [Int]?
    }
    // Each pairing has its own device-local, backup-excluded directory.
    private func draftURL(_ id:String) -> URL? {
        guard let access else { return nil }
        return draftFolder(for:access)?.appendingPathComponent(draftDigest(id))
    }

    var hasDraft:Bool { !draft.isEmpty || !refs.isEmpty || intent != "send" }

    func clearDraft() {
        cancelDeferred()
        draft = ""
        refs = []
        positions = []
        intent = "send"
        persistDraft()
    }

    func preparePlanAdjustment(_ turn:Turn, choice:String? = nil) {
        guard !hasDraft else {
            notice = "已保留草稿，可直接补充要求后发送。"
            return
        }
        intent = "plan"
        draft = choice ?? (turn.question != nil ? "" : turn.hasPlan ? "请调整上一份计划：" : "请将上面的需求整理为可执行的分步计划。")
        refs = turn.references.filter { $0.scope != "attachment" || $0.source?.hasPrefix("文件 · ") == true || $0.originID != nil }
        if refs.count != turn.references.count { notice = "请重新添加历史引用后发送。" }
        persistDraft()
    }

    func persistDraft() {
        guard let sid, let url = draftURL(sid) else { return }
        if !hasDraft {
            try? FileManager.default.removeItem(at:url)
            return
        }
        do {
            var folder = url.deletingLastPathComponent()
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
            var flags = URLResourceValues()
            flags.isExcludedFromBackup = true
            try folder.setResourceValues(flags)
            let value = Draft(text:draft,references:refs,intent:intent,positions:positions)
            try JSONEncoder().encode(value).write(to:url,options:[.atomic,.completeFileProtection])
        } catch { notice = "无法保存本机草稿" }
    }

    private func restoreDraft(_ id:String) {
        guard let url = draftURL(id), let data = try? Data(contentsOf:url),
              let value = try? JSONDecoder().decode(Draft.self,from:data) else { return }
        draft = value.text
        refs = value.references
        intent = value.intent
        positions = value.positions ?? []
    }
    @Published var timeline = Timeline()
    @Published var draft = "" { didSet { if draft != oldValue { cancelDeferred() } } }
    @Published private(set) var deadline: Date?
    private var expiry: Task<Void,Never>?
    var canDefer: Bool {
        let text = draft.trimmingCharacters(in:.whitespacesAndNewlines)
        return modelID == nil && !text.isEmpty && !text.hasPrefix("/") && refs.isEmpty && intent == "send"
    }
    func cancelDeferred() {
        expiry?.cancel()
        expiry = nil
        if deadline != nil { deadline = nil }
    }
    func deferSend() {
        guard !online, !busy, canDefer, deadline == nil, sid != nil else { return }
        deadline = Date().addingTimeInterval(300)
        expiry = Task { [weak self] in
            do { try await Task.sleep(for:.seconds(300)) } catch { return }
            self?.expireDeferred()
        }
    }
    func expireDeferred() {
        cancelDeferred()
        notice = "待发已过期，草稿已保留。"
    }
    @Published var online = false
    @Published var busy = false
    @Published var notice = ""
    private var client: Client?
    private var pending: (String, UUID)?
    @Published var selected: Conversation?
    var sid: String? { selected?.id ?? access?.sid }
    @Published var workspace: WorkState?
    @Published private var modelSelections: [String:String] = [:]
    var modelID: String? { sid.flatMap { modelSelections[$0] } }
    var selectedModel: SharedModel? { workspace?.phoneModels?.first { $0.id == modelID } }
    var visualModel: String? {
        modelID == nil || selectedModel?.visual == true ? workspace?.visualModel : nil
    }
    func selectModel(_ id:String?) {
        guard let sid, !busy, deadline == nil else { return }
        guard !refs.contains(where:{ $0.visual == true }) else {
            notice = "请先移除看图附件，切换模型后重新添加。"
            return
        }
        modelSelections[sid] = id
        notice = ""
    }
    var positions: [Int] = []
    @Published var refs: [Reference] = []
    @Published var intent = "send"
    private var saved: [String:(Timeline,String,(String,UUID)?,[Reference],String,[Int])] = [:]
    private var generation = UUID()

    func select(_ item: Conversation?, revoked: Bool = false) {
        guard let root = access, let old = sid else { return }
        let next = item?.id ?? root.sid
        if old == next { selected = item; return }
        cancelDeferred()
        generation = UUID()
        client?.close()
        client = nil
        online = false
        busy = false
        notice = revoked ? "此对话已停止共享，已返回初始对话。" : ""
        if revoked {
            if let url = draftURL(old) { try? FileManager.default.removeItem(at:url) }
        } else { persistDraft() }
        let cached = saved[next] != nil
        if !revoked { saved[old] = (timeline,draft,pending,refs,intent,positions) }
        (timeline,draft,pending,refs,intent,positions) = saved.removeValue(forKey:next) ?? (Timeline(),"",nil,[],"send",[])
        workspace = nil
        selected = item
        if !cached { restoreDraft(next) }
    }

    func connect(_ raw: String) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let invite = try Invite(raw)
            let api = Client(origin:invite.origin,pin:invite.pin)
            defer { api.close() }
            let value = try await api.pair(invite)
            try Vault.save(value)
            notice = ""
            access = value
        } catch ConnectionError.expired { notice = "Gateway Token 无效或配对码已失效。" }
        catch { notice = "连接失败，请检查网络、证书和配对码。" }
    }
    #if os(iOS)
    @Published private(set) var updatingPush = false
    private var registering: String?

    func togglePush() async {
        guard var grant = access, let api = client, !updatingPush else { return }
        updatingPush = true
        defer { updatingPush = false }
        do {
            if grant.pushEnabled == true {
                registering = nil
                try await api.setPush(grant,token:nil)
                guard access?.binding == grant.binding else { return }
                if !gateways.contains(where:{ $0.binding != grant.binding && $0.pushEnabled == true }) {
                    UIApplication.shared.unregisterForRemoteNotifications()
                }
                grant.pushEnabled = false
                try Vault.save(grant)
                access = grant
                notice = "任务通知已关闭"
            } else {
                guard try await api.pushAvailable(grant) else {
                    notice = "这台电脑尚未配置推送服务。"
                    return
                }
                guard try await UNUserNotificationCenter.current().requestAuthorization(options:[.alert,.sound]) else {
                    notice = "请在系统设置中允许 YukiiBuddy 通知。"
                    return
                }
                guard access?.binding == grant.binding else { return }
                registering = grant.binding
                UIApplication.shared.registerForRemoteNotifications()
            }
        } catch { notice = "未能更新通知，请重新连接后再试。" }
    }

    func registered(_ token: Data) async {
        guard var grant = access, registering == grant.binding, let api = client else { return }
        do {
            try await api.setPush(grant,token:token)
            guard access?.binding == grant.binding, registering == grant.binding else {
                // A disable may have raced this upload. 迟到的注册不能恢复用户刚关闭的通知。
                try? await api.setPush(grant,token:nil)
                return
            }
            if grant.pushEnabled != true {
                grant.pushEnabled = true
                do { try Vault.save(grant) }
                catch {
                    registering = nil
                    try? await api.setPush(grant,token:nil)
                    throw error
                }
                access = grant
                notice = "任务通知已开启"
            }
        } catch { notice = "通知注册未完成，请重新连接后再试。" }
    }
    #endif

    func disconnect() {
        let draftFolder = sid.flatMap { draftURL($0)?.deletingLastPathComponent() }
        do { try Vault.save(nil) } catch { notice = "无法删除配对，请解锁后重试。"; return }
        #if os(iOS)
        let pendingRegistration = registering != nil
        registering = nil
        if let grant = access, grant.pushEnabled == true || pendingRegistration {
            if !gateways.contains(where:{ $0.binding != grant.binding && $0.pushEnabled == true }) {
                UIApplication.shared.unregisterForRemoteNotifications()
            }
            Task {
                let api = Client(origin:grant.origin,pin:grant.pin)
                defer { api.close() }
                try? await api.setPush(grant,token:nil)
            }
        }
        #endif
        cancelDeferred()
        generation = UUID()
        client?.close()
        client = nil
        if let draftFolder { try? FileManager.default.removeItem(at:draftFolder) }
        saved.removeAll()
        positions = []
        modelSelections.removeAll()
        pendingBranch = nil
        workspace = nil
        refs = []
        intent = "send"
        selected = nil
        online = false
        busy = false
        pending = nil
        draft = ""
        timeline = Timeline()
        access = nil
        notice = ""
    }
    func listen() async {
        guard !Task.isCancelled, let grant = access, let target = sid else { return }
        let api = Client(origin:grant.origin,pin:grant.pin)
        client = api
        defer {
            api.close()
            if client === api { online = false; client = nil }
        }
        while !Task.isCancelled && client === api {
            do {
                try await api.stream(grant,after:timeline.seq,sid:target,workspace:{ state in
                    guard self.client === api else { return }
                    self.workspace = state
                    if !state.enabled && (!self.refs.isEmpty || self.intent != "send") {
                        self.notice = "工作台未授权，请移除引用或重新授权。"
                    }
                },onReady:{
                    guard self.client === api else { return }
                    self.online = true
                    #if os(iOS)
                    if self.access?.pushEnabled == true {
                        self.registering = grant.binding
                        UIApplication.shared.registerForRemoteNotifications()
                    }
                    #endif
                    if let end = self.deadline {
                        Task { @MainActor in
                            guard self.client === api, self.online, self.deadline == end else { return }
                            guard end > Date(), self.canDefer else { self.expireDeferred(); return }
                            self.cancelDeferred()
                            await self.send(deferredUntil:end)
                        }
                    }
                }) { event in
                    guard self.client === api, !Task.isCancelled else { return true }
                    try self.timeline.apply(event)
                    return false
                }
            } catch ConnectionError.unavailable {
                if client === api { select(nil,revoked:true) }
                return
            } catch ConnectionError.expired {
                if client === api { disconnect(); notice = "连接已到期，请重新配对。" }
                return
            } catch {
                if client === api { online = false }
                try? await Task.sleep(for:.seconds(2))
            }
        }
    }
    func attach(_ data:Data, name:String, to target:String, visualModel:String?, progress:@escaping @MainActor (Double)->Void) async throws {
        guard let grant = access, let api = client, online, sid == target,
              workspace?.enabled == true, refs.count < 8 else { throw ConnectionError.unavailable }
        let ref = try await api.upload(grant,sid:target,name:name,data:data,visualModel:visualModel,progress:progress)
        try Task.checkCancellation()
        guard client === api, sid == target, workspace?.enabled == true else { throw ConnectionError.unavailable }
        guard refs.count < 8 else { throw UploadError.failed }
        if refs.contains(where:{ $0.source == ref.source }) { throw UploadError.duplicate }
        guard refs.reduce(ref.chars ?? 0,{ $0 + ($1.chars ?? 0) }) <= 32000 else { throw UploadError.total }
        refs.append(ref)
        persistDraft()
    }

    func original(_ path: String) async throws -> Data {
        guard let grant = access, let target = sid, let api = client, online,
              workspace?.originals == true else { throw ConnectionError.unavailable }
        let data = try await api.original(grant,sid:target,path:path)
        guard client === api, workspace?.originals == true else { throw ConnectionError.unavailable }
        return data
    }

    private var pendingBranch: (key:String,command:UUID)?

    func branch(_ turn:Turn, retry:Bool) async {
        guard online, !busy, deadline == nil, workspace?.canBranch == true,
              let grant = access, let target = sid, let api = client else { return }
        let current = generation
        let key = target + turn.id + String(retry)
        let command = pendingBranch?.key == key ? pendingBranch!.command : UUID()
        pendingBranch = (key,command)
        busy = true
        defer { if current == generation { busy = false } }
        do {
            let next = try await api.branch(grant,sid:target,run:turn.id,retry:retry,command:command)
            guard generation == current else { return }
            pendingBranch = nil
            select(next)
        } catch {
            if generation == current { notice = "新对话未确认，请检查连接和新建权限后重试。" }
        }
    }

    func decide(_ request:PendingApproval, allow:Bool) async throws {
        guard online, let grant = access, let target = sid, let api = client,
              workspace?.approval == request else { throw ConnectionError.unavailable }
        try await api.decide(grant,sid:target,request:request,allow:allow)
    }

    func work(_ action:String, run:String = "", path:String = "", quiet:Bool = false, before:Int? = nil) async -> WorkResult? {
        var args = ["action":action,"run":run,"path":path]
        if let before { args["before"] = String(before) }
        return await workspaceRequest(args,quiet:quiet)
    }

    func workspaceRequest(_ body:[String:String], quiet:Bool = true) async -> WorkResult? {
        guard let grant = access, let target = sid, let api = client, online,
              let state = workspace, state.enabled else { return nil }
        var args = body
        args["modeRevision"] = String(state.revision ?? -1)
        args["goalRevision"] = String(state.goalRevision ?? -1)
        do {
            let data = try await api.work(grant,sid:target,body:args)
            guard client === api, workspace?.enabled == true else { return nil }
            if !quiet { notice = "" }
            return data
        } catch {
            if !quiet && client === api { notice = "操作未完成，请检查授权、文件大小或当前对话状态。" }
            return nil
        }
    }
    @discardableResult func addQuote(_ ref:Reference) -> Bool {
        guard workspace?.enabled == true, ref.scope == "conversation", !busy, deadline == nil else { return false }
        guard !refs.contains(where:{ $0.source == ref.source }) else {
            notice = "已引用同名内容，请先移除旧引用。"; return false
        }
        guard refs.count < 8, refs.reduce(ref.chars ?? 0,{ $0 + ($1.chars ?? 0) }) <= 32000 else {
            notice = "最多引用 8 项，合计不超过 32000 字。"; return false
        }
        refs.append(ref)
        notice = ""
        persistDraft()
        return true
    }

    func quoteReply(_ run:String) async {
        guard let target = sid else { return }
        let result = await workspaceRequest(["action":"quote","originID":target,"replyID":run])
        guard sid == target else { return }
        guard let ref = result?.attachment else { notice = "无法引用，请检查连接和回复长度。"; return }
        addQuote(ref)
    }

    func send(deferredUntil:Date? = nil) async {
        let text = draft.trimmingCharacters(in:.whitespacesAndNewlines)
        guard let grant = access, let api = client, online, !busy, !text.isEmpty else { return }
        guard text.utf16.count <= 4096 else { notice = "请把消息拆成较短的几段。"; return }
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard refs.reduce(0,{ $0 + ($1.chars ?? 0) }) <= 32000 else {
            notice = "附件和资料内容合计超过 32000 字，请分次发送。"
            return
        }
        if modelID != nil {
            guard selectedModel != nil else {
                notice = "所选模型已停止共享，请重新选择模型。"
                return
            }
            guard intent != "goal", !text.lowercased().hasPrefix("/computer") else {
                notice = "目标和电脑控制使用电脑默认模型，请先切回跟随电脑。"
                return
            }
        }
        if refs.contains(where:{ $0.visual == true && $0.visualModel != visualModel }) {
            notice = "视觉模型已变更，请移除图片并重新添加。"
            return
        }
        let selected = refs, mode = intent
        guard let encoded = try? encoder.encode(selected) else { notice = "请重新选择引用。"; return }
        let payload = String(decoding:encoded,as:UTF8.self)
        let key = (modelID ?? "") + intent + payload + text
        let id = pending?.0 == key ? pending!.1 : UUID()
        let current = generation
        pending = (key,id)
        busy = true
        defer { if current == generation { busy = false } }
        do {
            if modelID != nil || !refs.isEmpty || intent != "send" {
                guard let state = workspace, state.enabled, let target = sid else {
                    notice = "请更新电脑端，在「设置 → 执行电脑」解除旧配对后重新扫码。"; return
                }
                var body = ["action":intent,"refs":payload,"text":text,
                    "modeRevision":String(state.revision ?? -1),"goalRevision":String(state.goalRevision ?? -1),
                    "commandId":id.uuidString.lowercased()]
                body["phoneModel"] = modelID
                _ = try await api.work(grant,sid:target,body:body)
            } else { try await api.send(grant,text:text,id:id,sid:sid,deadline:deferredUntil) }
            guard current == generation else { return }
            if draft.trimmingCharacters(in:.whitespacesAndNewlines) == text && selected == refs && mode == intent { draft = ""; refs = []; intent = "send" }
            pending = nil
            notice = ""
            persistDraft()
        } catch ConnectionError.controlUnavailable {
            if current == generation { notice = "电脑正忙或无法操控。请检查电脑的辅助功能、应用操控开关和目标应用。" }
        } catch {
            if current == generation, selected.contains(where:{ $0.scope == "conversation" }) {
                notice = "发送未确认。请检查连接和来源共享状态，内容有变时请重新引用。"
                return
            }
            if current == generation { notice = selected.contains(where:{ $0.visual == true }) ? "请检查对话。若图片已过期或模型已切换，请移除并重新添加。" : "发送未确认，请检查对话后重试。" }
        }
    }
}
