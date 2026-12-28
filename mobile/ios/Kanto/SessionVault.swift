import Foundation
import Security

// Only the session is remembered. It is scoped to one exact workspace origin, including its port.
struct SessionVault {
    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "dev.kanobot.iphone.session",
        kSecAttrAccount as String: "workspace"
    ]

    struct Entry: Codable {
        let base: URL
        let token: String
        let expires: Date
    }

    func load(for base: URL) throws -> Entry? {
        var search = query
        search[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        try check(status)
        guard let data = result as? Data, let entry = try? JSONDecoder().decode(Entry.self, from: data),
              entry.expires > Date() else {
            try clear()
            return nil
        }
        return entry.base == base ? entry : nil
    }

    func save(_ entry: Entry) throws {
        let attributes: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(entry),
            // Readable while the phone is locked, which is when background refresh looks for new notices.
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            try check(SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil))
        } else {
            try check(status)
        }
    }

    func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }

    private func check(_ status: OSStatus) throws {
        if status != errSecSuccess {
            throw ServerError(status: 0, message: "Couldn’t access the saved session. Unlock your device and try again.")
        }
    }
}
