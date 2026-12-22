import Foundation
import ImageIO
import UniformTypeIdentifiers

struct ServerError: LocalizedError, CustomNSError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
    var errorCode: Int { status }
}

final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class WorkspaceAPI {
    let base: URL
    let session: URLSession
    let deviceID: String

    init(address: String, delegate: URLSessionTaskDelegate = NoRedirects()) throws {
        guard var parts = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "https", parts.host?.isEmpty == false,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/" else {
            throw ServerError(status: 0, message: "Enter your Mac’s HTTPS address without a path.")
        }
        parts.path = "/api/"
        guard let url = parts.url else { throw URLError(.badURL) }
        base = url
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForRequest = 40
        let key = "kano.phoneDeviceID"
        deviceID = UserDefaults.standard.string(forKey: key) ?? UUID().uuidString
        UserDefaults.standard.set(deviceID, forKey: key)
        config.httpAdditionalHeaders = ["X-Kano-Device-Id": deviceID, "X-Kano-Device-Name": "Kano on iPhone"]
        session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    var savedSession: SessionVault.Entry? {
        guard let cookie = session.configuration.httpCookieStorage?.cookies(for: base)?.first(where: { $0.name == "kano_session" }),
              let expires = cookie.expiresDate else { return nil }
        return .init(base: base, token: cookie.value, expires: expires)
    }

    func restore(_ entry: SessionVault.Entry) {
        let age = Int(entry.expires.timeIntervalSinceNow)
        guard entry.base == base, age > 0, !entry.token.isEmpty,
              entry.token.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }),
              let cookie = HTTPCookie.cookies(withResponseHeaderFields: [
                "Set-Cookie": "kano_session=\(entry.token); Path=/; Max-Age=\(age); Secure; HttpOnly; SameSite=Lax"
              ], for: base).first, cookie.isHTTPOnly else { return }
        session.configuration.httpCookieStorage?.setCookie(cookie)
    }

    private func url(_ path: [String], query: [URLQueryItem] = []) throws -> URL {
        let target = try path.reduce(base) { url, part in
            guard !part.isEmpty, part != ".", part != "..", !part.contains("/") else { throw URLError(.badURL) }
            return url.appendingPathComponent(part)
        }
        guard !query.isEmpty else { return target }
        // URLQueryItem leaves "+" alone, but the server reads it as a space.
        guard var parts = URLComponents(url: target.appending(queryItems: query), resolvingAgainstBaseURL: true) else { throw URLError(.badURL) }
        let escaped = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        parts.percentEncodedQuery = escaped
        guard let url = parts.url else { throw URLError(.badURL) }
        return url
    }

    private func check(_ response: URLResponse, data: Data = Data()) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let body = try? JSONDecoder().decode([String: Value].self, from: data)
            throw ServerError(status: status, message: body?["error"]?.display ?? "Server returned HTTP \(status).")
        }
    }

    private func perform(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        try check(response, data: data)
        return data
    }

    func get<T: Decodable>(_ path: String..., query: [URLQueryItem] = []) async throws -> T {
        try await get(path, query: query)
    }

    func get<T: Decodable>(_ path: [String], query: [URLQueryItem] = []) async throws -> T {
        let data = try await perform(URLRequest(url: url(path, query: query)))
        return try JSONDecoder().decode(T.self, from: data)
    }

    @discardableResult
    func post(_ path: [String], _ body: [String: Value] = [:], method: String = "POST", query: [URLQueryItem] = []) async throws -> Data {
        var request = URLRequest(url: try url(path, query: query))
        request.httpMethod = method
        if method != "DELETE" || !body.isEmpty {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        return try await perform(request)
    }

    func send<T: Decodable>(_ path: [String], _ body: [String: Value] = [:], method: String = "POST", query: [URLQueryItem] = []) async throws -> T {
        let data = try await post(path, body, method: method, query: query)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func webSocket(_ path: [String], query: [URLQueryItem] = [], subprotocol: String? = nil) throws -> URLSessionWebSocketTask {
        let httpURL = try url(path, query: query)
        guard var parts = URLComponents(url: httpURL, resolvingAgainstBaseURL: true) else { throw URLError(.badURL) }
        parts.scheme = httpURL.scheme == "https" ? "wss" : "ws"
        guard let wsURL = parts.url else { throw URLError(.badURL) }
        var request = URLRequest(url: wsURL)
        if let cookies = session.configuration.httpCookieStorage?.cookies(for: httpURL), !cookies.isEmpty {
            for (header, value) in HTTPCookie.requestHeaderFields(with: cookies) {
                request.setValue(value, forHTTPHeaderField: header)
            }
        }
        if let subprotocol { request.setValue(subprotocol, forHTTPHeaderField: "Sec-WebSocket-Protocol") }
        return session.webSocketTask(with: request)
    }

    func upload(_ file: URL, to chat: String) async throws -> Attachment {
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        let limit = 20 * 1024 * 1024
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        let bytes = try handle.read(upToCount: limit + 1) ?? Data()
        guard bytes.count <= limit else { throw ServerError(status: 0, message: "Choose a file up to 20 MB.") }
        let name = file.lastPathComponent.components(separatedBy: CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "\"\\"))).joined(separator: "_")
        let mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        return try await upload(bytes, name: name, mime: mime, chat: chat)
    }

    func uploadPhoto(_ source: Data, to chat: String) async throws -> Attachment {
        // Normalise orientation and remove metadata. Hermes inlines images up to 5 MB.
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2048
        ]
        let bytes = NSMutableData()
        guard let input = CGImageSourceCreateWithData(source as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(input, 0, options as CFDictionary),
              let output = CGImageDestinationCreateWithData(bytes, UTType.jpeg.identifier as CFString, 1, nil)
        else { throw ServerError(status: 0, message: "Couldn’t read that photo. Try another image.") }
        CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(output), bytes.length <= 5 * 1024 * 1024 else {
            throw ServerError(status: 0, message: "Couldn’t prepare the photo. Try a smaller image.")
        }
        return try await upload(bytes as Data, name: "Photo.jpg", mime: "image/jpeg", chat: chat)
    }

    private func multipart(_ bytes: Data, name: String, mime: String, path: [String]) async throws -> Data {
        let boundary = UUID().uuidString
        var data = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(mime)\r\n\r\n".utf8)
        data.append(bytes)
        data.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var request = URLRequest(url: try url(path))
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        return try await perform(request)
    }

    func transcribe(_ file: URL) async throws -> String {
        struct Transcript: Decodable { let text: String }
        let bytes = try Data(contentsOf: file, options: .mappedIfSafe)
        guard bytes.count <= 25 * 1024 * 1024 else { throw ServerError(status: 0, message: "Recording exceeds 25 MB.") }
        let data = try await multipart(bytes, name: "dictation.m4a", mime: "audio/mp4", path: ["voice", "stt"])
        return try JSONDecoder().decode(Transcript.self, from: data).text
    }

    private func upload(_ bytes: Data, name: String, mime: String, chat: String) async throws -> Attachment {
        let result = try await multipart(bytes, name: name, mime: mime, path: ["chats", chat, "attachments"])
        guard let uploaded = try JSONDecoder().decode([Attachment].self, from: result).first else {
            throw URLError(.cannotParseResponse)
        }
        return uploaded
    }

    func download(_ file: Attachment) async throws -> Data {
        try await perform(URLRequest(url: url(["attachments", file.id])))
    }

    func events(_ receive: @MainActor (Event) async throws -> Void) async throws {
        let target = try url(["events"], query: [
            .init(name: "deviceId", value: deviceID), .init(name: "deviceName", value: "Kano on iPhone"),
            .init(name: "platform", value: "ios")
        ])
        let (bytes, response) = try await session.bytes(from: target)
        defer { bytes.task.cancel() }
        try check(response)
        guard response.mimeType == "text/event-stream" else { throw URLError(.badServerResponse) }
        let decoder = JSONDecoder()
        for try await line in bytes.lines where line.hasPrefix("data:") {
            try Task.checkCancellation()
            // One event this version cannot read must not take the whole connection down.
            guard let event = try? decoder.decode(Event.self, from: Data(line.dropFirst(5).utf8)) else { continue }
            try await receive(event)
        }
    }
}

enum WorkspaceRoom: String, CaseIterable, Identifiable {
    case feed = "Feed", goals = "Goals", routines = "Routines", experiments = "Experiments", brain = "Brain"
    var id: String { rawValue.lowercased() }
}
