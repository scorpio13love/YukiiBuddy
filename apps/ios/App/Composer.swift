import SwiftUI
import PhotosUI
import Vision
import UniformTypeIdentifiers
import ImageIO

struct Composer: View {
    @ObservedObject var session: Session
    @Binding var composing: Bool
    @Binding var tools: Bool
    @Binding var tab: Int
    @State private var choosingTarget = false
    @State private var trigger: (sid:String?,text:String,original:String,refs:[Reference],intent:String)?
    var body: some View {
        VStack(spacing:4) {
            RichDraft(session:session,focused:$composing) { symbol, restored in
                tab = symbol == "@" ? 0 : 1
                trigger = (session.sid,restored,session.draft,session.refs,session.intent)
                composing = false
                tools = true
            }.id(session.sid)
            .overlay(alignment:.leading) {
                if !session.hasDraft {
                    Text("发消息，@ 引用，/ 选技能").foregroundStyle(.tertiary).allowsHitTesting(false)
                }
            }.padding(.horizontal,10)
            HStack(spacing:4) {
                Button { composing = false; tab = 0; tools = true } label: {
                    Image(systemName:"plus").font(.system(size:19,weight:.medium))
                        .frame(width:36,height:36).background(Color.primary.opacity(0.055),in:Circle())
                        .frame(width:44,height:44)
                }.accessibilityLabel("工作台").disabled(session.busy || session.deadline != nil)
                Button {
                    composing = false
                    choosingTarget = true
                } label: {
                    HStack(spacing:6) {
                        Image(systemName:"desktopcomputer")
                        Text(session.workspace?.node ?? "执行电脑").lineLimit(1)
                        Image(systemName:"chevron.down").font(.caption2)
                    }.font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                        .padding(.horizontal,8).frame(minHeight:44)
                }
                .sheet(isPresented:$choosingTarget) {
                    VStack(alignment:.leading,spacing:18) {
                        Text("当前对话").font(.headline)
                        HStack {
                            Label(session.workspace?.node ?? "连接的电脑",systemImage:"desktopcomputer")
                            Spacer()
                            Image(systemName:"checkmark").foregroundStyle(BuddyStyle.accent)
                        }
                        Button {
                            if !session.draft.hasPrefix("/computer ") { session.draft = "/computer " + session.draft }
                            choosingTarget = false
                            composing = true
                        } label: {
                            Label("使用电脑控制",systemImage:"cursorarrow.click").frame(maxWidth:.infinity,minHeight:48)
                                .background(BuddyStyle.accent.opacity(0.10),in:RoundedRectangle(cornerRadius:16))
                        }.disabled(session.busy || session.deadline != nil || session.intent != "send" || !session.refs.isEmpty || session.modelID != nil)
                    }.padding(24).presentationBackground { Color(uiColor:.systemBackground) }.presentationCornerRadius(30).presentationDetents([.height(230),.large]).presentationDragIndicator(.visible)
                }
                Spacer(minLength:0)
                if session.hasDraft {
                    Button { session.clearDraft() } label: {
                        Image(systemName:"eraser").font(.system(size:18,weight:.medium))
                            .foregroundStyle(.secondary).frame(width:44,height:44).contentShape(Rectangle())
                    }.accessibilityLabel("清空草稿").disabled(session.busy)
                }
                sendButton
            }.buttonStyle(.plain)
        }.padding(8).background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:26))
            .overlay(RoundedRectangle(cornerRadius:26).stroke(composing ? BuddyStyle.accent.opacity(0.45) : Color.primary.opacity(0.10),lineWidth:1))
            .shadow(color:.black.opacity(0.06),radius:14,y:4).padding(.horizontal,14).padding(.vertical,8)
            .onChange(of:tools) { _, open in
                guard !open, let trigger else { return }
                self.trigger = nil
                guard trigger.sid == session.sid else { return }
                // Cancelling the picker must not swallow a typed slash or at sign.
                if session.refs == trigger.refs, session.intent == trigger.intent,
                   session.draft == trigger.original { session.draft = trigger.text }
                composing = true
            }
    }

    @ViewBuilder private var sendButton: some View {
            if session.workspace?.enabled == true, let active = session.timeline.turns.last(where:{["queued","running","waiting_approval"].contains($0.status)}) {
                Button { Task { _ = await session.work("stop",run:active.id) } } label: {
                    Image(systemName:"stop.circle.fill").font(.largeTitle).frame(width:44,height:44)
                }.accessibilityLabel("停止生成")
            } else if !session.online {
                Button {
                    composing = false
                    session.deferSend()
                } label: {
                    Text("重连后发送")
                        .font(.subheadline.weight(.medium))
                        .multilineTextAlignment(.center)
                        .padding(.horizontal,10).frame(minHeight:34)
                        .background(.quaternary,in:Capsule())
                        .frame(minHeight:44)
                }.layoutPriority(1)
                    .disabled(!session.canDefer || session.busy || session.deadline != nil)
            } else {
                Button {
                    composing = false
                    Task { await session.send() }
                } label: { Image(systemName:"arrow.up").font(.system(size:19,weight:.bold)).foregroundStyle(.white)
                    .frame(width:36,height:36).background(session.draft.isEmpty ? Color.secondary.opacity(0.35) : BuddyStyle.accent,in:Circle())
                    .frame(width:44,height:44) }
                .accessibilityLabel("发送").disabled(session.deadline != nil || session.busy || session.draft.isEmpty)
            }
    }
}

