import Foundation

enum Value: Codable {
    case string(String), number(Double), bool(Bool), array([Value]), object([String:Value]), null
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let x = try? c.decode(String.self) { self = .string(x) }
        else if let x = try? c.decode(Bool.self) { self = .bool(x) }
        else if let x = try? c.decode(Double.self) { self = .number(x) }
        else if let x = try? c.decode([Value].self) { self = .array(x) }
        else { self = .object(try c.decode([String:Value].self)) }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let x): try c.encode(x)
        case .number(let x): try c.encode(x)
        case .bool(let x): try c.encode(x)
        case .object(let x): try c.encode(x)
        case .array(let x): try c.encode(x)
        case .null: try c.encodeNil()
        }
    }
    var display: String {
        switch self {
        case .string(let s): return s
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .number(let n):
            if n.isFinite && n.rounded() == n && abs(n) < 9_007_199_254_740_992 {
                return String(Int64(n))
            }
            return String(n)
        case .array, .object:
            let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted,.sortedKeys]
            return (try? String(decoding:encoder.encode(self),as:UTF8.self)) ?? ""
        }
    }
}

extension Value {
    subscript(_ key: String) -> Value {
        if case .object(let fields) = self { return fields[key] ?? .null }
        return .null
    }
    var elements: [Value] {
        if case .array(let values) = self { return values }
        return []
    }
    func string(_ key: String) -> String {
        if case .string(let value) = self[key] { return value }
        return ""
    }
    var identifier: String { string("id") }
    var foundation: Any {
        switch self {
        case .string(let s): return s
        case .number(let n): return n
        case .bool(let b): return b
        case .null: return NSNull()
        case .array(let a): return a.map(\.foundation)
        case .object(let o): return o.mapValues(\.foundation)
        }
    }
    init(foundation: Any?) {
        switch foundation {
        case nil, is NSNull: self = .null
        case let n as NSNumber:
            if CFGetTypeID(n) == CFBooleanGetTypeID() { self = .bool(n.boolValue) }
            else { self = .number(n.doubleValue) }
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.map { Value(foundation: $0) })
        case let d as [String: Any]: self = .object(d.mapValues { Value(foundation: $0) })
        default: self = .string(String(describing: foundation!))
        }
    }
}

/// An edit of a document that is not saved yet: opening another tab or page must not throw it away.
struct DocumentDraft: Equatable {
    var title: String
    var content: String
    var base: Int
    @MainActor static var unsaved: [String: DocumentDraft] = [:]
}
