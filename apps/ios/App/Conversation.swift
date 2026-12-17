import SwiftUI

struct Chat: View {
    @ObservedObject var session: Session
    let host: String
    @State private var more = false
    @State private var confirm = false
    @State private var schedules = false
    @State private var selectedRun: String?
    @State private var history = false
    @State private var browsing = false
    @State private var feedback: (run:String,up:Bool)?
    @State private var tools = false
    @State private var following = true
    @State private var tab = 0
    @State private var available: Set<String>?
    @State private var nearEnd = true
    private var title: String {
        if let name = session.workspace?.customTitle { return name }
        if let name = session.selected?.title, name != "新对话" { return name }
        if let input = session.timeline.turns.first?.input, !input.isEmpty { return String(input.prefix(40)) }
        return session.selected?.title ?? "YukiiBuddy"
    }
    @State private var composing = false
    private let labels = ["completed":"已完成","waiting_approval":"请在电脑确认","running":"正在回复…","queued":"排队中","cancelled":"已停止","failed":"本轮失败"]
    private var options: some View {
        VStack(alignment:.leading,spacing:0) {
            Text(host).font(.caption).foregroundStyle(.secondary).lineLimit(1).padding(12)
            Divider()
            Button("切换或添加电脑",systemImage:"arrow.left.arrow.right") {
                more = false; session.switchGateway()
            }.disabled(session.busy)
            if session.workspace?.enabled == true {
                if session.workspace?.scheduleStamp != nil {
                    Button("自动任务",systemImage:"calendar.badge.clock") { more = false; schedules = true }
                }
                Button("目标历史",systemImage:"clock.arrow.circlepath") { more = false; history = true }
            }
            Button("项目文件",systemImage:"folder") { more = false; tab = 2; tools = true }
            #if os(iOS)
            Button {
                more = false; Task { await session.togglePush() }
            } label: {
                let enabled = session.access?.pushEnabled == true
                Label(enabled ? "关闭任务通知" : "开启任务通知",systemImage:enabled ? "bell.slash" : "bell")
            }.disabled(!session.online || session.updatingPush)
            #endif
            Button("断开并清除此设备凭据",role:.destructive) { more = false; confirm = true }
        }
        .buttonStyle(OptionStyle()).padding(8).frame(width:278)
        .background(.regularMaterial,in:RoundedRectangle(cornerRadius:24))
        .shadow(color:.black.opacity(0.12),radius:20,y:8)
        .accessibilityAction(.escape) { more = false }
    }
    var body: some View {
        VStack(spacing:0) {
            HStack {
                Button { composing = false; browsing = true } label: {
                    VStack(alignment:.leading,spacing:5) {
                        Capsule().frame(width:21,height:2)
                        Capsule().frame(width:14,height:2)
                    }.frame(width:44,height:44).contentShape(Rectangle())
                }.accessibilityLabel("对话列表")
                VStack(alignment:.leading,spacing:3) {
                    Text(title).font(.headline).lineLimit(1)
                    HStack(spacing:5) {
                        Circle().fill(session.online ? Color.mint : .orange).frame(width:7,height:7)
                        Text(session.online ? "电脑已连接" : "正在重连").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if session.workspace?.mode == "plan", session.timeline.turns.last?.showsPlanActions(session.workspace) != true {
                    Button { Task { _ = await session.work("default") } } label: {
                        Label("取消计划",systemImage:"xmark").font(.caption.weight(.medium))
                            .padding(9).background(Color.primary.opacity(0.06),in:Capsule()).frame(minHeight:44)
                    }.disabled(session.busy || !session.online)
                }
                Button { composing = false; more = true }
                    label: { Image(systemName:"ellipsis").font(.system(size:19,weight:.medium)).frame(width:44,height:44) }
            }.padding(.horizontal,16).padding(.vertical,6)
            .sheet(isPresented:$schedules) { ScheduledTasks(selectedRun:$selectedRun,session:session) }
            .onChange(of:session.sid) { _,_ in schedules = false }
            .sheet(isPresented:$history) { GoalHistory(session:session) }
            .onChange(of:session.workspace?.enabled) { _,enabled in if enabled != true { history = false; schedules = false } }
            .sheet(isPresented:$confirm) {
                BuddyPrompt(title:"断开当前电脑？",message:"将清除此设备的连接凭据和本机草稿。重新连接需要再次配对。",action:"断开连接",danger:true) {
                    session.disconnect()
                }
            }
            ScrollViewReader { scroll in
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:18) {
                        if session.timeline.turns.isEmpty {
                            Welcome { prompt in
                                session.draft = prompt
                                composing = true
                            }.disabled(!session.draft.isEmpty || session.busy || session.deadline != nil)
                        }
                        ForEach(session.timeline.turns) { turn in
                            VStack(alignment:.leading,spacing:12) {
                                if !turn.references.isEmpty {
                                    Text(turn.references.map(\.label).joined(separator:" · ")).font(.caption).foregroundStyle(.secondary)
                                }
                                Text(turn.input).lineSpacing(3).padding(.horizontal,16).padding(.vertical,12).background(BuddyStyle.accent.opacity(0.12),in:RoundedRectangle(cornerRadius:20))
                                    .padding(.leading,38).frame(maxWidth:.infinity,alignment:.trailing)
                                    .contextMenu {
                                        Button("复制",systemImage:"doc.on.doc") { UIPasteboard.general.string = turn.input }
                                        if turn.editable {
                                            Button(turn.references.isEmpty ? "编辑为新消息" : "仅编辑文字为新消息",systemImage:"pencil") {
                                                guard session.draft.isEmpty, session.refs.isEmpty, session.intent == "send" else {
                                                    session.notice = "已保留草稿，请先发送或清空输入框。"
                                                    composing = true
                                                    return
                                                }
                                                session.draft = turn.input
                                                session.notice = turn.references.isEmpty ? "" : "已填入文字，请按需重新添加引用。"
                                                session.persistDraft()
                                                composing = true
                                            }.disabled(session.busy || session.deadline != nil)
                                        }
                                    }
                                HStack(spacing:8) {
                                    BuddyStyle.avatar.resizable().scaledToFill().frame(width:26,height:26).clipShape(Circle())
                                    Text("YukiiBuddy").font(.subheadline.weight(.semibold))
                                    if turn.status == "running" { ProgressView().controlSize(.small) }
                                }.padding(.top,6)
                                let activity = turn.tools.filter { $0.name != "update_plan" || $0.failed == true }
                                if !activity.isEmpty { ActivitySummary(tools:activity,status:turn.status) }
                                if !turn.progress.isEmpty { ExecutionProgress(turn:turn) }
                                ForEach(turn.nodeDeliveries,id:\.self) { path in
                                    FileCard(session:session,path:path,remote:true)
                                }
                                ForEach(turn.deliveries.filter { available?.contains($0) ?? true },id:\.self) { path in FileCard(session:session,path:path) }
                                if !turn.hasPlan && !turn.answer.isEmpty { MobileMarkdown(text:turn.answer) }
                                if turn.isPlanning && turn.status == "completed" {
                                    PlanCard(session:session,turn:turn) { composing = true }
                                }
                                if turn.status != "completed" && !(turn.status == "waiting_approval" && session.workspace?.approval?.run == turn.id) {
                                    Text(turn.errorCode == "MODEL_CONFIG_MISSING" ? "请在电脑左下角「设置 → 模型设置」中解锁或配置模型，然后重新发送。" : (labels[turn.status] ?? "处理中")).font(.caption).foregroundStyle(.secondary)
                                }
                                TurnActions(session:session,turn:turn) { feedback = (turn.id,$0); composing = false }
                            }
                        }
                        Color.clear.frame(height:1).id("end")
                            .onAppear { nearEnd = true }
                            .onDisappear { nearEnd = false }
                    }.padding()
                }
                .scrollDismissesKeyboard(.interactively)
                .simultaneousGesture(TapGesture().onEnded { composing = false })
                .id(session.sid)
                .simultaneousGesture(DragGesture(minimumDistance:8)
                    .onChanged { gesture in if gesture.translation.height > 6 { following = false } }
                    .onEnded { gesture in if gesture.translation.height < 0 && nearEnd { following = true } })
                .overlay(alignment:.bottom) {
                    if !following {
                        Button {
                            following = true
                            withAnimation { scroll.scrollTo("end",anchor:.bottom) }
                        } label: {
                            Image(systemName:"arrow.down").frame(width:42,height:42).background(.regularMaterial,in:Circle())
                        }.accessibilityLabel("回到最新消息").padding(8)
                    }
                }
                .onChange(of:selectedRun) { _,run in
                    guard let run else { return }
                    selectedRun = nil
                    following = false
                    scroll.scrollTo(run,anchor:.top)
                }
                .onChange(of:session.sid) { _,_ in following = true; scroll.scrollTo("end",anchor:.bottom) }
                .onChange(of:session.timeline.turns.count) { _,_ in following = true }
                .onChange(of:session.timeline.seq) { _,_ in if following { scroll.scrollTo("end",anchor:.bottom) } }
            }
            if !session.notice.isEmpty { Text(session.notice).font(.caption).foregroundStyle(.secondary) }
            if let request = session.workspace?.approval {
                ApprovalPrompt(session:session, request:request).id(request.id + request.grant)
            }
            WorkStrip(session:session)
            if session.deadline != nil {
                HStack {
                    Text("5 分钟内重连后发送，编辑即取消")
                    Button("取消待发") { session.cancelDeferred() }
                }.font(.footnote)
            }
            Composer(session:session,composing:$composing,tools:$tools,tab:$tab)
            .onChange(of:session.workspace?.enabled) { old, new in if old == true && new != true { tools = false } }
            .onChange(of:session.workspace?.preview) { old, new in if old == true && new != true { tools = false } }
            .sheet(isPresented:$tools) { WorkspaceSheet(session:session,tab:$tab).presentationDetents([.fraction(0.63),.large]).presentationDragIndicator(.visible).presentationCornerRadius(26).presentationBackground(Color(uiColor:.systemBackground)) }
        }

        .task(id:"\(session.sid ?? "")-\(session.workspace?.preview == true)-\(session.online)-\(session.timeline.turns.last?.status ?? "")") {
            available = nil
            guard session.workspace?.preview == true, session.online,
                  session.timeline.turns.last?.status == "completed",
                  let listing = await session.work("files",quiet:true), !Task.isCancelled,
                  listing.truncated == false, let names = listing.files else { return }
            // Ignore intermediate files removed by a later operation only for complete listings.
            available = Set(names)
        }
        .background(BuddyStyle.wash.ignoresSafeArea())
        .tint(.primary)
        .allowsHitTesting(!more)
        .accessibilityHidden(more)
        .overlay(alignment:.topTrailing) {
            if more {
                ZStack(alignment:.topTrailing) {
                    Color.black.opacity(0.2).ignoresSafeArea().onTapGesture { more = false }
                    options.padding(.trailing,14).padding(.top,50)
                        .transition(.scale(scale:0.92,anchor:.topTrailing).combined(with:.opacity))
                }
            }
        }
        .animation(.easeOut(duration:0.16),value:more)
        .allowsHitTesting(!browsing)
        .accessibilityHidden(browsing)
        .simultaneousGesture(DragGesture(minimumDistance:24).onEnded { drag in
            if drag.startLocation.x < 24 && drag.translation.width > 70 { composing = false; browsing = true }
        })
        .overlay(alignment:.leading) {
            if browsing, let access = session.access {
                GeometryReader { geo in
                    ZStack(alignment:.leading) {
                        Color.black.opacity(0.24).ignoresSafeArea().onTapGesture { browsing = false }
                        Conversations(session:session,access:access) { browsing = false }
                            .frame(width:min(360,geo.size.width*0.87))
                            .background(Color(uiColor:.systemBackground).ignoresSafeArea(.container))
                            .compositingGroup()
                            .shadow(color:.black.opacity(0.10),radius:18,x:6)
                            .gesture(DragGesture().onEnded { if $0.translation.width < -60 { browsing = false } })
                    }
                }.transition(.move(edge:.leading))
            }
        }
        .animation(.easeOut(duration:0.2),value:browsing)
        .allowsHitTesting(feedback == nil)
        .accessibilityHidden(feedback != nil)
        .overlay {
            if let feedback {
                FeedbackSheet(session:session,run:feedback.run,up:feedback.up) { self.feedback = nil }
            }
        }
        .onChange(of:session.sid) { _,_ in feedback = nil }
        .onChange(of:session.workspace?.enabled) { _,enabled in if enabled != true { feedback = nil } }
    }
}

