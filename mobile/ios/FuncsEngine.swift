import Foundation
import FuncsNative

// Keep work off the main actor. The queue owns the handle and retains it
// through each request so deinit cannot free an in-flight model.
private final class NativeHandle: @unchecked Sendable {
    private let queue = DispatchQueue(label: "com.rosswaycaster.funcs", qos: .userInitiated)
    private let engine: OpaquePointer?

    init(directory: URL) {
        engine = directory.path.withCString { funcs_new($0) }
    }

    deinit { funcs_free(engine) }

    func request(_ json: String) async throws -> String {
        try await withCheckedThrowingContinuation { reply in
            queue.async { [self] in
                guard let result = json.withCString({ funcs_request(engine, $0) }) else {
                    reply.resume(throwing: CocoaError(.coderInvalidValue))
                    return
                }
                defer { funcs_string_free(result) }
                reply.resume(returning: String(cString: result))
            }
        }
    }
}

@MainActor
@objc(FuncsEngine)
public final class FuncsEngine: NSObject {
    private let handle: NativeHandle

    public init(models: URL) {
        handle = NativeHandle(directory: models)
        super.init()
    }

    @objc public override convenience init() {
        // CocoaPods may link this class into the app or a separate framework.
        // Standalone Swift apps can still supply a funcs/ folder reference.
        func models(in owner: Bundle) -> URL? {
            owner.urls(forResourcesWithExtension: "bundle", subdirectory: nil)?
                .first { $0.lastPathComponent.hasPrefix("FuncsModels-") }
        }
        let resources = models(in: Bundle(for: FuncsEngine.self)) ?? models(in: .main)
            ?? Bundle.main.bundleURL.appendingPathComponent("funcs")
        self.init(models: resources)
    }

    public func request(_ json: String) async throws -> String {
        try await handle.request(json)
    }

    public func extract(_ text: String, schema: [String: Any],
                        options: [String: Any] = [:]) async throws -> [String: Any] {
        try await once("extract", text: text, definition: schema, options: options)
    }

    public func extract(_ text: String, task: String, tier: String = "light") async throws -> [String: Any] {
        try await once("extract", text: text, definition: task, options: ["tier": tier])
    }

    public func intent(_ text: String, commands: [Any],
                       options: [String: Any] = [:]) async throws -> [String: Any] {
        try await once("intent", text: text, definition: commands, options: options)
    }

    public func intent(_ text: String, task: String,
                       options: [String: Any] = [:]) async throws -> [String: Any] {
        try await once("intent", text: text, definition: task, options: options)
    }

    private func once(_ kind: String, text: String, definition: Any,
                      options: [String: Any]) async throws -> [String: Any] {
        let args: [Any] = [kind, definition, options, text]
        let payload: [String: Any] = ["op": "once", "args": args]
        guard JSONSerialization.isValidJSONObject(payload) else { throw CocoaError(.propertyListWriteInvalid) }
        let data = try JSONSerialization.data(withJSONObject: payload)
        let reply = try await request(String(decoding: data, as: UTF8.self))
        let object = try JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any]
        if let error = object?["error"] as? String {
            throw NSError(domain: "Funcs", code: 1, userInfo: [NSLocalizedDescriptionKey: error])
        }
        guard let result = object?["value"] as? [String: Any] else { throw URLError(.cannotParseResponse) }
        return result
    }

    @objc(send:completion:)
    public func send(_ json: String, completion: @escaping (String?, Error?) -> Void) {
        Task {
            do { completion(try await request(json), nil) }
            catch { completion(nil, error) }
        }
    }
}
