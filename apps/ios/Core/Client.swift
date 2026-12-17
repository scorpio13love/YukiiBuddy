import Foundation
import Security
import CryptoKit

public enum UploadError: String, Error {
    case duplicate = "DUPLICATE_NAME"
    case total = "TOTAL_TOO_LARGE"
    case tooLarge = "MATERIAL_TOO_LARGE"
    case noText = "NO_DOCUMENT_TEXT"
    case missing = "PARSER_MISSING"
    case failed = "UPLOAD_FAILED"
}

public enum ConnectionError: Error { case unavailable, invalid, expired, offline, gap, controlUnavailable }

public struct Invite {
    public let origin: URL
    public let pin: String?
    let code: String
    public static func link(address: String, code: String) throws -> String {
        guard var parts = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.fragment == nil, ["", "/", "/api", "/api/"].contains(parts.path)
        else { throw ConnectionError.invalid }
        parts.path = ""
        parts.fragment = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let raw = parts.string else { throw ConnectionError.invalid }
        _ = try Invite(raw)
        return raw
    }
    public init(_ raw: String) throws {
        guard var parts = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil,
              ["", "/"].contains(parts.path), let fragment = parts.fragment else { throw ConnectionError.invalid }
        let fields = fragment.lowercased().components(separatedBy: ".")
        guard fields.count <= 2, fields[0].range(of: "^(?:[0-9a-f]{20}|[0-9a-f]{64})$", options: .regularExpression) != nil else { throw ConnectionError.invalid }
        if fields.count == 2 {
            guard fields[1].range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { throw ConnectionError.invalid }
        }
        parts.fragment = nil
        parts.path = ""
        guard let url = parts.url else { throw ConnectionError.invalid }
        origin = url
        pin = fields.count == 2 ? fields[1] : nil
        code = fields[0]
    }
}

public struct Access: Codable {
    public let origin: URL
    public let pin: String?
    let cookie: String
    public let sid: String
    let binding: String
    var pushEnabled: Bool?
}

public struct Conversation: Codable, Identifiable {
    public let id, title: String
    public let archived: Bool
    public var node: String?
    public var pinned, canManage: Bool?
    public var revision: Int?
}

public struct Directory: Decodable {
    public let canCreate: Bool
    public let items: [Conversation]
}

private final class Trust: NSObject, URLSessionTaskDelegate {
    let pin: String?
    init(_ pin: String?) { self.pin = pin }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        urlSession(session, didReceive: challenge, completionHandler: completionHandler)
    }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let pin else { return completionHandler(.performDefaultHandling, nil) }
        guard let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == pin
        else { return completionHandler(.cancelAuthenticationChallenge, nil) }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