private struct ExecutionProgress: View {
    let turn:Turn
    @State private var expanded:Bool?
    private var running:Bool { turn.status == "running" || turn.status == "waiting_approval" }
    private var visible:Bool { expanded ?? running }

    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Button { expanded = !visible } label: {
                HStack {
                    Label("执行进度",systemImage:"checklist")
                    Spacer()
                    Text("\(turn.progress.filter { $0.status == "completed" }.count)/\(turn.progress.count)")
                        .monospacedDigit()
                    Image(systemName:visible ? "chevron.up" : "chevron.down").font(.caption)
                }.font(.subheadline.weight(.semibold)).contentShape(Rectangle())
            }.buttonStyle(.plain)
            if visible {
                ForEach(turn.progress.indices,id:\.self) { i in
                    let item = turn.progress[i]
                    let done = item.status == "completed"
                    let active = item.status == "in_progress" && running
                    HStack(alignment:.firstTextBaseline,spacing:10) {
                        Image(systemName:done ? "checkmark.circle.fill" : active ? "circle.inset.filled" : "circle")
                            .foregroundStyle(active || done ? BuddyStyle.accent : Color.secondary)
                            .accessibilityLabel(done ? "已完成" : active ? "进行中" : "未完成")
                        Text(item.step).fixedSize(horizontal:false,vertical:true)
                            .foregroundStyle(active ? Color.primary : Color.secondary)
                    }.font(.subheadline)
                }
            }
        }.padding(14).background(BuddyStyle.accent.opacity(0.07),in:RoundedRectangle(cornerRadius:16))
    }
}

private extension Turn {
    func showsPlanActions(_ workspace:WorkState?) -> Bool {
        isPlanning && status == "completed" && !planInvalidated && workspace?.enabled == true &&
            workspace?.mode == "plan" && (!hasPlan || workspace?.plan == id)
    }
}

private struct PlanCard: View {
    @ObservedObject var session:Session
    let turn:Turn
    let focus:() -> Void
    @State private var submitting = false
    @State private var showing = false

    private var current:Bool {
        session.timeline.turns.last?.id == turn.id && turn.showsPlanActions(session.workspace)
    }

    private var status:String {
        if current { return "待确认" }
        switch session.timeline.turns.last(where:{ $0.planId == turn.id })?.status {
        case "completed": return "已执行"
        case "failed": return "执行失败"
        case "cancelled": return "已停止"
        case "waiting_approval": return "待审批"
        case nil: return "历史计划"
        default: return "执行中"
        }
    }

    private func submit(_ action:String) {
        guard current, !submitting else { return }
        submitting = true
        Task {
            defer { submitting = false }
            _ = await session.work(action,run:turn.id)
        }
    }

