import SwiftUI
#if os(iOS)
import VisionKit
import AVFoundation

final class PushDelegate: NSObject, UIApplicationDelegate {
    weak var session: Session?
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        Task { await session?.registered(token) }
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        session?.notice = "无法注册通知，请检查网络和应用的推送签名。"
    }
}
#endif

@main struct Yukiibuddy: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate
    #endif
    @State private var session = Session()
    var body: some Scene {
        WindowGroup {
            ConnectionView(session:session)
                .id(ObjectIdentifier(session))
                .onAppear {
                    session.replaceSession = { next in session = next }
                    #if os(iOS)
                    pushDelegate.session = session
                    #endif
                }
        }
    }
}

enum BuddyStyle {
    static let avatar: Image = {
        if let path = Bundle.main.path(forResource:"brand",ofType:"png"),
           let image = UIImage(contentsOfFile:path) { return Image(uiImage:image) }
        return Image(systemName:"person.crop.circle.fill")
    }()
    static let accent = Color(red:0.36,green:0.39,blue:0.91)
    static let wash = LinearGradient(colors:[accent.opacity(0.10),Color.clear],startPoint:.top,endPoint:.center)
}

enum Appearance: String, CaseIterable {
    case system = "跟随系统", light = "浅色", dark = "深色"
    var scheme: ColorScheme? { self == .system ? nil : self == .light ? .light : .dark }
}

private struct ConnectionView: View {
    @AppStorage("appearance") private var appearance = Appearance.system
    @ObservedObject var session: Session
    @Environment(\.scenePhase) private var phase
    var body: some View {
        Group {
            if let access = session.access {
                Chat(session:session,host:access.origin.host ?? "电脑")
            } else { PairView(session:session) }
        }
        .tint(BuddyStyle.accent)
        .preferredColorScheme(appearance.scheme)
        .task(id:phase == .active ? session.sid : nil) {
            if phase == .active { await session.listen() }
        }
        .onChange(of:phase) { _, state in if state != .active { session.persistDraft() } }
        .overlay {
            if phase == .background { Color.secondary.opacity(0.1).background(.background).ignoresSafeArea() }
        }
    }
}

struct PairView: View {
    @ObservedObject var session: Session
    @State private var link = ""
    @State private var manual = true
    @State private var address = ""
    @State private var code = ""
    private var pairingLink: String {
        manual ? ((try? Invite.link(address: address, code: code)) ?? "") : link
    }
    @State private var scanning = false
    var body: some View {
        ScrollView {
            VStack(spacing:18) {
                BuddyStyle.avatar.resizable().scaledToFill().frame(width:88,height:88).clipShape(Circle())
                    .overlay(Circle().stroke(.white.opacity(0.8),lineWidth:3))
                    .shadow(color:BuddyStyle.accent.opacity(0.22),radius:16,y:8).padding(.top,64)
                Text("YukiiBuddy").font(.system(size:30,weight:.bold,design:.rounded))
                Text("连接电脑，随时继续工作").font(.subheadline).foregroundStyle(.secondary).padding(.bottom,20)
                ForEach(session.gateways,id:\.origin) { gateway in
                    Button {
                        session.switchGateway(gateway)
                    } label: {
                        Label(gateway.origin.absoluteString,systemImage:"desktopcomputer")
                    }.disabled(session.busy)
                }
                Text("填写可信服务器地址和 Gateway Token，或扫描自己电脑上的二维码。连接后可访问文件、审批任务和操控电脑。").font(.footnote).lineSpacing(4).foregroundStyle(.secondary)
                #if os(iOS)
                Button {
                    Task {
                        let granted = await AVCaptureDevice.requestAccess(for:.video)
                        if granted && DataScannerViewController.isSupported && DataScannerViewController.isAvailable { scanning = true }
                        else { session.notice = "相机不可用，请检查权限或粘贴完整配对链接。" }
                    }
                } label: { Label("扫描二维码",systemImage:"qrcode.viewfinder").frame(maxWidth:.infinity) }
                .font(.headline).foregroundStyle(.white).frame(maxWidth:.infinity,minHeight:54)
                .background(BuddyStyle.accent,in:RoundedRectangle(cornerRadius:17))
                .sheet(isPresented:$scanning) {
                    NavigationStack {
                        Scanner { value in
                            scanning = false
                            manual = false
                            link = value
                            if (try? Invite(value)) == nil { session.notice = "未识别配对链接，请重新扫描。" }
                        }.navigationTitle("扫描 Mac 屏幕").toolbar { Button("取消") { scanning = false } }
                    }
                }
                #endif
                Button(manual ? "改用配对链接" : "手动填写服务器地址") { manual.toggle() }
                if manual {
                    TextField("https://example.com", text:$address)
                        .onChange(of:address) { _,_ in code = "" }
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .padding(16).background(Color.primary.opacity(0.045),in:RoundedRectangle(cornerRadius:17))
                    SecureField("Gateway Token 或一次性配对码", text:$code)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .padding(16).background(Color.primary.opacity(0.045),in:RoundedRectangle(cornerRadius:17))
                    if !code.isEmpty && pairingLink.isEmpty {
                        Text("请检查 HTTPS 地址和 Gateway Token").font(.footnote)
                    }
                } else {
                SecureField("或粘贴配对链接",text:$link).textFieldStyle(.plain).multilineTextAlignment(.center)
                    .padding(16).background(Color.primary.opacity(0.045),in:RoundedRectangle(cornerRadius:17))
                }
                if let invite = try? Invite(pairingLink) {
                    Text(invite.origin.absoluteString).font(.callout).foregroundStyle(.secondary)
                    Button("连接服务器") { let raw = pairingLink; Task { await session.connect(raw); code = ""; link = "" } }
                        .buttonStyle(.borderedProminent).disabled(session.busy)
                }
                Text(session.notice).foregroundStyle(.secondary)
                Spacer()
            }.padding(26)
        }.background(BuddyStyle.wash.ignoresSafeArea())
    }
}