struct WorkStrip: View {
    @ObservedObject var session:Session
    var body: some View {
        if session.workspace?.phoneModels?.isEmpty == false || session.modelID != nil {
            HStack {
                BuddyMenu("选择模型") {
                    Button("跟随电脑 · " + (session.workspace?.defaultModel ?? "默认模型")) {
                        session.selectModel(nil)
                    }
                    Text("此对话的消息与计划").font(.caption).foregroundStyle(.secondary).padding(.horizontal,12)
                    Group {
                        ForEach(session.workspace?.phoneModels ?? []) { model in
                            Button { session.selectModel(model.id) } label: {
                                Label(model.provider + " · " + model.model,
                                      systemImage:session.modelID == model.id ? "checkmark" : "cpu")
                            }
                        }
                    }
                } label: {
                    HStack(spacing:5) {
                        Text(session.modelID == nil ? "跟随电脑 · " + (session.workspace?.defaultModel ?? "默认模型") :
                                session.selectedModel?.model ?? "模型已失效，请重新选择")
                            .lineLimit(1).truncationMode(.middle)
                        Image(systemName:"chevron.down")
                    }.font(.subheadline).frame(minHeight:40)
                }.disabled(!session.online || session.busy || session.deadline != nil)
                Spacer()
            }.padding(.horizontal)
        }
        if let goal = session.workspace?.goal {
            HStack(spacing:12) {
                Image(systemName:goal.status == "complete" ? "checkmark.circle.fill":"scope")
                    .font(.title3).foregroundStyle(goal.status == "complete" ? Color.green : BuddyStyle.accent)
                VStack(alignment:.leading,spacing:4) {
                    Text(["active":"目标进行中","paused":"目标已暂停","blocked":"需要补充信息","complete":"目标已完成"][goal.status] ?? "目标").font(.caption.bold())
                    Text(goal.text).lineLimit(2).font(.subheadline)
                }
                Spacer()
                BuddyMenu("当前目标") {
                    if goal.status != "complete" {
                        Button(goal.status == "active" ? "暂停" : "继续") {
                            Task { _ = await session.work(goal.status == "active" ? "pause":"resume") }
                        }
                    }
                    Button("移除目标",systemImage:"trash",role:.destructive) { Task { _ = await session.work("clear") } }
                } label: { Image(systemName:"ellipsis").frame(width:44,height:44) }
                .accessibilityLabel("管理目标")
            }.padding(.leading,14).padding(.trailing,4).padding(.vertical,10)
                .background(Color(uiColor:.secondarySystemBackground),in:RoundedRectangle(cornerRadius:18))
                .padding(.horizontal,14).padding(.top,10)
        }

    }
}

struct BuddySearch: View {
    @Binding var text:String
    let prompt:String
    var body: some View {
        HStack(spacing:9) {
            Image(systemName:"magnifyingglass").foregroundStyle(.secondary)
            TextField(prompt,text:$text).textFieldStyle(.plain).autocorrectionDisabled()
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName:"xmark.circle.fill").foregroundStyle(.secondary).frame(width:36,height:44)
                }.buttonStyle(.plain).accessibilityLabel("清空搜索")
            }
        }.font(.subheadline).padding(.leading,14).padding(.trailing,6).frame(minHeight:44)
            .background(Color.primary.opacity(0.055),in:RoundedRectangle(cornerRadius:14))
    }
}

private struct ToolTile: View {
    let title:String
    let icon:String
    var body: some View {
        VStack(spacing:8) {
            Image(systemName:icon).font(.system(size:21,weight:.medium)).foregroundStyle(.primary)
                .frame(width:46,height:46).background(Color(uiColor:.secondarySystemBackground),in:RoundedRectangle(cornerRadius:15))
            Text(title).font(.caption.weight(.medium)).foregroundStyle(.primary)
        }.frame(maxWidth:.infinity).contentShape(Rectangle())
    }
}