    var body:some View {
        if current || turn.hasPlan {
            VStack(alignment:.leading,spacing:12) {
                if turn.hasPlan {
                    HStack {
                        Text(turn.title).font(.headline)
                        Spacer()
                        Text(status).font(.caption.bold()).foregroundStyle(BuddyStyle.accent).fixedSize()
                    }
                    if let version = turn.documentVersion {
                        Button { showing = true } label: {
                            HStack {
                                Label("查看计划文档 · V\(version)",systemImage:"doc.text")
                                Spacer()
                                Image(systemName:"chevron.right")
                            }.font(.subheadline.weight(.medium)).padding(12)
                                .background(Color.primary.opacity(0.045),in:RoundedRectangle(cornerRadius:12))
                        }.tint(BuddyStyle.accent)
                    }
                    ForEach(turn.steps.indices,id:\.self) { i in
                        HStack(alignment:.firstTextBaseline,spacing:10) {
                            Text(String(i+1)).font(.subheadline.bold()).foregroundStyle(BuddyStyle.accent)
                            Text(turn.steps[i]).fixedSize(horizontal:false,vertical:true)
                        }
                    }
                }
                if current {
                    ForEach(turn.options,id:\.self) { option in
                        Button {
                            session.preparePlanAdjustment(turn,choice:option)
                            focus()
                        } label: {
                            Text(option).frame(maxWidth:.infinity,alignment:.leading).padding(12)
                                .background(Color.primary.opacity(0.05),in:RoundedRectangle(cornerRadius:12))
                        }.buttonStyle(.plain)
                    }
                    Text(turn.question != nil ? "选项会填入草稿，可修改后发送。" : !turn.hasPlan ? "还在讨论方案。可以继续补充需求，或先整理出步骤。" : "确认后开始执行，也可以继续修改。")
                        .font(.footnote).foregroundStyle(.secondary)
                    HStack(spacing:14) {
                        Button("取消计划") { submit("default") }.foregroundStyle(.secondary)
                        Spacer(minLength:0)
                        Button(turn.question != nil ? "补充回答" : !turn.hasPlan ? "整理为计划" : "调整计划") {
                            session.preparePlanAdjustment(turn)
                            focus()
                        }
                    }.font(.subheadline.weight(.medium)).tint(BuddyStyle.accent)
                    if turn.hasPlan {
                        HStack {
                            Button("Goal 持续执行") { submit("goalPlan") }
                            Spacer()
                            Button("开始执行") { submit("execute") }.buttonStyle(BuddyAction())
                        }.font(.subheadline.weight(.medium)).tint(BuddyStyle.accent)
                    }
                }
            }.padding(14).frame(maxWidth:.infinity,alignment:.leading)
            .background(BuddyStyle.accent.opacity(0.07),in:RoundedRectangle(cornerRadius:16))
            .disabled(submitting || (current && (session.busy || !session.online || session.deadline != nil)))
            .sheet(isPresented:$showing) { PlanDocument(session:session,turn:turn) }
        }
    }
}

private struct PlanDocument: View {
    @ObservedObject var session:Session
    let turn:Turn
    @Environment(\.dismiss) private var dismiss
    @State private var selected:String?
    @State private var draft:String?
    @State private var saving = false
    @State private var error = ""
    private var versions:[Turn] { session.timeline.turns.filter { $0.document != nil && $0.documentSeries == turn.documentSeries } }
    private var displayed:Turn { versions.first { $0.id == selected } ?? turn }
    private var current:Bool {
        session.timeline.turns.last?.id == turn.id && turn.showsPlanActions(session.workspace)
    }
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            HStack {
                Text("计划文档").font(.headline)
                Spacer()
                Menu("V\(displayed.documentVersion ?? 1)") {
                    ForEach(versions) { item in
                        Button("V\(item.documentVersion ?? 1) · \(item.title)") { selected = item.id }
                    }
                }.disabled(draft != nil)
                Button("关闭") { dismiss() }
            }
            Text(displayed.title).font(.title3.bold())
            if draft != nil {
                TextEditor(text:Binding(get:{draft ?? ""},set:{draft=$0}))
                    .padding(8).background(Color.primary.opacity(0.04),in:RoundedRectangle(cornerRadius:14))
            } else {
                ScrollView {
                    MobileMarkdown(text:displayed.document ?? "").frame(maxWidth:.infinity,alignment:.leading)
                }
            }
            if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.red) }
            if current {
                if let body = draft {
                    HStack {
                        Button("放弃编辑") { draft = nil }
                        Spacer()
                        Button("保存新版本") {
                            saving = true
                            Task {
                                defer { saving = false }
                                if await session.workspaceRequest(["action":"revisePlan","run":turn.id,"markdown":body]) != nil {
                                    dismiss()
                                } else { error = "保存失败，请检查连接与最新版本。" }
                            }
                        }.buttonStyle(BuddyAction())
                        .disabled(saving || body.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || body == turn.document)
                    }
                } else {
                    Button(displayed.id == turn.id ? "编辑文档" : "以此版本编辑") { draft = displayed.document }
                        .buttonStyle(BuddyAction())
                }
            } else if draft != nil { Text("版本已更新，请复制草稿后查看最新计划。").font(.footnote) }
        }.padding(20).tint(BuddyStyle.accent).interactiveDismissDisabled(draft != nil)
    }
}

private struct Welcome: View {
    let select: (String) -> Void
    private let examples = [
        ("tablecells","做一份项目进度表","帮我生成一份 Excel 项目进度表，包含负责人、截止日期和完成进度。"),
        ("rectangle.on.rectangle","准备汇报演示","帮我制作一份汇报 PPT，主题是"),
        ("doc.text","整理会议纪要","请将以下会议内容整理成纪要，列出结论和待办事项。")
    ]
    var body: some View {
        VStack(spacing:12) {
            BuddyStyle.avatar.resizable().scaledToFill().frame(width:72,height:72).clipShape(Circle())
                .overlay(Circle().stroke(.white.opacity(0.8),lineWidth:2))
                .shadow(color:BuddyStyle.accent.opacity(0.2),radius:14,y:6)
            Text("今天想完成什么？").font(.title2.bold()).padding(.bottom,12)
            ForEach(examples,id:\.0) { icon,title,prompt in
                Button { select(prompt) } label: {
                    HStack(spacing:12) {
                        Image(systemName:icon).foregroundStyle(BuddyStyle.accent).frame(width:24)
                        Text(title).font(.subheadline.weight(.medium))
                        Spacer()
                        Image(systemName:"arrow.up.left").font(.caption).foregroundStyle(.secondary)
                    }.padding(16).background(Color.primary.opacity(0.04),in:RoundedRectangle(cornerRadius:16))
                }.buttonStyle(.plain)
            }
        }.frame(maxWidth:420).frame(maxWidth:.infinity).padding(.horizontal,10).padding(.top,40)
    }
}

private struct ActivitySummary: View {
    let tools: [Turn.Operation]
    let status: String
    var body: some View {
        DisclosureGroup {
            ForEach(tools) { tool in
                let summary = Label(tool.label,systemImage:tool.failed ? "exclamationmark.circle" :
                    tool.result == nil ? "ellipsis.circle" : "checkmark.circle")
                    .frame(maxWidth:.infinity,alignment:.leading)
                if let result = tool.result {
                    DisclosureGroup { Text(result).font(.caption.monospaced()).textSelection(.enabled) }
                        label: { summary }
                } else { summary }
            }
        } label: {
            let count = tools.filter(\.failed).count
            Text(status == "running" ? tools.last?.label ?? "处理中" :
                "执行了 \(tools.count) 项操作" + (count > 0 ? " · \(count) 项失败" : ""))
        }.font(.subheadline).foregroundStyle(.secondary)
    }
}

private struct OptionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.medium))
            .foregroundStyle(configuration.role == .destructive ? Color.red : Color.primary)
            .frame(maxWidth:.infinity,minHeight:46,alignment:.leading).padding(.horizontal,12)
            .background(Color.primary.opacity(configuration.isPressed ? 0.08 : 0),in:RoundedRectangle(cornerRadius:12))
            .contentShape(Rectangle())
    }
}

