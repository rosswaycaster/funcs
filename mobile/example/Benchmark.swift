import Foundation
#if canImport(Funcs)
import Funcs
#endif

/// Call once after launch in a release build with the coffee and editor assets.
/// Timings include Swift JSON serialization, dispatch and response decoding.
@MainActor
func benchmarkFuncs() async throws {
    let engine = FuncsEngine()
    func now() -> Double { ProcessInfo.processInfo.systemUptime }

    func call(_ op: String, _ args: [Any], id: String = "") async throws -> [String: Any] {
        let payload: [String: Any] = ["op": op, "args": args, "id": id]
        let data = try JSONSerialization.data(withJSONObject: payload)
        let reply = try await engine.request(String(decoding: data, as: UTF8.self))
        let object = try JSONSerialization.jsonObject(with: Data(reply.utf8)) as? [String: Any]
        if let error = object?["error"] as? String {
            throw NSError(domain: "Funcs", code: 1, userInfo: [NSLocalizedDescriptionKey: error])
        }
        if op == "dispose" { return [:] }
        guard let result = object?["value"] as? [String: Any] else { throw URLError(.cannotParseResponse) }
        return result
    }

    let commands = [
        ["id": "duplicate_selection", "label": "Duplicate Selection"],
        ["id": "flatten_image", "label": "Flatten Image"],
        ["id": "delete_selection", "label": "Delete Selection"]
    ]
    for kind in ["extract", "intent"] {
        let start = now()
        let args: [Any] = kind == "extract"
            ? [kind, "coffee.mobile.json", [:]]
            : [kind, commands, ["cartridge": "editor"]]
        let session = try await call("create", args)
        guard let id = session["id"] as? String else { throw URLError(.cannotParseResponse) }
        print(kind, "create", (now() - start) * 1000)
        var samples: [Double] = []
        do {
            for n in 0..<23 {
                let before = now()
                let text = kind == "extract"
                    ? "Roasted \(320 + n) grams of washed Colombia."
                    : "duplicate the selection \(n)"
                let result = try await call("run", [text, [:]], id: id)
                let elapsed = (now() - before) * 1000
                if n == 0 { print(kind, result["fields"] ?? result["id"] ?? result["status"] ?? "unknown") }
                if n >= 3 { samples.append(elapsed) }
            }
            print(kind, "ms", samples.sorted())
        } catch {
            _ = try? await call("dispose", [], id: id)
            throw error
        }
        _ = try await call("dispose", [], id: id)
    }
}