private struct ChoiceCard: View {
    @ObservedObject var session: Session
    let ref: Reference
    let skill: Bool
    let detail: WorkResult.SkillDetail?
    @State private var expanded = false
    private var selected: Bool { session.refs.contains(ref) }
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            Button {
                if let index = session.refs.firstIndex(of:ref) { session.refs.remove(at:index) }
                else { session.refs.append(ref) }
                session.persistDraft()
            } label: {
                HStack(spacing:12) {
                    Image(systemName:skill ? "sparkles":"books.vertical")
                        .foregroundStyle(BuddyStyle.accent).frame(width:40,height:40)
                        .background(BuddyStyle.accent.opacity(0.1),in:RoundedRectangle(cornerRadius:13))
                    VStack(alignment:.leading,spacing:4) {
                        Text(ref.label).font(.subheadline.weight(.semibold))
                        if skill {
                            Text([detail?.category,ref.version].compactMap{$0}.joined(separator:" · "))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }.multilineTextAlignment(.leading)
                    Spacer()
                    Image(systemName:selected ? "checkmark.circle.fill":"plus.circle")
                        .font(.title3).foregroundStyle(BuddyStyle.accent)
                }.contentShape(Rectangle())
            }.disabled(!selected && session.refs.count >= 8)
            if let summary = detail?.summary {
                Text(summary).font(.subheadline).foregroundStyle(.secondary).lineSpacing(3)
            }
            if let example = detail?.example {
                Button { expanded.toggle() } label: {
                    Label(expanded ? "收起示例":"查看示例",systemImage:expanded ? "chevron.up":"chevron.down")
                        .font(.caption.bold()).foregroundStyle(BuddyStyle.accent)
                }
                if expanded { Text(example).font(.subheadline).textSelection(.enabled) }
            }
        }.buttonStyle(.plain).padding(14)
            .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:18))
            .overlay(RoundedRectangle(cornerRadius:18).stroke(selected ? BuddyStyle.accent : Color.primary.opacity(0.06)))
    }
}

struct WorkspaceSheet: View {
    @ObservedObject var session:Session
    @Environment(\.dismiss) private var dismiss
    @State private var history = true
    @State private var choices:WorkResult?
    @Binding var tab: Int
    @State private var query = ""
    @State private var transfer: Task<Void,Never>?
    private var uploading: Bool { transfer != nil }
    @State private var importing = false
    @State private var photo: PhotosPickerItem?
    @State private var extracting = false
    @State private var expandedTools = false
    @State private var explaining = false
    private var workspaceHeader: some View {
        VStack(spacing:8) {
            HStack(spacing:14) {
                Text("工作台").font(.title3.bold())
                Spacer()
                Button { expandedTools.toggle() } label: {
                    HStack(spacing:4) {
                        Text("提取文字")
                        Image(systemName:expandedTools ? "chevron.up":"chevron.down").font(.caption2)
                    }.font(.subheadline).frame(minHeight:44).contentShape(Rectangle())
                }.foregroundStyle(.secondary)
                Button(session.refs.isEmpty ? "完成" : "完成 (\(session.refs.count))") { dismiss() }
                    .font(.subheadline.bold()).foregroundStyle(Color(uiColor:.systemBackground))
                    .padding(.horizontal,16).frame(height:34).background(Color.primary,in:Capsule())
            }
            if expandedTools {
                VStack(alignment:.leading,spacing:6) {
                    Text("仅提取文字到草稿").font(.caption).foregroundStyle(.secondary)
                    HStack {
                        Button("文本文件",systemImage:"doc") { importing = true }
                        Spacer()
                        Button("照片识字",systemImage:"text.viewfinder") { extracting = true }
                        Spacer()
                        Button("附件说明") { explaining = true }
                    }.font(.subheadline.weight(.medium)).frame(minHeight:44)
                }.padding(12).background(Color(uiColor:.secondarySystemBackground),in:RoundedRectangle(cornerRadius:16))
            }
        }.buttonStyle(.plain).disabled(uploading).padding(.horizontal,18).padding(.top,12).padding(.bottom,6)
            .background(Color(uiColor:.systemBackground))
    }