private struct Conversations: View {
    @AppStorage("appearance") private var appearance = Appearance.system
    @ObservedObject var session: Session
    let access: Access
    let dismiss: () -> Void
    @State private var query = ""
    @State private var directory: Directory?
    @State private var error = ""
    @State private var creating = false
    @State private var command = UUID()
    @State private var archived = false
    @State private var managing: Conversation?
    @State private var editing: Conversation?
    @State private var name = ""
    @State private var searchID = UUID()
    @State private var saving = false
    @State private var failed = false

    @ViewBuilder private func group(_ title:String, _ items:[Conversation]) -> some View {
        if !items.isEmpty {
            Text(title).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                .padding(.leading,12).padding(.top,16).padding(.bottom,4)
            ForEach(items) { item in
                let current = item.id == session.sid
                HStack(spacing:0) {
                    Button {
                        session.select(item)
                        dismiss()
                    } label: {
                        HStack(spacing:10) {
                            Image(systemName:item.pinned == true ? "pin.fill" : "bubble.left")
                                .font(.system(size:14)).frame(width:18)
                                .foregroundStyle(current ? BuddyStyle.accent : .secondary)
                            Text(item.title).font(.subheadline.weight(current ? .semibold : .regular))
                                .lineLimit(2).multilineTextAlignment(.leading)
                            Spacer(minLength:0)
                        }.padding(.leading,12).frame(minHeight:48).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    if item.canManage == true {
                        Button { managing = item } label: {
                            Image(systemName:"ellipsis").font(.subheadline).foregroundStyle(.secondary)
                                .frame(width:44,height:44).contentShape(Rectangle())
                        }.accessibilityLabel("管理对话")
                    }
                }.background(current ? BuddyStyle.accent.opacity(0.11) : Color.clear,in:RoundedRectangle(cornerRadius:14))
            }
        }
    }

    private func save(_ item:Conversation, _ field:String, _ value:String) {
        guard !saving else { return }
        saving = true
        Task { @MainActor in
            let api = Client(origin:access.origin,pin:access.pin)
            defer { api.close(); saving = false }
            do { try await api.organize(access,item:item,field:field,value:value) }
            catch { failed = true }
            await search()
        }
    }

    var body: some View {
        Group {
            VStack(spacing:14) {
                HStack(spacing:10) {
                    BuddyStyle.avatar.resizable().scaledToFill().frame(width:34,height:34).clipShape(Circle())
                    Text("YukiiBuddy").font(.system(size:19,weight:.bold,design:.rounded))
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName:"xmark").font(.subheadline).frame(width:44,height:44)
                    }.accessibilityLabel("关闭侧边栏")
                }.padding(.leading,6)
                BuddySearch(text:$query,prompt:"搜索对话")
                Button {
                    guard directory?.canCreate == true else {
                        error = "请更新电脑端，在「设置 → 执行电脑」解除旧配对后重新扫码。"
                        return
                    }
                    Task { await create() }
                } label: {
                    HStack {
                        Label("新对话",systemImage:"square.and.pencil")
                        Spacer()
                        if creating { ProgressView() }
                        else if directory?.canCreate == false {
                            Image(systemName:"lock").font(.footnote).foregroundStyle(.secondary)
                                .accessibilityLabel("需电脑授权")
                        }
                    }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    .padding(.horizontal,16).frame(minHeight:46)
                    .background(BuddyStyle.accent,in:RoundedRectangle(cornerRadius:14))
                }.disabled(directory == nil)
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:2) {
                        if !error.isEmpty { Text(error).foregroundStyle(.secondary) }
                        if let directory {
                            let items = directory.items.filter { $0.archived == archived }
                            if !archived { group("置顶", items.filter { $0.pinned == true }) }
                            group(archived ? "已归档" : "最近对话", items.filter { archived || $0.pinned != true })
                            if items.isEmpty { Text("没有匹配的对话").foregroundStyle(.secondary) }
                        } else if error.isEmpty { ProgressView() }
                    }
                }.scrollDismissesKeyboard(.interactively).refreshable { await search() }
                Divider()
                Button { archived.toggle() } label: {
                    HStack {
                        Label(archived ? "返回最近对话" : "已归档",systemImage:archived ? "arrow.left" : "archivebox")
                        Spacer()
                        Image(systemName:"chevron.right").font(.caption)
                    }.font(.subheadline).frame(minHeight:44).contentShape(Rectangle())
                }.padding(.horizontal,10)
                HStack(spacing:4) {
                    ForEach(Appearance.allCases,id:\.self) { item in
                        Button { appearance = item } label: {
                            VStack(spacing:5) {
                                Image(systemName:item == .system ? "circle.lefthalf.filled" : item == .light ? "sun.max":"moon")
                                Text(item.rawValue).font(.caption)
                            }.frame(maxWidth:.infinity,minHeight:54)
                                .background(appearance == item ? Color(uiColor:.secondarySystemGroupedBackground) : Color.clear,in:RoundedRectangle(cornerRadius:14))
                                .foregroundStyle(appearance == item ? BuddyStyle.accent : Color.secondary)
                        }.accessibilityAddTraits(appearance == item ? .isSelected : [])
                    }
                }.padding(4).background(Color.primary.opacity(0.05),in:RoundedRectangle(cornerRadius:18))
            }.padding(.horizontal,14).padding(.vertical,10).buttonStyle(.plain)
            .background(Color(uiColor:.systemBackground))

            .disabled(creating || saving)
            .sheet(item:$managing) { item in
                VStack(alignment:.leading,spacing:4) {
                    Text(item.title).lineLimit(1).font(.headline).padding(12)
                    Divider()
                    Button("重命名",systemImage:"pencil") {
                        name = item.title
                        managing = nil
                        editing = item
                    }
                    Button(item.pinned == true ? "取消置顶":"置顶",systemImage:"pin") {
                        managing = nil
                        save(item,"pinned",String(item.pinned != true))
                    }
                    Button(item.archived ? "取消归档":"归档",systemImage:"archivebox") {
                        managing = nil
                        save(item,"archived",String(!item.archived))
                    }
                }.buttonStyle(OptionStyle()).padding(20).buddySheet()
            }
            .sheet(item:$editing) { item in
                BuddyPrompt(title:"重命名对话",message:"最多 100 个字符，修改将同步到电脑。",action:"保存",input:$name) {
                    save(item,"title",name.trimmingCharacters(in:.whitespacesAndNewlines))
                }
            }
            .sheet(isPresented:$failed) {
                BuddyPrompt(title:"未能更新对话",message:"请检查连接、电脑授权和最新对话状态后重试。")
            }
            .toolbar(.hidden,for:.navigationBar)
            .interactiveDismissDisabled(creating)
            .task(id:[query,session.workspace?.listStamp ?? ""]) { await search() }
        }
    }

    @MainActor func search() async {
        let request = UUID()
        searchID = request
        let term = query
        let api = Client(origin:access.origin,pin:access.pin)
        defer { api.close() }
        do {
            if !term.isEmpty { try await Task.sleep(for:.milliseconds(250)) }
            let result = try await api.directory(access,search:term)
            guard !Task.isCancelled, searchID == request, term == query else { return }
            directory = result
            error = ""
        } catch {
            if !Task.isCancelled && searchID == request && term == query { directory = nil; self.error = "无法读取对话，请检查电脑连接后下拉重试。" }
        }
    }

    @MainActor func create() async {
        guard !creating else { return }
        creating = true
        defer { creating = false }
        let api = Client(origin:access.origin,pin:access.pin)
        defer { api.close() }
        do {
            let id = try await api.create(access,id:command)
            session.select(Conversation(id:id,title:"新对话",archived:false))
            dismiss()
        } catch { self.error = "无法新建对话，请检查连接和授权。" }
    }
}