public final class Client {
    let session: URLSession
    let origin: URL
    let pin: String?
    public init(origin: URL, pin: String?) {
        self.origin = origin
        self.pin = pin
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 35
        session = URLSession(configuration: config, delegate: Trust(pin), delegateQueue: nil)
    }
    public func close() { session.invalidateAndCancel() }
    private func request(_ path: String, cookie: String? = nil, body: [String:String]? = nil) throws -> URLRequest {
        guard let url = URL(string: "/api" + path, relativeTo: origin)?.absoluteURL else { throw ConnectionError.invalid }
        var req = URLRequest(url: url)
        req.setValue("ios", forHTTPHeaderField: "X-Buddy-Client")
        if let cookie { req.setValue("__Host-buddy=" + cookie, forHTTPHeaderField: "Cookie") }
        if let body {
            req.httpMethod = "POST"
            req.setValue(origin.absoluteString, forHTTPHeaderField: "Origin")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            // Base64 can contain long runs of slashes. Escaping doubles the request size.
            let encoder = JSONEncoder()
            encoder.outputFormatting = .withoutEscapingSlashes
            req.httpBody = try encoder.encode(body)
        }
        return req
    }
    @discardableResult private func check(_ response: URLResponse) throws -> HTTPURLResponse {
        guard let http = response as? HTTPURLResponse else { throw ConnectionError.offline }
        if [401,403].contains(http.statusCode) { throw ConnectionError.expired }
        guard (200...299).contains(http.statusCode) else { throw ConnectionError.offline }
        return http
    }
    public func pair(_ invite: Invite) async throws -> Access {
        guard invite.origin == origin, invite.pin == pin else { throw ConnectionError.invalid }
        let (_,res) = try await session.data(for: request("/pair", body:["code":invite.code,"name":"iPhone"]))
        let http = try check(res)
        guard let field = http.value(forHTTPHeaderField: "Set-Cookie"),
              let key = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie":field], for: origin)
                .first(where: { $0.name == "__Host-buddy" && $0.isSecure })?.value else { throw ConnectionError.invalid }
        let (data,response) = try await session.data(for: request("/session", cookie:key))
        try check(response)
        let info = try JSONDecoder().decode([String:String].self, from:data)
        guard let sid = info["sid"], let binding = info["binding"] else { throw ConnectionError.invalid }
        return Access(origin:origin,pin:pin,cookie:key,sid:sid,binding:binding)
    }
    public func pushAvailable(_ access: Access) async throws -> Bool {
        let (data,response) = try await session.data(for: bound(access,path:"/push",body:["action":"status"]))
        try check(response)
        return try JSONDecoder().decode([String:Bool].self,from:data)["enabled"] == true
    }
    public func setPush(_ access: Access, token: Data?) async throws {
        let hex = token?.map { String(format:"%02x",$0) }.joined() ?? ""
        let (_,response) = try await session.data(for: bound(access,path:"/push",body:["token":hex]))
        try check(response)
    }
    public func directory(_ access: Access, search: String = "") async throws -> Directory {
        let (data,res) = try await session.data(for: bound(access,path:"/sessions",body:["search":search]))
        try check(res)
        return try JSONDecoder().decode(Directory.self,from:data)
    }
    public func organize(_ access: Access, item: Conversation, field: String, value: String) async throws {
        guard item.canManage == true, let revision = item.revision else { throw ConnectionError.invalid }
        let body = ["action":"organize", "field":field, "value":value, "revision":String(revision)]
        let (_,response) = try await session.data(for:bound(access,path:"/work",body:body,sid:item.id))
        try check(response)
    }
    public func create(_ access: Access, id: UUID) async throws -> String {
        let (data,res) = try await session.data(for: bound(access,path:"/new",body:["commandId":id.uuidString.lowercased()]))
        try check(res)
        guard let sid = try JSONDecoder().decode([String:String].self,from:data)["sid"] else { throw ConnectionError.invalid }
        return sid
    }
    private func bound(_ access: Access, path: String, body: [String:String]? = nil, sid: String? = nil) throws -> URLRequest {
        guard access.origin == origin, access.pin == pin else { throw ConnectionError.invalid }
        var req = try request(path,cookie:access.cookie,body:body)
        let scope = sid.flatMap { $0 == access.sid ? nil : ":" + $0 } ?? ""
        req.setValue(access.binding + scope,forHTTPHeaderField:"x-buddy-binding")
        return req
    }
    public func send(_ access: Access, text: String, id: UUID, sid: String? = nil, deadline: Date? = nil) async throws {
        var body = ["text":text,"commandId":id.uuidString.lowercased()]
        if let deadline { body["deadline"] = String(Int64(deadline.timeIntervalSince1970 * 1000)) }
        let (_,res) = try await session.data(for: bound(access,path:"/turn",body:body,sid:sid))
        if (res as? HTTPURLResponse)?.statusCode == 423 { throw ConnectionError.controlUnavailable }
        try check(res)
    }
    public func branch(_ access:Access, sid:String, run:String, retry:Bool, command:UUID) async throws -> Conversation {
        let body = ["action":retry ? "regenerate" : "branch","run":run,"commandId":command.uuidString.lowercased()]
        let (data,response) = try await session.data(for:bound(access,path:"/work",body:body,sid:sid))
        try check(response)
        return try JSONDecoder().decode(Conversation.self,from:data)
    }