    private func matches(_ name: String) -> Bool { query.isEmpty || name.localizedCaseInsensitiveContains(query) }
    var body: some View {
        NavigationStack {
            if session.workspace?.enabled == true {
                List {
                    AttachmentPicker(session:session,transfer:$transfer)
                    ScrollView(.horizontal,showsIndicators:false) {
                        HStack(spacing:6) {
                            ForEach(Array(["资料","技能","文件","历史引用"].enumerated()),id:\.offset) { index, title in
                                Button(title) { tab = index }
                                    .font(.subheadline.weight(.medium)).padding(.horizontal,12).padding(.vertical,9)
                                    .foregroundStyle(tab == index ? BuddyStyle.accent : Color.secondary)
                                    .background(tab == index ? BuddyStyle.accent.opacity(0.12) : Color.clear,in:Capsule())
                                    .accessibilityAddTraits(tab == index ? .isSelected : [])
                            }
                        }.buttonStyle(.plain)
                    }.listRowInsets(EdgeInsets(top:4,leading:6,bottom:4,trailing:6))
                    if tab == 3 {
                        Picker("引用范围",selection:$history) {
                            Text("整段对话").tag(true)
                            Text("单条回复").tag(false)
                        }.pickerStyle(.segmented).listRowSeparator(.hidden)
                    }
                    BuddySearch(text:$query,prompt:tab == 3 ? "搜索标题、提问或回复":"搜索当前分类")
                        .listRowSeparator(.hidden)
                    if tab == 3 {
                        QuoteList(session:session,history:history,query:query) { dismiss() }.id(history)
                            .disabled(uploading)
                    } else if tab == 2 && session.workspace?.preview != true {
                        Text("请解除旧版配对后重新扫码")
                    } else if tab == 2 {
                        ProjectFiles(session:session,query:query)
                            .id(session.sid)
                    } else {
                        let rows = ((tab == 0 ? choices?.materials : choices?.skills) ?? []).filter { ref in
                            let detail = choices?.skillDetails?[ref.id ?? ""]
                            return matches(ref.label) || matches(detail?.summary ?? "") || matches(detail?.category ?? "")
                        }
                        ForEach(rows.indices,id:\.self) { i in
                            let ref = rows[i]
                            ChoiceCard(session:session,ref:ref,skill:tab == 1,detail:choices?.skillDetails?[ref.id ?? ""])
                                .listRowSeparator(.hidden).listRowBackground(Color.clear)
                                .id(ref.id ?? ref.source ?? ref.label)
                        }
                        .disabled(uploading)
                        if choices != nil && rows.isEmpty {
                            Text(query.isEmpty ? (tab == 0 ? "当前对话暂无资料":"暂无可用技能") : "没有匹配的结果")
                                .font(.subheadline).foregroundStyle(.secondary).frame(maxWidth:.infinity,minHeight:90).listRowSeparator(.hidden)
                        }
                    }
                    if !session.notice.isEmpty { Text(session.notice).font(.footnote) }
                }
                .listStyle(.plain).scrollContentBackground(.hidden)
                .background(Color(uiColor:.systemBackground)).toolbarBackground(.hidden,for:.navigationBar)
                .scrollDismissesKeyboard(.interactively)
                .tint(BuddyStyle.accent)
                .onChange(of:tab) { _,_ in query = "" }
                 .navigationBarTitleDisplayMode(.inline)
                .fileImporter(isPresented:$importing,allowedContentTypes:[.plainText,.commaSeparatedText]) { result in
                    guard case .success(let url) = result else { return }
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    guard let size = try? url.resourceValues(forKeys:[.fileSizeKey]).fileSize, size <= 16384,
                          let text = try? String(contentsOf:url,encoding:.utf8) else {
                        session.notice = "请选择 16 KB 内的 UTF-8 文本。"; return
                    }
                    insert(text)
                }
                .task(id:photo) {
                    guard let photo else { return }
                    let data = try? await photo.loadTransferable(type:Data.self)
                    let text = await Task.detached {
                        guard let data else { return "" }
                        let request = VNRecognizeTextRequest()
                        request.recognitionLanguages = ["zh-Hans","en-US"]
                        try? VNImageRequestHandler(data:data,options:[:]).perform([request])
                        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator:"\n")
                    }.value
                    if !Task.isCancelled { insert(text) }
                }
                .onDisappear { transfer?.cancel() }
                .interactiveDismissDisabled(uploading)
                .toolbar(.hidden,for:.navigationBar)
                .safeAreaInset(edge:.top,spacing:0) {
                    workspaceHeader
                }
                .photosPicker(isPresented:$extracting,selection:$photo,matching:.images)
                .sheet(isPresented:$explaining) {
                    BuddyPrompt(title:"附件说明",message:"最多引用 8 项，每份附件最多 8 MB。原件传至配对电脑。默认在电脑上识字，扫描 PDF 最多识别 12 页。识别文字保存在会话中。")
                }
                .task(id:"\(tab)-\(session.workspace?.preview == true)") {
                    if tab != 2 && choices == nil { choices = await session.work("choices") }
                }
            } else {
                ContentUnavailableView("此对话仅开放聊天",systemImage:"desktopcomputer",description:Text("请更新电脑端，在「设置 → 执行电脑」解除旧配对后重新扫码。"))
            }
        }
    }

    private func insert(_ text:String) {
        let next = session.draft + (session.draft.isEmpty ? "" : "\n") + text
        guard !text.isEmpty, next.utf16.count <= 4096 else {
            session.notice = "未识别到文字或草稿超过 4096 字。"; return
        }
        session.draft = next
        dismiss()
    }
}