private struct ZoomPreview: View {
    let image:UIImage
    @State private var zoom:CGFloat = 1
    var body: some View {
        GeometryReader { viewport in
            ScrollView([.horizontal,.vertical]) {
                Image(uiImage:image).resizable().scaledToFit()
                    .frame(width:viewport.size.width * zoom)
                    .frame(minHeight:viewport.size.height)
                    .onTapGesture(count:2) { zoom = zoom == 1 ? 2 : 1 }
                    .accessibilityAction(named:"切换缩放") { zoom = zoom == 1 ? 2 : 1 }
            }
        }
    }
}

struct Preview: View {
    @ObservedObject var session:Session
    let path:String
    @State private var result: WorkResult?
    @State private var loading = true
    @State private var attempt = 0

    var body: some View {
        Group {
            if loading { ProgressView("正在预览…") }
            else if let text = result?.body, !text.isEmpty {
                ScrollView {
                    MobileMarkdown(text:text).padding(16)
                        .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:16))
                    if result?.truncated == true { Text("仅显示部分内容").font(.caption) }
                }
            } else if let raw = result?.image?.split(separator:",").last,
                      let data = Data(base64Encoded:String(raw)), let image = UIImage(data:data) {
                ZoomPreview(image:image)
            } else {
                ContentUnavailableView {
                    Label(result?.body == "" ? "没有可预览的文字" : "无法预览",systemImage:"doc.badge.ellipsis")
                } description: {
                    Text(session.workspace?.node != nil ? "请检查执行节点连接、文件版本和预览权限。" : "请检查电脑连接、文件和预览权限。扫描件可在电脑授权原件后查看。")
                } actions: {
                    Button("重试") { attempt += 1 }
                }
            }
        }
        .padding()
        .task(id:attempt) {
            loading = true
            let response = await session.work("preview",path:path,quiet:true)
            guard !Task.isCancelled else { return }
            result = response
            loading = false
        }
    }
}

private struct MobileMarkdown: View {
    let text:String
    private enum Block { case line(String), code(String), table([[String]]) }
    private var blocks:[Block] {
        let lines = text.components(separatedBy:"\n")
        var result:[Block] = [], i = 0
        func cells(_ s:String) -> [String] {
            s.trimmingCharacters(in:.whitespaces).trimmingCharacters(in:CharacterSet(charactersIn:"|"))
                .components(separatedBy:"|").map{$0.trimmingCharacters(in:.whitespaces)}
        }
        while i < lines.count {
            let line = lines[i]
            i += 1
            if line.hasPrefix("```") {
                let start = i
                while i < lines.count && !lines[i].hasPrefix("```") { i += 1 }
                result.append(.code(lines[start..<i].joined(separator:"\n")))
                i += 1
            } else if i < lines.count && line.contains("|") && lines[i].contains("|") &&
                        cells(lines[i]).allSatisfy({$0.range(of:"^:?-{3,}:?$",options:.regularExpression) != nil}) {
                i += 1
                var rows = [cells(line)]
                while i < lines.count && lines[i].contains("|") { rows.append(cells(lines[i])); i += 1 }
                result.append(.table(rows))
            } else if !line.isEmpty { result.append(.line(line)) }
        }
        return result
    }
    func inline(_ s:String) -> Text {
        Text((try? AttributedString(markdown:s,options:.init(interpretedSyntax:.inlineOnlyPreservingWhitespace))) ?? AttributedString(s))
    }
    var body: some View {
        let content = blocks
        VStack(alignment:.leading,spacing:9) {
            ForEach(content.indices,id:\.self) { i in
                switch content[i] {
                case .line(let s):
                    if let prefix = s.range(of:"^#{1,6} ",options:.regularExpression) {
                        inline(String(s[prefix.upperBound...])).font(.headline)
                    } else { inline(s.replacingOccurrences(of:"^[-*] ",with:"• ",options:.regularExpression)) }
                case .code(let s):
                    CodeSnippet(text:s)
                case .table(let rows):
                    let columns = CGFloat(max(1, rows.map(\.count).max() ?? 1))
                    ScrollView(.horizontal) {
                        Grid(alignment:.leading,horizontalSpacing:16,verticalSpacing:10) {
                            ForEach(rows.indices,id:\.self) { r in
                                GridRow {
                                    ForEach(rows[r].indices,id:\.self) { c in
                                        inline(rows[r][c])
                                            .containerRelativeFrame(.horizontal,alignment:.leading) { width,_ in
                                                max(92, (width - 28 - 16 * (columns - 1)) / columns)
                                            }
                                    }
                                }.fontWeight(r == 0 ? .semibold:.regular).monospacedDigit()
                                Divider()
                            }
                        }.padding(14)
                    }.background(BuddyStyle.accent.opacity(0.055),in:RoundedRectangle(cornerRadius:14))
                        .overlay(RoundedRectangle(cornerRadius:14).stroke(Color.primary.opacity(0.07)))
                }
            }
        }.frame(maxWidth:.infinity,alignment:.leading).lineSpacing(4).textSelection(.enabled)
        .environment(\.openURL,OpenURLAction { url in
            ["http","https"].contains(url.scheme) ? .systemAction : .discarded
        })
    }
}

private struct CodeSnippet: View {
    let text:String
    @State private var copied = false
    var body: some View {
        VStack(spacing:0) {
            HStack {
                Label("代码",systemImage:"chevron.left.forwardslash.chevron.right")
                Spacer()
                Button {
                    UIPasteboard.general.string = text
                    copied = true
                } label: {
                    Label(copied ? "已复制" : "复制",systemImage:copied ? "checkmark" : "doc.on.doc").frame(minHeight:44)
                }.task(id:copied) {
                    if copied {
                        try? await Task.sleep(for:.seconds(1.5))
                        if !Task.isCancelled { copied = false }
                    }
                }
            }.font(.caption).foregroundStyle(.secondary).padding(.horizontal,14)
            Divider()
            ScrollView(.horizontal) { Text(text).font(.footnote.monospaced()).padding(14) }
        }.background(Color.primary.opacity(0.045),in:RoundedRectangle(cornerRadius:14))
    }
}

private struct TurnActions: View {
    @ObservedObject var session: Session
    let turn: Turn
    let rate:(Bool)->Void
    @State private var showing = false

