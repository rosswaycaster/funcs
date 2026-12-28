// Add this file to an iOS 16+ SwiftUI app using the local Funcs package.
// Bundle the Light coffee task and the intent editor demo as documented in README.md.
import SwiftUI
#if canImport(Funcs)
import Funcs
#endif

@main
struct FuncsDemo: App {
    var body: some Scene { WindowGroup { DemoView() } }
}

private let commands: [[String: Any]] = [
    ["id": "duplicate_selection", "label": "Duplicate Selection"],
    ["id": "flatten_image", "label": "Flatten Image", "disabled": true],
    ["id": "delete_selection", "label": "Delete Selection"]
]
private let coffee = "Roasted 320 grams of washed Colombia."
private let request = "Duplicate the selection"

@MainActor
private struct DemoView: View {
    @State private var engine = FuncsEngine()
    @State private var note = coffee
    @State private var query = request
    @State private var matching = false
    @State private var output = ""
    @State private var status = ""
    @State private var busy = false
    @State private var check = ""
    @FocusState private var focused: Bool
    private let brick = Color(red: 0.82, green: 0.16, blue: 0.11)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack {
                    Image(systemName: "shippingbox.fill").foregroundStyle(brick)
                    Text("funcs").fontWeight(.black)
                    Spacer()
                    Label("On device", systemImage: "iphone").font(.subheadline).foregroundStyle(.secondary)
                }.font(.title)
                Picker("Function", selection: $matching) {
                    Text("extract()").tag(false)
                    Text("intent()").tag(true)
                }.pickerStyle(.segmented).disabled(busy)
                    .onChange(of: matching) { _ in Task { await run() } }
                VStack(alignment: .leading, spacing: 10) {
                    Text(matching ? "Match a command" : "Read a roast note").font(.title2.bold())
                    Text(matching ? "Try duplicate, delete or flatten. Flatten is disabled. No commands will run." :
                            "Edit the origin, process or weight. Try washed, natural or honey.")
                        .foregroundStyle(.secondary)
                    TextField("Type a message", text: matching ? $query : $note, axis: .vertical)
                        .lineLimit(2...6).focused($focused).padding()
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12))
                    Button { Task { await run() } } label: {
                        Text(matching ? "Match command" : "Extract fields")
                            .fontWeight(.semibold).frame(maxWidth: .infinity).padding(.vertical, 5)
                    }.buttonStyle(.borderedProminent).disabled(busy)
                }
                if !output.isEmpty {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(status).font(.subheadline.weight(.semibold)).foregroundStyle(.mint)
                        Text(output).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
                        .foregroundStyle(.white).background(Color(white: 0.1), in: RoundedRectangle(cornerRadius: 16))
                }
                if !check.isEmpty { Text(check).font(.footnote).foregroundStyle(.secondary) }
                Button("Run device checks") { Task { await test() } }.disabled(busy)
            }.padding(22)
        }
        .background(Color(uiColor: .systemGroupedBackground)).tint(brick)
        .scrollDismissesKeyboard(.interactively)
        .task {
            await run()
            if CommandLine.arguments.contains("--self-test") { await test() }
        }
    }

    private func run() async {
        guard !busy else { return }
        busy = true
        focused = false
        defer { busy = false }
        do {
            let result = try await matching
                ? engine.intent(query, commands: commands, options: ["cartridge": "editor"])
                : engine.extract(note, task: "coffee.mobile.json")
            status = result["status"] as? String ?? "Result"
            let visible = matching ? result.filter { ["value", "id", "confidence", "blocked"].contains($0.key) }
                : result["fields"] as? [String: Any] ?? [:]
            output = String(decoding: try JSONSerialization.data(withJSONObject: visible, options: [.prettyPrinted, .sortedKeys]), as: UTF8.self)
        } catch {
            status = "Check your setup"
            output = error.localizedDescription
        }
    }

    // Only the fixed examples below are used for diagnostics. Never record user input.
    private func test() async {
        guard !busy else { return }
        busy = true
        focused = false
        defer { busy = false }
        check = "Checking both local models…"
        var report: [String: Any] = [
            "date": ISO8601DateFormatter().string(from: Date()),
            "os": UIDevice.current.systemVersion,
            "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        ]
        do {
            let result = try await engine.extract(coffee, task: "coffee.mobile.json")
            let fields = result["fields"] as? [String: Any] ?? [:]
            let match = try await engine.intent(request, commands: commands, options: ["cartridge": "editor"])
            let blocked = try await engine.intent("Flatten the image", commands: commands, options: ["cartridge": "editor"])
            let checks = [
                "origin": fields["origin"] as? String == "Colombia",
                "process": fields["process"] as? String == "washed",
                "weight": fields["grams"] as? Int == 320,
                "command": match["status"] as? String == "resolved" && match["id"] as? String == "duplicate_selection",
                "disabled": blocked["status"] as? String == "unavailable" && blocked["blocked"] as? Int == 1
            ]
            report["checks"] = checks
            report["fields"] = fields
            report["command"] = match["id"]
            report["disabled"] = blocked["status"]
            let count = checks.values.filter { $0 }.count
            check = "\(count) of \(checks.count) checks passed on the built-in examples."
        } catch {
            report["error"] = error.localizedDescription
            check = error.localizedDescription
        }
        if CommandLine.arguments.contains("--self-test") {
            let destination = URL.documentsDirectory.appendingPathComponent("checks.json")
            do { try JSONSerialization.data(withJSONObject: report).write(to: destination, options: .atomic) }
            catch { check = error.localizedDescription }
        }
    }
}