private struct AttachmentPicker: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var session: Session
    @Binding var transfer: Task<Void,Never>?
    private var uploading: Bool { transfer != nil }
    @State private var direct = false
    @State private var chooseFiles = false
    @State private var photos = [PhotosPickerItem]()
    @State private var progress = 0.0
    @State private var status = ""
    @State private var failures = [String]()
    private static let types = ["png","jpg","heic","heif","gif","webp","pdf","docx","xlsx","pptx"]
        .compactMap { UTType(filenameExtension:$0) }

    var body: some View {
        Section {
            if let model = session.visualModel {
                Toggle("图片视觉理解",isOn:$direct).disabled(uploading)
                if direct {
                    Text("仅对接下来选择的图片生效。发送后，图像会传给 " + model + "。电脑仅在内存中保留 30 分钟。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            if uploading {
                HStack {
                    ProgressView(status,value:progress)
                    Button("取消") { transfer?.cancel() }.buttonStyle(.borderless)
                }
            } else {
                HStack {
                    PhotosPicker(selection:$photos,maxSelectionCount:max(1,8-session.refs.count),
                                 matching:.images,preferredItemEncoding:.current) {
                        ToolTile(title:"照片",icon:"photo")
                    }.disabled(!session.online || session.refs.count >= 8)
                    Button { chooseFiles = true } label: {
                        ToolTile(title:"文件",icon:"folder")
                    }.disabled(!session.online || session.refs.count >= 8)
                    Button { session.intent = "plan"; dismiss() } label: {
                        ToolTile(title:"计划",icon:"checklist")
                    }
                    Button { session.intent = "goal"; dismiss() } label: {
                        ToolTile(title:"目标",icon:"scope")
                    }.disabled(session.workspace?.mode != "default" || session.workspace?.goal?.status == "active")
                }.buttonStyle(.plain).padding(.vertical,6).listRowSeparator(.hidden)
            }
            ForEach(session.refs.filter { $0.scope == "attachment" },id:\.source) { ref in
                HStack {
                    Label(ref.visual == true ? "看图 · " + ref.label : ref.label,systemImage:ref.visual == true ? "eye":"paperclip").font(.subheadline).lineLimit(2)
                    Spacer()
                    Button("移除",systemImage:"xmark.circle.fill") {
                        session.refs.removeAll { $0 == ref }
                        session.persistDraft()
                    }.labelStyle(.iconOnly).buttonStyle(.borderless).disabled(uploading)
                }
            }
            ForEach(failures.indices,id:\.self) { i in
                Text(failures[i]).font(.footnote).foregroundStyle(.red)
            }
        }
        .onChange(of:session.visualModel) { _,_ in direct = false }
        .fileImporter(isPresented:$chooseFiles,allowedContentTypes:Self.types,allowsMultipleSelection:true) { result in
            guard case .success(let urls) = result else { return }
            start(urls.count) { index in
                let url = urls[index]
                return try await Task.detached {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    let handle = try FileHandle(forReadingFrom:url)
                    defer { try? handle.close() }
                    guard let bytes = try handle.read(upToCount:8*1024*1024+1) else { throw UploadError.failed }
                    return (url.lastPathComponent,bytes)
                }.value
            }
        }
        .onChange(of:photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            start(items.count) { index in
                guard let data = try await items[index].loadTransferable(type:Data.self),
                      let source = CGImageSourceCreateWithData(data as CFData,nil),
                      let type = CGImageSourceGetType(source), let format = UTType(type as String),
                      Self.types.contains(format), let ext = format.preferredFilenameExtension else {
                    throw UploadError.failed
                }
                return ("照片-\(UUID().uuidString.prefix(6)).\(ext)",data)
            }
        }
    }

    @MainActor private func start(_ count:Int, load:@escaping (Int) async throws -> (String,Data)) {
        guard !uploading, count > 0, let sid = session.sid else { return }
        guard count + session.refs.count <= 8 else { failures = ["附件、资料和技能共可引用 8 项。"]; return }
        failures = []
        let selectedModel = direct ? session.visualModel : nil
        transfer = Task {
            defer { transfer = nil }
            for index in 0..<count {
                if Task.isCancelled || session.sid != sid { return }
                progress = 0
                status = "读取中 · \(index+1)/\(count)"
                var name = "第 \(index+1) 项"
                do {
                    let file = try await load(index)
                    name = file.0
                    try Task.checkCancellation()
                    if session.refs.contains(where:{ $0.source == "文件 · " + name }) { throw UploadError.duplicate }
                    status = "上传并解析 · \(index+1)/\(count)"
                    let isImage = UTType(filenameExtension:(name as NSString).pathExtension)?.conforms(to:.image) == true
                    try await session.attach(file.1,name:name,to:sid,visualModel:isImage ? selectedModel : nil) { progress = $0 }
                } catch {
                    if Task.isCancelled { return }
                    let message: String
                    switch error {
                    case UploadError.duplicate: message = "已引用同名附件，请先移除旧引用或重命名"
                    case UploadError.total: message = "附件和资料内容合计超过 32000 字，请分次发送"
                    case UploadError.tooLarge: message = "超过 8 MB、16000 字或 12 页扫描件限制"
                    case UploadError.noText: message = "没有可提取的文字"
                    case UploadError.missing: message = "电脑缺少解析组件"
                    default: message = "未添加，请检查格式、连接和工作台权限"
                    }
                    failures.append(name + " · " + message)
                }
            }
        }
    }
}

private struct QuoteList: View {
    @ObservedObject var session: Session
    let history: Bool
    let query: String
    let finish: () -> Void
    @State private var result: WorkResult?
    @State private var failed = false

    var body: some View {
        Section(history ? "其他对话 · 最近最多 20 轮问答" : "已完成的回复") {
            if let items = result?.sources {
                ForEach(items) { item in
                    NavigationLink {
                        QuotePreview(session:session,item:item,finish:finish)
                    } label: {
                        Label(item.label,systemImage:history ? "bubble.left.and.bubble.right" : "quote.bubble")
                            .lineLimit(2)
                    }
                }
                if items.isEmpty { Text("没有匹配内容").foregroundStyle(.secondary) }
                if result?.truncated == true { Text("仅显示前 50 项，可搜索缩小范围").font(.footnote) }
            } else if failed { Text("无法加载，请检查连接和共享权限。") }
            else { ProgressView() }
        }
        .task(id:[history ? "history":"replies",query,session.workspace?.listStamp ?? ""]) {
            result = nil
            failed = false
            if !query.isEmpty { try? await Task.sleep(for:.milliseconds(250)) }
            guard !Task.isCancelled else { return }
            let page = await session.workspaceRequest(["action":"sources","kind":history ? "history":"replies","query":query])
            guard !Task.isCancelled else { return }
            result = page
            failed = page?.sources == nil
        }
    }
}

private struct QuotePreview: View {
    @ObservedObject var session: Session
    let item: QuoteSource
    let finish: () -> Void
    @State private var preview: WorkResult?
    @State private var failed = false
    var body: some View {
        ScrollView {
            if let text = preview?.body {
                Text(verbatim:text).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading).padding()
            } else if failed {
                Text("无法引用。请检查来源授权，或选择 16000 字以内的内容。").padding()
            } else { ProgressView() }
        }
        .navigationTitle("引用预览").navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge:.bottom) {
            if let ref = preview?.attachment {
                VStack {
                    if !session.notice.isEmpty { Text(session.notice).font(.caption) }
                    Button("添加引用 · \(ref.chars ?? 0) 字") {
                        if session.addQuote(ref) { finish() }
                    }.buttonStyle(.borderedProminent)
                }.padding().frame(maxWidth:.infinity).background(.bar)
            }
        }
        .task(id:session.workspace?.listStamp) {
            preview = nil
            failed = false
            var body = ["action":"quote","originID":item.originID]
            body["replyID"] = item.replyID
            let response = await session.workspaceRequest(body)
            guard !Task.isCancelled else { return }
            preview = response
            failed = response?.attachment == nil
        }
    }
}