    var body: some View {
        HStack(spacing: 6) {
            if turn.status == "completed", !turn.answer.isEmpty {
                Button { UIPasteboard.general.string = turn.answer } label: {
                    Label("复制", systemImage: "doc.on.doc").labelStyle(.iconOnly).frame(width:44, height:44)
                }
            }
            if turn.status == "completed", !turn.answer.isEmpty, session.workspace?.enabled == true {
                if session.workspace?.votes != nil {
                    ReplyFeedback(session:session,run:turn.id,rate:rate)
                }
                BuddyMenu("回复操作") {
                    Button("引用此回复",systemImage:"quote.bubble") {
                        Task { await session.quoteReply(turn.id) }
                    }
                    if session.workspace?.canBranch == true {
                        Button("从这里新建分支（仅文字）",systemImage:"arrow.triangle.branch") {
                            Task { await session.branch(turn,retry:false) }
                        }
                    }
                    if session.workspace?.canBranch == true && turn.canRegenerate {
                        Button("用电脑默认模型重新生成（仅回答）",systemImage:"arrow.clockwise") {
                            Task { await session.branch(turn,retry:true) }
                        }
                    }
                } label: {
                    Image(systemName:"ellipsis").frame(width:44,height:44)
                }.accessibilityLabel("更多回复操作")
                    .disabled(!session.online || session.busy || session.deadline != nil)
            }
            if !turn.calls.isEmpty || turn.errorCode != nil || turn.budget != nil || !turn.tools.isEmpty {
                Button { showing = true } label: {
                    Label("执行诊断", systemImage:"waveform.path.ecg").font(.caption).frame(minHeight:44)
                }
            }
        }
        .foregroundStyle(.secondary)
        .sheet(isPresented:$showing) {
            NavigationStack {
                List {
                    if let code = turn.errorCode {
                        if code == "MODEL_CONFIG_MISSING" { Text("电脑已连接，但没有可用模型。请在电脑的「设置 → 模型设置」选择加密配置或输入 API Key。") }
                        Section("异常代码") { Text(code).foregroundStyle(.red) }
                    }
                    if !turn.calls.isEmpty {
                        Section("本轮用量 · \(turn.tokens) tokens") {
                            ForEach(turn.calls.indices, id: \.self) { i in
                                let call = turn.calls[i]
                                let purpose = ["retrieval":"检索", "summary":"摘要"][call.purpose] ?? "回复"
                                VStack(alignment:.leading, spacing:5) {
                                    Text("\(i+1). \(purpose) · \(call.model)")
                                    Text("输入 \(call.input) · 输出 \(call.output)")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                    if let budget = turn.budget {
                        Section("最近一次上下文预算") {
                            LabeledContent("预计输入 / 窗口", value:"\(budget.input) / \(budget.window)")
                            LabeledContent("其中工具定义", value:"\(budget.tools)")
                            LabeledContent("省略历史组数", value:"\(budget.omitted)")
                            LabeledContent("精简工具结果数", value:"\(budget.shortened)")
                        }
                    }
                    if !turn.tools.isEmpty {
                        Section("工具调用") {
                            ForEach(turn.tools) { tool in
                                LabeledContent(tool.label, value:tool.failed ? "失败" : tool.result == nil ? "未返回" : "成功")
                            }
                        }
                    }
                }
                .buddyPanel("执行诊断",close:{ showing = false }) { EmptyView() }
            }
            .presentationDetents([.medium,.large])
        }
    }
}

private struct ApprovalPrompt: View {
    @ObservedObject var session: Session
    let request: PendingApproval
    @State private var reviewing = false
    @State private var sending = false
    @State private var failed = false

    var body: some View {
        Button { reviewing = true } label: {
            HStack {
                Label("等待确认", systemImage:"hand.raised")
                Text(request.name).lineLimit(1).foregroundStyle(.secondary)
                Spacer()
                Text("查看").fontWeight(.medium)
                Image(systemName:"chevron.right").font(.caption)
            }.font(.subheadline).padding(14)
                .background(.thinMaterial,in:RoundedRectangle(cornerRadius:16))
        }
        .padding(.horizontal)
        .disabled(!session.online || sending)
        .sheet(isPresented:$reviewing) {
            NavigationStack {
                ScrollView {
                    VStack(alignment:.leading,spacing:12) {
                        Text(request.name).font(.headline)
                        Text(request.connector).font(.subheadline).foregroundStyle(.secondary)
                        Text("请核对本次操作的完整参数。允许后，电脑将继续执行。")
                        Text(verbatim:request.args).font(.system(.footnote,design:.monospaced))
                            .textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                            .padding().background(.quaternary,in:RoundedRectangle(cornerRadius:12))
                        Text("有效期至 \(request.deadline.formatted(date:.omitted,time:.standard))")
                            .font(.caption).foregroundStyle(.secondary)
                        if failed { Text("未收到确认，请检查连接和最新审批状态。").foregroundStyle(.red) }
                    }.padding()
                }
                .buddyPanel("确认工具操作",close:{ reviewing = false }) { EmptyView() }
                .safeAreaInset(edge:.bottom) {
                    HStack {
                        Button("拒绝",role:.destructive) { submit(false) }.buttonStyle(.bordered)
                        Spacer()
                        if sending { ProgressView() }
                        Button("允许一次") { submit(true) }.buttonStyle(.borderedProminent)
                    }.disabled(sending || !session.online || session.workspace?.approval != request)
                        .padding().background(.bar)
                }
            }
        }
    }

    private func submit(_ allow:Bool) {
        guard !sending else { return }
        sending = true
        failed = false
        Task {
            do {
                try await session.decide(request,allow:allow)
                reviewing = false // SSE removes the prompt after either client decides.
            } catch {
                sending = false
                failed = true
            }
        }
    }
}

private struct GoalHistory: View {
    @ObservedObject var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var records: [GoalRecord] = []
    @State private var next: Int?
    @State private var loading = false
    @State private var failed = false
    @State private var request = UUID()
    private let statuses = ["active":"进行中","paused":"已暂停","blocked":"受阻","complete":"已完成","cleared":"已移除"]
    private let reasons = ["user_paused":"已手动暂停","cleared":"已移除目标","created":"已创建目标",
                           "mode_requires_default":"请切回默认模式","runtime_unavailable":"电脑暂时无法执行",
                           "missing_progress_report":"未收到进度报告"]

    var body: some View {
        NavigationStack {
            List {
                ForEach(records) { record in
                    VStack(alignment:.leading,spacing:8) {
                        HStack {
                            Text(statuses[record.status] ?? record.status).font(.subheadline.bold())
                            Spacer()
                            Text("已执行 \(record.turns) 轮").font(.caption).foregroundStyle(.secondary)
                        }
                        Text(record.text)
                        if !record.reason.isEmpty {
                            Text(reasons[record.reason] ?? record.reason).font(.subheadline).foregroundStyle(.secondary)
                        }
                        Text(Date(timeIntervalSince1970:Double(record.updatedAt)/1000),format:.dateTime.year().month().day().hour().minute())
                            .font(.caption).foregroundStyle(.secondary)
                    }.padding(.vertical,6)
                }
                if loading { ProgressView() }
                else if failed { Button("加载失败，重试") { Task { await load(next) } } }
                else if let next { Button("查看更早记录") { Task { await load(next) } } }
                else if records.isEmpty { Text("暂无目标记录").foregroundStyle(.secondary) }
            }
            .buddyPanel("目标历史",close:{ dismiss() }) { EmptyView() }
            .task(id:session.workspace?.goalRevision) { await load(nil) }
        }
    }

    private func load(_ cursor:Int?) async {
        let id = UUID()
        request = id
        loading = true
        failed = false
        if cursor == nil { records = []; next = nil }
        let result = await session.work("goalHistory",quiet:true,before:cursor)
        guard request == id else { return }
        loading = false
        guard let page = result?.history else { failed = true; return }
        records += page
        next = result?.next
    }
}

private struct ScheduledTasks: View {
    @Binding var selectedRun: String?
    @ObservedObject var session: Session
    @Environment(\.dismiss) private var dismiss
    @State private var creating = false
    @State private var cancelling: ScheduledItem?
    @State private var updating = false
    @State private var changeFailed = false
    @State private var records: [ScheduledItem]?
    @State private var offset: Int?
    @State private var request = UUID()
    @State private var loading = false
    @State private var failed = false
    private let outcomes = ["completed":"成功","running":"执行中","queued":"排队中","waiting_approval":"等待确认",
                            "failed":"失败","cancelled":"已停止","cancelling":"正在停止"]

    var body: some View {
        NavigationStack {
            List {
                if let tasks = records {
                    Section("当前对话 · 时间按手机时区显示") {
                        ForEach(tasks) { task in
                            VStack(alignment:.leading,spacing:8) {
                                HStack(alignment:.top) {
                                    Text(task.title).font(.headline)
                                    Spacer()
                                    if session.workspace?.scheduleGrant != nil, task.revision != nil {
                                        BuddyMenu("管理自动任务") {
                                            if task.status == "active" {
                                                Button("暂停",systemImage:"pause") { change(task,"paused") }
                                            } else if task.status == "paused" {
                                                Button("恢复",systemImage:"play") { change(task,"active") }
                                            }
                                            Button(task.status == "done" ? "移除记录" : "取消任务",systemImage:"trash",role:.destructive) { cancelling = task }
                                        } label: { Image(systemName:"ellipsis.circle").frame(width:44,height:44) }
                                        .accessibilityLabel("管理自动任务").disabled(updating || !session.online)
                                    }
                                }
                                if let time = task.nextAt {
                                    let date = Date(timeIntervalSince1970:Double(time)/1000)
                                    Label("下次执行 · " + date.formatted(date:.abbreviated,time:.shortened),systemImage:"clock")
                                        .font(.subheadline)
                                } else {
                                    Text(task.status == "paused" ? "已暂停" : "定时安排已结束")
                                }
                                Text(task.outcome.map { "最近执行 · " + (outcomes[$0] ?? "状态未知") } ?? "尚无执行记录")
                                    .font(.caption).foregroundStyle(.secondary)
                                if !task.result.isEmpty { Text(task.result).font(.subheadline).textSelection(.enabled) }
                                if let run = task.run, session.timeline.turns.contains(where:{ $0.id == run }) {
                                    Button("查看执行消息",systemImage:"arrow.up.message") {
                                        selectedRun = run
                                        dismiss()
                                    }.buttonStyle(.borderless)
                                }
                            }.padding(.vertical,4)
                        }
                        if let offset {
                            Button("加载更多") { Task { await load(offset) } }.disabled(loading)
                        }
                    }
                }
            }
            .overlay {
                if failed {
                    Button("加载失败，点击重试") { Task { await load() } }
                } else if records == nil {
                    ProgressView()
                } else if records?.isEmpty == true {
                    ContentUnavailableView("当前对话暂无自动任务",systemImage:"calendar",
                        description:Text(session.workspace?.scheduleGrant?.hasPrefix("create:") == true
                            ? "点右上角新建设置时间和任务。" : "请更新电脑端，在「设置 → 执行电脑」解除旧配对后重新扫码。"))
                }
            }
            .sheet(item:$cancelling) { item in
                let done = item.status == "done"
                BuddyPrompt(title:done ? "移除任务记录？":"取消自动任务？",
                            message:item.title + (done ? "\n对话中的执行消息会保留。" : "\n不再触发新轮次，已开始的执行不会停止。"),
                            action:done ? "移除记录":"取消任务",danger:true) { change(item,"cancelled") }
            }
            .onChange(of:session.workspace?.scheduleGrant) { _,_ in cancelling = nil; creating = false }
            .sheet(isPresented:$changeFailed) {
                BuddyPrompt(title:"未确认更改",message:"请核对最新任务状态、网络和电脑授权。")
            }
            .buddyPanel("自动任务",close:{ dismiss() }) {
                if session.workspace?.scheduleGrant?.hasPrefix("create:") == true {
                    Button("新建") { creating = true }.disabled(!session.online)
                }
            }
            .sheet(isPresented:$creating) {
                if let grant = session.workspace?.scheduleGrant {
                    NewSchedule(session:session,grant:grant)
                }
            }
            .refreshable { await load() }
            .task(id:session.online ? session.workspace?.scheduleStamp : nil) { await load() }
        }
    }

    private func change(_ item: ScheduledItem, _ status: String) {
        guard !updating, let grant = session.workspace?.scheduleGrant, let revision = item.revision else { return }
        updating = true
        Task {
            defer { updating = false }
            let result = await session.workspaceRequest(["action":"changeSchedule","id":item.id,
                "grant":grant,"revision":String(revision),"status":status])
            changeFailed = result == nil
            await load()
        }
    }

    private func load(_ start: Int = 0) async {
        let sid = session.sid, stamp = session.workspace?.scheduleStamp
        let token = UUID()
        request = token
        loading = true
        failed = false
        defer { if request == token { loading = false } }
        let response = await session.workspaceRequest(["action":"schedules","offset":String(start),"stamp":stamp ?? ""])
        guard request == token, !Task.isCancelled, sid == session.sid, stamp == session.workspace?.scheduleStamp else { return }
        guard let tasks = response?.tasks else { failed = true; records = nil; offset = nil; return }
        records = start == 0 ? tasks : (records ?? []) + tasks
        offset = response?.next
    }
}

private struct NewSchedule: View {
    @ObservedObject var session: Session
    let grant: String
    @Environment(\.dismiss) private var dismiss
    @State private var source = ""
    @State private var preview: SchedulePreview?
    @State private var command = UUID()
    @State private var busy = false
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("每个工作日早上9点整理待办",text:$source,axis:.vertical)
                        .disabled(busy)
                        .onChange(of:source) { _,_ in preview = nil; problem = ""; command = UUID() }
                } footer: {
                    Text("先写时间，再写任务。按电脑时区解析，例如「30分钟后提醒我复盘」。")
                }
                if let preview {
                    Section(preview.rule == "once" ? "执行一次" : "重复执行") {
                        Text(preview.prompt)
                        let date = Date(timeIntervalSince1970:Double(preview.nextAt)/1000)
                        LabeledContent("首次执行（手机时间）",value:date.formatted(date:.abbreviated,time:.shortened))
                        LabeledContent("电脑时区",value:preview.zone)
                        Text("任务在当前对话中按电脑权限执行。断开配对或撤销授权不会取消已建任务。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            }
            .buddyPanel("新建自动任务",busy:busy,close:{ dismiss() }) {
                Button(preview == nil ? "预览" : "确认创建") { Task { await submit() } }
                    .disabled(source.isEmpty || busy || !session.online)
            }
            .interactiveDismissDisabled(busy)
        }
    }

    private func submit() async {
        guard !busy, session.workspace?.scheduleGrant == grant else { return }
        busy = true
        defer { busy = false }
        problem = ""
        var args = ["grant":grant,"source":source,"id":command.uuidString.lowercased()]
        if let preview {
            args["action"] = "createSchedule"
            args["anchor"] = String(preview.anchor)
            args["nextAt"] = String(preview.nextAt)
            if await session.workspaceRequest(args) != nil { dismiss() }
            else {
                self.preview = nil
                problem = "未确认创建结果，请检查任务列表或重新预览。"
            }
        } else {
            args["action"] = "previewSchedule"
            preview = await session.workspaceRequest(args)?.schedulePreview
            if preview == nil { problem = "无法预览，请检查时间、任务内容和电脑连接。" }
        }
    }
}

private struct ReplyFeedback: View {
    @ObservedObject var session: Session
    let run: String
    let rate:(Bool)->Void
    var body: some View {
        HStack(spacing:6) {
            voteButton(true)
            voteButton(false)
        }.disabled(!session.online)
    }

    private func voteButton(_ positive:Bool) -> some View {
        let active = session.workspace?.votes?[run] == (positive ? "up" : "down")
        let icon = positive ? "hand.thumbsup" : "hand.thumbsdown"
        return Button {
            rate(positive)
        } label: {
            Image(systemName:icon + (active ? ".fill" : "")).frame(width:44,height:44)
        }
        .accessibilityLabel(positive ? "有帮助" : "没有帮助")
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

private struct FeedbackSheet: View {
    @ObservedObject var session: Session
    let run: String
    let up: Bool
    let dismiss:()->Void
    @State private var visible = false
    @State private var tags = Set<String>()
    @State private var detail = ""
    @State private var busy = false
    @State private var failed = false
    private let choices = [
        ("solved","解决了我的问题","没有解决我的问题"),
        ("instructions","遵循了我的指示","没有遵循指示"),
        ("quality","代码/输出质量好","代码/输出有误"),
        ("speed","快速高效","耗时太长"),
        ("initiative","有帮助的自主行为","执行了多余操作"),
        ("other","其他","其他")
    ]
    private var empty: Bool { tags.isEmpty && detail.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment:.bottom) {
                Color.black.opacity(visible ? 0.28 : 0).ignoresSafeArea()
                    .onTapGesture { if !busy { dismiss() } }
                VStack(spacing:0) {
                    Capsule().fill(.quaternary).frame(width:38,height:4).padding(.top,10)
                    HStack {
                        Text("提交反馈").font(.title3.bold())
                        Spacer()
                        Button("提交") { submit(clear:false) }.buttonStyle(BuddyAction())
                            .disabled(empty || busy || detail.utf16.count > 2000 || !session.online)
                        Button { dismiss() } label: {
                            Image(systemName:"xmark").frame(width:44,height:44).contentShape(Rectangle())
                        }.disabled(busy).accessibilityLabel("关闭反馈")
                    }.padding(.leading,20).padding(.trailing,6).padding(.vertical,6)
                        .contentShape(Rectangle())
                        .gesture(DragGesture().onEnded { if $0.translation.height > 55 && !busy { dismiss() } })
                    feedbackForm
                }
                .frame(height:min(geo.size.height,session.workspace?.votes?[run] == nil ? 434 : 506))
                .background {
                    UnevenRoundedRectangle(topLeadingRadius:24,topTrailingRadius:24)
                        .fill(Color(uiColor:.systemBackground))
                        .ignoresSafeArea(.container,edges:.bottom)
                }
                .offset(y:visible ? 0 : geo.size.height + geo.safeAreaInsets.bottom)
            }
        }.foregroundStyle(.primary).buttonStyle(.plain)
            .onAppear { withAnimation(.easeOut(duration:0.2)) { visible = true } }
            .accessibilityAction(.escape) { if !busy { dismiss() } }
    }

    private var feedbackForm:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:16) {
                LazyVGrid(columns:[GridItem(.adaptive(minimum:148),alignment:.leading)],spacing:10) {
                    ForEach(choices,id:\.0) { item in
                        let active = tags.contains(item.0)
                        Button {
                            if active { tags.remove(item.0) } else { tags.insert(item.0) }
                        } label: {
                            HStack(spacing:4) {
                                Image(systemName:active ? "checkmark" : "plus")
                                Text(up ? item.1 : item.2).multilineTextAlignment(.leading)
                            }
                            .font(.subheadline).padding(.horizontal,10).padding(.vertical,9)
                            .background(active ? BuddyStyle.accent.opacity(0.12) : .clear,in:Capsule())
                            .overlay(Capsule().stroke(active ? BuddyStyle.accent : Color.secondary.opacity(0.25)))
                        }.accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
                TextField("填写详情（选填）",text:$detail,axis:.vertical)
                    .lineLimit(4...8).padding(12)
                    .background(Color(uiColor:.secondarySystemBackground),in:RoundedRectangle(cornerRadius:14))
                Text("反馈保存在执行电脑，不会发给模型。").font(.footnote).foregroundStyle(.secondary)
                if detail.utf16.count > 2000 { Text("详情超过 2000 字符").foregroundStyle(.red) }
                if failed { Text("未能保存，请检查电脑连接和授权后重试。").foregroundStyle(.red) }
                if session.workspace?.votes?[run] != nil {
                    Text("再次提交会替换原反馈。").font(.footnote).foregroundStyle(.secondary)
                    Button("撤回反馈",role:.destructive) { submit(clear:true) }
                }
            }.padding().disabled(busy)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func submit(clear: Bool) {
        guard !busy else { return }
        busy = true
        var body = ["action":"feedback","run":run,"vote":clear ? "clear" : (up ? "up" : "down")]
        if !clear {
            body["reasons"] = tags.sorted().joined(separator:",")
            body["detail"] = detail
        }
        Task {
            defer { busy = false }
            if await session.workspaceRequest(body) != nil { dismiss() }
            else { failed = true }
        }
    }
}

extension View {
    func buddySheet(height:CGFloat = 260) -> some View {
        presentationDetents([.height(height),.large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(26)
            .presentationBackground { Color(uiColor:.systemBackground) }
    }

    func buddyPanel<Actions:View>(_ title:String,busy:Bool = false,close:@escaping ()->Void,
                                  @ViewBuilder actions:()->Actions) -> some View {
        let buttons = actions()
        return toolbar(.hidden,for:.navigationBar)
            .scrollContentBackground(.hidden)
            .background(Color(uiColor:.systemGroupedBackground))
            .safeAreaInset(edge:.top,spacing:0) {
                HStack(spacing:10) {
                    Button(action:close) {
                        Image(systemName:"xmark").font(.subheadline.weight(.medium))
                            .frame(width:34,height:34).background(Color.primary.opacity(0.06),in:Circle())
                            .frame(width:44,height:44)
                    }.buttonStyle(.plain).accessibilityLabel("关闭").disabled(busy)
                    Text(title).font(.headline).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength:0)
                    buttons.buttonStyle(BuddyAction())
                }.padding(.leading,10).padding(.trailing,16).padding(.vertical,10)
                    .background(Color(uiColor:.systemBackground))
            }.presentationCornerRadius(26)
    }
}

private struct BuddyAction: ButtonStyle {
    var danger = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration:Configuration) -> some View {
        configuration.label.font(.subheadline.bold()).foregroundStyle(.white)
            .padding(.horizontal,18).frame(minHeight:38)
            .background(danger ? Color.red : BuddyStyle.accent,in:Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.72 : 1) : 0.4)
    }
}

struct BuddyPrompt: View {
    let title:String
    let message:String
    var action:String = "知道了"
    var danger = false
    var input:Binding<String>?
    var submit:(()->Void)? = nil
    @Environment(\.dismiss) private var dismiss
    private var invalid:Bool {
        guard let text = input?.wrappedValue else { return false }
        return text.utf16.count > 100 || text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:16) {
                Text(title).font(.title3.bold())
                if let input {
                    TextField("对话名称",text:input).textFieldStyle(.plain).padding(14)
                        .background(Color.primary.opacity(0.06),in:RoundedRectangle(cornerRadius:14))
                }
                Text(message).font(.subheadline).foregroundStyle(.secondary).lineSpacing(4)
            }.frame(maxWidth:.infinity,alignment:.leading).padding(24)
        }.safeAreaInset(edge:.bottom) {
            HStack(spacing:24) {
                Spacer()
                if submit != nil { Button("取消") { dismiss() }.buttonStyle(.plain) }
                Button(action) { dismiss(); submit?() }.buttonStyle(BuddyAction(danger:danger)).disabled(invalid)
            }.padding(20)
        }.buddySheet(height:input == nil ? 214 : 266)
    }
}

// Wait for dismissal before presenting another picker or confirmation.
struct BuddyMenu<Content:View,Trigger:View>: View {
    let title:String
    let content:Content
    let label:Trigger
    @State private var open = false
    @State private var pending:(() -> Void)?
    @State private var height:CGFloat = 210

    init(_ title:String,@ViewBuilder content:()->Content,@ViewBuilder label:()->Trigger) {
        self.title = title
        self.content = content()
        self.label = label()
    }

    var body:some View {
        Button { open = true } label: { label }.buttonStyle(.plain)
            .sheet(isPresented:$open,onDismiss:{
                let action = pending
                pending = nil
                action?()
            }) {
                ScrollView {
                    VStack(alignment:.leading,spacing:6) {
                        Text(title).font(.headline).padding(12)
                        Divider()
                        content.buttonStyle(MenuAction { action in
                            pending = action
                            open = false
                        })
                    }.padding(18)
                    .onGeometryChange(for:CGFloat.self) { proxy in
                        ceil(proxy.size.height)
                    } action: { measured in
                        height = min(480,max(108,measured))
                    }
                }.buddySheet(height:height)
            }
    }
}

private struct MenuAction: PrimitiveButtonStyle {
    let select:(@escaping () -> Void) -> Void
    func makeBody(configuration:Configuration) -> some View {
        Button(role:configuration.role) {
            select { configuration.trigger() }
        } label: {
            configuration.label
        }.buttonStyle(OptionStyle())
    }
}