    public func decide(_ access:Access, sid:String, request:PendingApproval, allow:Bool) async throws {
        let decision = allow ? "approved" : "rejected"
        let body = ["action":"approval","run":request.run,"grant":request.grant,
                    "approval":request.id,"decision":decision]
        let (data,response) = try await session.data(for:bound(access,path:"/work",body:body,sid:sid))
        try check(response)
        guard try JSONDecoder().decode([String:String].self,from:data)["state"] == decision else {
            throw ConnectionError.invalid
        }
    }
    public func work(_ access: Access, sid: String, body: [String:String]) async throws -> WorkResult {
        let (data,res) = try await session.data(for: bound(access,path:"/work",body:body,sid:sid))
        try check(res)
        return try JSONDecoder().decode(WorkResult.self,from:data)
    }
    public func upload(_ access: Access, sid: String, name: String, data: Data, visualModel: String? = nil,
                       progress: @MainActor (Double) -> Void = { _ in }) async throws -> Reference {
        guard !data.isEmpty, data.count <= 8*1024*1024 else { throw UploadError.tooLarge }
        let id = UUID().uuidString.lowercased()
        let digest = SHA256.hash(data:data).map { String(format:"%02x",$0) }.joined()
        var offset = 0
        while offset < data.count {
            try Task.checkCancellation()
            let end = min(offset + 192*1024, data.count)
            let chunk = data.subdata(in:offset..<end).base64EncodedString()
            let reply = try await work(access,sid:sid,body:[
                "action":"upload","visualModel":visualModel ?? "","upload":id,"name":name,"size":String(data.count),
                "digest":digest,"offset":String(offset),"chunk":chunk
            ])
            if let code = reply.uploadError { throw UploadError(rawValue:code) ?? .failed }
            guard reply.received == end else { throw UploadError.failed }
            offset = end
            await progress(Double(end)/Double(data.count))
            if end == data.count, let ref = reply.attachment, ref.scope == "attachment",
               ref.source == "文件 · " + name, ref.revision != nil, ref.visualModel == visualModel, (ref.visual == true) == (visualModel != nil) { return ref }
        }
        throw UploadError.failed
    }

    public func original(_ access: Access, sid: String, path: String) async throws -> Data {
        var data = Data(), version = ""
        var total: Int?
        while true {
            try Task.checkCancellation()
            let part = try await work(access,sid:sid,body:["action":"original","path":path,
                "offset":String(data.count),"version":version])
            guard let size = part.size, size <= 32*1024*1024, total == nil || total == size,
                  let hash = part.version, version.isEmpty || hash == version,
                  let encoded = part.chunk, let bytes = Data(base64Encoded:encoded),
                  !bytes.isEmpty, data.count + bytes.count <= size else { throw ConnectionError.invalid }
            total = size
            version = hash
            data.append(bytes)
            if data.count == size {
                let actual = SHA256.hash(data:data).map { String(format:"%02x",$0) }.joined()
                guard actual == version else { throw ConnectionError.invalid }
                return data
            }
        }
    }
    private struct Snapshot: Decodable { let sessionId: String; let workspace: WorkState? }
    public func stream(_ access: Access, after: Int, sid: String? = nil, workspace: (@MainActor (WorkState) -> Void)? = nil, onReady: @MainActor () -> Void = {}, receive: @escaping @MainActor (Envelope) throws -> Bool) async throws {
        let suffix = workspace == nil ? "" : "&work=1"
        let (bytes,res) = try await session.bytes(for: bound(access,path:"/events?after=\(after)"+suffix,sid:sid), delegate: Trust(pin))
        defer { bytes.task.cancel() }
        if (res as? HTTPURLResponse)?.statusCode == 409 { throw ConnectionError.unavailable }
        try check(res)
        await onReady()
        // The Host sends one JSON data line per event. Ignore SSE comments and heartbeats.
        for try await line in bytes.lines where line.hasPrefix("data:") {
            try Task.checkCancellation()
            let data = Data(line.dropFirst(5).utf8)
            let snapshot = try JSONDecoder().decode(Snapshot.self,from:data)
            guard snapshot.sessionId == (sid ?? access.sid) else { throw ConnectionError.invalid }
            if let state = snapshot.workspace { await workspace?(state); continue }
            let e = try JSONDecoder().decode(Envelope.self,from:data)
            guard e.sessionId == (sid ?? access.sid) else { throw ConnectionError.invalid }
            if try await receive(e) { return }
        }
        throw ConnectionError.offline
    }
}

// The whole list stays in one device-only Keychain item, including the active choice.
public struct GatewayList: Codable {
    public private(set) var entries: [Access] = []
    private var selected: URL?
    public var active: Access? { entries.first { $0.origin == selected } }

    public init() {}
    public static func load(_ data: Data) throws -> Self {
        let decoder = JSONDecoder()
        if let list = try? decoder.decode(Self.self, from:data) { return list }
        var migrated = Self()
        migrated.select(try decoder.decode(Access.self, from:data))
        return migrated
    }
    public mutating func select(_ access: Access) {
        entries.removeAll { $0.origin == access.origin }
        entries.insert(access, at:0)
        selected = access.origin
    }
    public mutating func forgetActive() {
        entries.removeAll { $0.origin == selected }
        selected = nil
    }
}
