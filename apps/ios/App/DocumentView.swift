import SwiftUI
import QuickLook

struct DocumentBadge: View {
    let path:String
    private var style: (String, Color) {
        switch (path as NSString).pathExtension.lowercased() {
        case "xlsx","csv","tsv": return ("tablecells",.green)
        case "pptx": return ("rectangle.on.rectangle",.orange)
        case "pdf": return ("doc.richtext",.red)
        case "jpg","jpeg","png": return ("photo",BuddyStyle.accent)
        default: return ("doc.text",.blue)
        }
    }
    var body: some View {
        Image(systemName:style.0).font(.title3.weight(.medium)).foregroundStyle(style.1)
            .frame(width:44,height:48).background(style.1.opacity(0.12),in:RoundedRectangle(cornerRadius:12))
    }
}

struct FileCard: View {
    @ObservedObject var session: Session
    let path: String
    var remote = false
    @State private var showing = false
    var body: some View {
        Button { showing = true } label: {
            HStack(spacing:12) {
                DocumentBadge(path:path)
                VStack(alignment:.leading,spacing:4) {
                    Text((path as NSString).lastPathComponent).font(.subheadline.bold()).lineLimit(2)
                    Text(remote || session.workspace?.node != nil ? "执行节点 · 查看预览" : session.workspace?.originals == true ? "预览与分享" : "项目文件")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName:"chevron.right").font(.caption).foregroundStyle(.secondary)
            }.padding(14).background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:18))
                .overlay(RoundedRectangle(cornerRadius:18).stroke(Color.primary.opacity(0.09)))
                .shadow(color:.black.opacity(0.04),radius:8,y:3)
        }.buttonStyle(.plain)
        .sheet(isPresented:$showing) {
            NavigationStack {
                DocumentView(session:session,path:path,remote:remote)
                    .buddyPanel((path as NSString).lastPathComponent,close:{ showing = false }) { EmptyView() }
            }
        }
    }
}

struct DocumentView: View {
    @ObservedObject var session: Session
    let path: String
    var remote = false
    @State private var url: URL?
    @State private var failed = false
    @State private var attempt = 0
    @State private var sharing = false
    @State private var requested = false
    private var onNode: Bool { remote || session.workspace?.node != nil }
    private var canFetch: Bool { session.workspace?.originals == true && (!onNode || requested) }
    var body: some View {
        Group {
            if session.workspace?.preview != true {
                ContentUnavailableView("尚未授权预览",systemImage:"lock",description:Text("请更新电脑端，在「设置 → 执行电脑」解除旧配对后重新扫码。"))
            } else if onNode && !canFetch {
                Preview(session:session,path:path)
                    .safeAreaInset(edge:.bottom) {
                        if session.workspace?.originals == true {
                            Button { requested = true } label: {
                                Label("获取原件",systemImage:"arrow.down.circle").font(.subheadline.bold())
                                    .frame(maxWidth:.infinity,minHeight:48).foregroundStyle(.white)
                                    .background(BuddyStyle.accent,in:RoundedRectangle(cornerRadius:16))
                            }.padding(.horizontal).padding(.vertical,8).background(.bar)
                        } else {
                            Text("原件保存在执行节点，需授权后才能获取。").font(.footnote).padding()
                        }
                    }
            } else if session.workspace?.originals != true {
                Preview(session:session,path:path)
                    .safeAreaInset(edge:.bottom) {
                        Text("旧版连接仅支持预览，请更新后重新配对。").font(.footnote).padding()
                    }
            } else if let url {
                NativePreview(url:url).id(url)
                    .toolbar { Button("分享",systemImage:"square.and.arrow.up") { sharing = true } }
                    .sheet(isPresented:$sharing) { FileShare(url:url) }
            } else if failed {
                ContentUnavailableView {
                    Label("无法获取原件",systemImage:"doc.badge.ellipsis")
                } description: {
                    Text("请检查连接、授权与文件是否存在。原件最大 \(onNode ? 32 : 8) MiB。")
                } actions: {
                    Button("重试") { attempt += 1 }
                }
            } else {
                VStack(spacing:16) {
                    DocumentBadge(path:path)
                    Text("正在获取原件").font(.headline)
                    ProgressView().tint(BuddyStyle.accent)
                    if onNode { Button("取消") { requested = false } }
                }
            }
        }
        .frame(maxWidth:.infinity,maxHeight:.infinity)
        .background(Color(uiColor:.systemGroupedBackground))
        .navigationTitle((path as NSString).lastPathComponent).navigationBarTitleDisplayMode(.inline)
        .onChange(of:session.workspace?.originals) { _, allowed in
            if allowed != true { requested = false }
        }
        .task(id:"\(canFetch)-\(attempt)") {
            clear()
            failed = false
            guard canFetch else { return }
            do {
                let data = try await session.original(path)
                try Task.checkCancellation()
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:false)
                let file = dir.appendingPathComponent((path as NSString).lastPathComponent)
                do { try data.write(to:file,options:[.atomic,.completeFileProtection]) }
                catch { try? FileManager.default.removeItem(at:dir); throw error }
                url = file
            } catch { if !Task.isCancelled { failed = true } }
        }
        .onDisappear { clear() }
    }
    private func clear() {
        if let url { try? FileManager.default.removeItem(at:url.deletingLastPathComponent()) }
        sharing = false
        url = nil
    }
}

private struct NativePreview: UIViewControllerRepresentable {
    let url: URL
    final class Source: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(_ url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
    func makeCoordinator() -> Source { Source(url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let preview = QLPreviewController()
        preview.dataSource = context.coordinator
        return preview
    }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}
}

struct FileShare: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems:[url],applicationActivities:nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