private struct ProjectFiles: View {
    @ObservedObject var session: Session
    let query: String
    @State private var sort = "mtime"
    @State private var names: [String] = []
    @State private var page: WorkResult?
    @State private var failed = false
    @State private var loading = false
    @State private var request = UUID()

    var body: some View {
        Section {
            HStack {
                Text(page?.total.map { "\($0) 个文件" } ?? "项目文件")
                    .font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Picker("排序",selection:$sort) {
                    Text("最近修改").tag("mtime")
                    Text("名称").tag("name")
                    Text("大小").tag("size")
                }.labelsHidden().pickerStyle(.menu)
                Button("刷新",systemImage:"arrow.clockwise") { Task { await load() } }
                    .labelStyle(.iconOnly).buttonStyle(.borderless).disabled(loading)
            }
            ForEach(names,id:\.self) { path in
                NavigationLink { DocumentView(session:session,path:path) } label: {
                    let file = path as NSString
                    Label {
                        VStack(alignment:.leading,spacing:4) {
                            Text(file.lastPathComponent).lineLimit(2)
                            if !file.deletingLastPathComponent.isEmpty {
                                Text(file.deletingLastPathComponent).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    } icon: { DocumentBadge(path:path) }
                }
            }
            if loading { ProgressView() }
            else if failed {
                Button("文件加载失败，重试") { Task { await load(page?.next ?? 0) } }
            } else if let next = page?.next {
                Button("加载更多") { Task { await load(next) } }
            } else if names.isEmpty {
                Text(query.isEmpty ? "暂无可预览的文件" : "没有匹配的文件").foregroundStyle(.secondary)
            }
            if page?.limited == true { Text("部分目录未扫描，结果可能不完整。").font(.footnote) }
        }
        .task(id:"\(session.online)-\(sort)-\(query)") { await load(debounce:true) }
    }

    private func load(_ offset:Int = 0, debounce:Bool = false) async {
        let token = UUID()
        request = token
        loading = true
        failed = false
        defer { if request == token { loading = false } }
        if offset == 0 { page = nil; names = [] }
        if debounce && !query.isEmpty { try? await Task.sleep(for:.milliseconds(250)) }
        guard !Task.isCancelled, token == request else { return }
        let result = await session.workspaceRequest(["action":"files","query":query,"sort":sort,"offset":String(offset)])
        guard !Task.isCancelled, token == request else { return }
        guard let files = result?.files else { failed = true; return }
        var known = Set(names)
        names += files.filter { known.insert($0).inserted }
        page = result
    }
}

// One attachment occupies one UTF-16 position. Only plain text and validated
// references leave the editor. 标签位置只保存在本机草稿中。
private final class InlineTag: NSTextAttachment {
    let reference: Reference?
    init(_ title:String, reference:Reference?, dark:Bool) {
        self.reference = reference
        super.init(data:nil,ofType:nil)
        let label = UILabel()
        label.text = title + "  ×"
        label.font = .preferredFont(forTextStyle:.subheadline)
        label.textColor = dark ? .white : UIColor(BuddyStyle.accent)
        label.lineBreakMode = .byTruncatingMiddle
        label.sizeToFit()
        let size = CGSize(width:min(196,label.bounds.width + 18), height:label.bounds.height + 8)
        label.frame = CGRect(origin:.zero,size:size).insetBy(dx:9,dy:4)
        image = UIGraphicsImageRenderer(size:CGSize(width:size.width+4,height:size.height)).image { context in
            UIColor(BuddyStyle.accent).withAlphaComponent(dark ? 0.45 : 0.12).setFill()
            UIBezierPath(roundedRect:CGRect(origin:.zero,size:size),cornerRadius:9).fill()
            label.drawText(in:label.frame)
        }
        bounds = CGRect(x:0,y:-7,width:size.width+4,height:size.height)
        accessibilityLabel = title
    }
    required init?(coder:NSCoder) { nil }
}

private struct RichDraft: UIViewRepresentable {
    @ObservedObject var session: Session
    @Binding var focused: Bool
    @Environment(\.colorScheme) var scheme
    @Environment(\.dynamicTypeSize) var typeSize
    let open: (String,String)->Void
    var mode:String { session.intent }
    var attributes:[NSAttributedString.Key:Any] {
        [.font:UIFont.preferredFont(forTextStyle:.body),.foregroundColor:UIColor.label]
    }
    func makeCoordinator() -> Editor { Editor(self) }
    func makeUIView(context:Context) -> UITextView {
        let view = UITextView()
        view.backgroundColor = .clear
        view.delegate = context.coordinator
        view.textContainer.lineFragmentPadding = 0
        view.accessibilityLabel = "消息输入框"
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = UIEdgeInsets(top:8,left:0,bottom:8,right:0)
        view.allowsEditingTextAttributes = false
        view.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
        return view
    }
    func sizeThatFits(_ proposal:ProposedViewSize,uiView:UITextView,context:Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        let height = uiView.sizeThatFits(CGSize(width:width,height:.greatestFiniteMagnitude)).height
        return CGSize(width:width,height:min(166,max(44,height)))
    }
    func updateUIView(_ view:UITextView,context:Context) {
        let editor = context.coordinator
        editor.parent = self
        let state = Snapshot(text:session.draft,refs:session.refs,mode:mode,dark:scheme == .dark,size:typeSize)
        if !session.hasDraft && view.markedTextRange != nil { view.unmarkText() }
        if view.markedTextRange == nil && editor.last != state {
            editor.render(view,state)
        }
        if focused != view.isFirstResponder {
            if focused { view.becomeFirstResponder() } else { view.resignFirstResponder() }
        }
    }
    struct Snapshot: Equatable {
        var text:String
        var refs:[Reference]
        var mode:String
        var dark:Bool
        var size:DynamicTypeSize
    }
    @MainActor final class Editor:NSObject,UITextViewDelegate {
        var parent:RichDraft
        var last:Snapshot?
        init(_ parent:RichDraft) { self.parent = parent }
        func textViewDidBeginEditing(_ view:UITextView) { parent.focused = true }
        func textViewDidEndEditing(_ view:UITextView) { parent.focused = false }
        func render(_ view:UITextView,_ state:Snapshot) {
            let session = parent.session
            let output = NSMutableAttributedString(string:state.text,attributes:parent.attributes)
            let cursor = view.selectedRange.location
            let prefix = view.textStorage.attributedSubstring(from:NSRange(location:0,length:min(cursor,view.textStorage.length)))
            var caret = last == nil || (last?.text.isEmpty == true && !state.text.isEmpty) ? output.length : min(output.length,prefix.string.replacingOccurrences(of:"\u{fffc}",with:"").utf16.count)
            let anchor = caret
            var positions = [Int]()
            for (i,ref) in state.refs.enumerated() {
                let previous = last?.refs.firstIndex(of:ref) ?? (last?.refs.isEmpty != false ? i : -1)
                let saved = session.positions.indices.contains(previous) ? session.positions[previous] : anchor
                let offset = (0...output.length).contains(saved) && Range(NSRange(location:saved,length:0),in:state.text) != nil ? saved : anchor
                let tag = InlineTag((ref.visual == true ? "看图 · " : ref.id == nil ? "@" : "/") + ref.label,reference:ref,dark:state.dark)
                output.insert(NSAttributedString(attachment:tag),at:offset + positions.filter{$0 <= offset}.count)
                positions.append(offset)
                if offset <= anchor { caret += 1 }
            }
            session.positions = positions
            if state.mode != "send" {
                let tag = InlineTag(state.mode == "goal" ? "目标":"计划",reference:nil,dark:state.dark)
                output.insert(NSAttributedString(attachment:tag),at:0)
                caret += 1
            }
            last = state
            view.attributedText = output
            view.selectedRange = NSRange(location:caret,length:0)
            view.typingAttributes = parent.attributes
            view.invalidateIntrinsicContentSize()
        }
        func textView(_ view:UITextView,shouldChangeTextIn range:NSRange,replacementText text:String) -> Bool {
            let session = parent.session
            var allowed = true
            view.textStorage.enumerateAttribute(.attachment,in:range) { value,_,_ in
                guard value is InlineTag else { return }
                if session.busy { allowed = false }
            }
            guard allowed else { return false }
            if (text == "/" || text == "@"), range.length == 0, view.markedTextRange == nil,
               !session.busy, session.deadline == nil, session.workspace?.enabled == true {
                let prefix = (view.text as NSString).substring(to:range.location)
                if prefix.last.map({ $0.isWhitespace || !$0.isASCII }) ?? true {
                    let index = prefix.replacingOccurrences(of:"\u{fffc}",with:"").utf16.count
                    guard index <= session.draft.utf16.count else { return true }
                    let restored = (session.draft as NSString).replacingCharacters(in:NSRange(location:index,length:0),with:text)
                    parent.open(text,restored)
                    return false
                }
            }
            view.typingAttributes = parent.attributes
            return true
        }
        func textView(_ view:UITextView,primaryActionFor item:UITextItem,defaultAction:UIAction) -> UIAction? {
            guard case .textAttachment(let tag) = item.content, tag is InlineTag else { return nil }
            let range = item.range
            return UIAction { [weak self, weak view] _ in
                guard let self, let view, NSMaxRange(range) <= view.textStorage.length,
                      view.textStorage.attribute(.attachment,at:range.location,effectiveRange:nil) as? NSTextAttachment === tag,
                      self.textView(view,shouldChangeTextIn:range,replacementText:"") else { return }
                view.textStorage.deleteCharacters(in:range)
                self.textViewDidChange(view)
            }
        }
        func textViewDidChange(_ view:UITextView) {
            guard var state = last else { return }
            let session = parent.session
            var refs = [Reference](), offsets = [Int]()
            var plain = "", hasMode = false
            view.textStorage.enumerateAttribute(.attachment,in:NSRange(location:0,length:view.textStorage.length)) { value,range,_ in
                if let tag = value as? InlineTag {
                    if let ref = tag.reference {
                        if session.refs.contains(ref), !refs.contains(ref) {
                            refs.append(ref)
                            offsets.append(plain.utf16.count)
                        }
                    } else { hasMode = true }
                } else {
                    plain += (view.text as NSString).substring(with:range).replacingOccurrences(of:"\u{fffc}",with:"")
                }
            }
            if !hasMode && session.intent != "send" { session.intent = "send" }
            session.positions = offsets
            if session.refs != refs { session.refs = refs }
            session.draft = plain
            state.text = plain
            state.refs = refs
            state.mode = parent.mode
            last = state
            view.invalidateIntrinsicContentSize()
        }
    }
}
