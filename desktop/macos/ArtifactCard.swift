import SwiftUI
import UniformTypeIdentifiers

struct SavedFile: FileDocument {
    static let readableContentTypes: [UTType] = [.data]
    let data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadUnknown) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct ArtifactCardView: View {
    let card: Line.Body
    var chatId: String? = nil
    var seq: Int? = nil
    @ChatModel private var model: ChatStore
    @State private var bridge = KantoBridgeHandler.inMemory()
    @State private var pinning = false

    @State private var showSource = false
    @State private var filterText = ""
    @State private var sortColumn: Int? = nil
    @State private var sortAsc = true
    @State private var copied = false
    @State private var saving = false
    @State private var document: SavedFile?

    private var artifactKind: String { card.kind ?? "code" }
    private var interactive: Bool { artifactKind == "html" || artifactKind == "svg" }
    private var title: String { card.title ?? "Artifact" }
    private var rawContent: String { card.content ?? "" }

    private var tableColumns: [String] {
        card.table?["columns"].elements.map(\.display) ?? []
    }
    private var tableRows: [[String]] {
        card.table?["rows"].elements.map { row in row.elements.map(\.display) } ?? []
    }

    private var chartType: String { card.chart?.string("chartType") ?? "bar" }
    private var chartLabels: [String] { card.chart?["labels"].elements.map(\.display) ?? [] }
    private var chartValues: [Double] {
        card.chart?["values"].elements.map { Double($0.display) ?? 0 } ?? []
    }
    private var chartUnit: String { card.chart?.string("unit") ?? "" }

    private var exportText: String {
        if artifactKind == "table", !tableColumns.isEmpty {
            return ([tableColumns] + tableRows).map { row in
                row.map { cell in
                    guard cell.rangeOfCharacter(from: CharacterSet(charactersIn: ",\"\n\r")) != nil else { return cell }
                    return "\"" + cell.replacingOccurrences(of: "\"", with: "\"\"") + "\""
                }.joined(separator: ",")
            }.joined(separator: "\n")
        }
        if artifactKind == "chart", let chart = card.chart { return chart.display }
        return rawContent
    }

    private var exportExtension: String {
        switch artifactKind {
        case "html": return "html"
        case "svg": return "svg"
        case "table": return "csv"
        case "chart": return "json"
        default:
            let ext = (card.language ?? "").lowercased().filter { $0.isLetter || $0.isNumber }
            return ext.isEmpty ? "txt" : String(ext.prefix(16))
        }
    }

    private var exportName: String {
        let name = title.components(separatedBy: .controlCharacters.union(CharacterSet(charactersIn: "/:\\")))
            .joined(separator: "-").trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(name.isEmpty ? "Artifact" : String(name.prefix(100))).\(exportExtension)"
    }

    private func openApp() {
        guard let chatId, let seq, !pinning else { return }
        if let appId = card.appId { model.openChatTab("app:" + appId, from: chatId); return }
        pinning = true
        Task {
            defer { pinning = false }
            do {
                let app: Value = try await model.request("chats/\(chatId)/rows/\(seq)/pin", [:])
                guard !app.identifier.isEmpty else { throw URLError(.cannotParseResponse) }
                model.openChatTab("app:" + app.identifier, from: chatId)
            } catch { model.report(error) }
        }
    }

    private func copyExport() {
        copyChatText(exportText)
        copied = true
    }

    private var actions: some View {
        FlowLayout(spacing: 6) {
            if interactive, chatId != nil, seq != nil {
                Button(pinning ? "Pinning…" : card.appId == nil ? "Pin as app" : "Open app", action: openApp)
                    .disabled(pinning)
            }
            if interactive {
                Button(showSource ? "Preview" : "Source") { showSource.toggle() }
            }
            Button(copied ? "Copied" : "Copy", action: copyExport)
                .task(id: copied) {
                    if copied {
                        try? await Task.sleep(for: .seconds(1.5))
                        if !Task.isCancelled { copied = false }
                    }
                }
            Button("Save") {
                document = SavedFile(Data(exportText.utf8))
                saving = true
            }
        }.buttonStyle(RoomControlStyle())
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("# ARTIFACT · \(artifactKind.uppercased())")
                .font(.system(size: 10.5, weight: .medium, design: .monospaced)).foregroundStyle(.secondary)
            Text(title).font(.system(size: 15, weight: .semibold, design: .monospaced))
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func filterAndSort(_ allRows: [[String]]) -> [[String]] {
        let q = filterText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var rows = q.isEmpty ? allRows : allRows.filter { row in
            row.contains { $0.lowercased().contains(q) }
        }
        if let col = sortColumn {
            rows.sort { a, b in
                let av = col < a.count ? a[col] : ""
                let bv = col < b.count ? b[col] : ""
                if let an = Double(av), let bn = Double(bv) {
                    return sortAsc ? an < bn : an > bn
                }
                return sortAsc ? av.localizedCaseInsensitiveCompare(bv) == .orderedAscending
                               : av.localizedCaseInsensitiveCompare(bv) == .orderedDescending
            }
        }
        return rows
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    heading.fixedSize()
                    Spacer(minLength: 0)
                    actions.fixedSize()
                }
                VStack(alignment: .leading, spacing: 10) { heading; actions }
            }
            if let summary = card.summary, !summary.isEmpty {
                Text(summary).font(.caption).foregroundStyle(.secondary)
            }

            switch artifactKind {
            case "table":
                tableView
            case "chart":
                chartView
            case "html", "svg":
                if showSource {
                    codeBlock(rawContent, lang: artifactKind)
                } else {
                    KantoAppWebView(html: KantoAppDocument.build(kind: artifactKind, content: rawContent), pinned: false, handler: bridge)
                        .frame(maxWidth: .infinity).frame(height: 360)
                        .border(Color.primary.opacity(0.22))
                }
            default:
                codeBlock(rawContent, lang: card.language ?? "")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.surface(0xFBFBFA, 0x1D1D1D))
        .border(Color.primary.opacity(0.16))
        .fileExporter(isPresented: $saving, document: document,
                      contentType: UTType(filenameExtension: exportExtension) ?? .plainText, defaultFilename: exportName) { result in
            document = nil
            if case .failure(let error) = result { model.report(error) }
        }
    }

    @ViewBuilder
    private var tableView: some View {
        let cols = tableColumns
        let allRows = tableRows
        let rows = filterAndSort(allRows)
        VStack(alignment: .leading, spacing: 8) {
            if allRows.count > 4 {
                TextField("Filter rows…", text: $filterText)
                    .font(.system(size: 12, design: .monospaced))
            }
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(Array(cols.enumerated()), id: \.offset) { idx, col in
                            Button {
                                if sortColumn == idx { sortAsc.toggle() }
                                else { sortColumn = idx; sortAsc = true }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(col).font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                    if sortColumn == idx {
                                        Text(sortAsc ? "↑" : "↓").font(.system(size: 10, design: .monospaced))
                                    }
                                }
                                .padding(.horizontal, 10).padding(.vertical, 6)
                                .frame(width: 150, alignment: .leading)
                                .background(Color.floating)
                                .border(Color.primary.opacity(0.18))
                                .contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                    ForEach(Array(rows.prefix(200).enumerated()), id: \.offset) { _, row in
                        HStack(spacing: 0) {
                            ForEach(Array(cols.indices), id: \.self) { idx in
                                Text(idx < row.count ? row[idx] : "")
                                    .font(.system(size: 12, design: .monospaced))
                                    .padding(.horizontal, 10).padding(.vertical, 6)
                                    .frame(width: 150, alignment: .leading)
                                    .border(Color.primary.opacity(0.12))
                                    .textSelection(.enabled)
                            }
                        }
                    }
                }
            }
            Text(rows.count > 200 ? "First 200 of \(rows.count) rows · Save has them all" : "\(rows.count) of \(allRows.count) rows")
                .font(.caption.monospaced()).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private var chartView: some View {
        let count = min(chartLabels.count, chartValues.count)
        let pairs: [(label: String, value: Double)] = (0..<count).map { (chartLabels[$0], chartValues[$0]) }
        let maxVal = max(pairs.map { abs($0.value) }.max() ?? 1, 0.0001)
        let total = max(pairs.map { max(0, $0.value) }.reduce(0, +), 0.0001)

        if pairs.isEmpty {
            Text("No chart data.").font(.caption).foregroundStyle(.secondary)
        } else if chartType == "line" {
            VStack(alignment: .leading, spacing: 8) {
                Canvas { ctx, size in
                    let pad: CGFloat = 14
                    let w = max(1, size.width - pad * 2)
                    let h = max(1, size.height - pad * 2)
                    let minV = pairs.map(\.value).min() ?? 0
                    let maxV = pairs.map(\.value).max() ?? 1
                    let span = max(maxV - minV, 0.0001)
                    var path = Path()
                    for (i, item) in pairs.enumerated() {
                        let x = pad + (pairs.count == 1 ? w / 2 : w * CGFloat(i) / CGFloat(pairs.count - 1))
                        let y = pad + h - h * CGFloat((item.value - minV) / span)
                        if i == 0 { path.move(to: CGPoint(x: x, y: y)) }
                        else { path.addLine(to: CGPoint(x: x, y: y)) }
                        let rect = CGRect(x: x - 3, y: y - 3, width: 6, height: 6)
                        ctx.fill(Path(rect), with: .foreground)
                    }
                    ctx.stroke(path, with: .foreground, lineWidth: 1.5)
                }
                .frame(height: 150)
                .background(Color.floating)
                .border(Color.primary.opacity(0.18))

                FlowLayout(spacing: 10) {
                    ForEach(Array(pairs.enumerated()), id: \.offset) { _, item in
                        Text("\(item.label): \(formatNumber(item.value))\(chartUnit.isEmpty ? "" : " " + chartUnit)")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.secondary)
                    }
                }
            }
        } else if chartType == "pie" {
            VStack(alignment: .leading, spacing: 8) {
                GeometryReader { geo in
                    HStack(spacing: 1) {
                        ForEach(Array(pairs.enumerated()), id: \.offset) { idx, item in
                            let share = max(0, item.value) / total
                            let shade = 0.25 + Double(idx % 5) * 0.16
                            Rectangle()
                                .fill(Color.primary.opacity(min(0.95, shade)))
                                .frame(width: max(2, geo.size.width * share))
                        }
                    }
                }
                .frame(height: 24)
                .border(Color.primary.opacity(0.22))

                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(pairs.enumerated()), id: \.offset) { idx, item in
                        let pct = (max(0, item.value) / total) * 100
                        let shade = 0.25 + Double(idx % 5) * 0.16
                        HStack(spacing: 8) {
                            Rectangle().fill(Color.primary.opacity(min(0.95, shade))).frame(width: 10, height: 10)
                            Text(item.label).font(.system(size: 12, design: .monospaced))
                            Spacer()
                            Text("\(formatNumber(item.value))\(chartUnit.isEmpty ? "" : " " + chartUnit) (\(String(format: "%.1f", pct))%)")
                                .font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(pairs.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(item.label).font(.system(size: 12, design: .monospaced))
                            Spacer()
                            Text("\(formatNumber(item.value))\(chartUnit.isEmpty ? "" : " " + chartUnit)")
                                .font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary)
                        }
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Rectangle().fill(Color.floating)
                                Rectangle()
                                    .fill(Color.primary.opacity(0.75))
                                    .frame(width: max(2, geo.size.width * CGFloat(abs(item.value) / maxVal)))
                            }
                        }
                        .frame(height: 12)
                        .border(Color.primary.opacity(0.18))
                    }
                }
            }
        }
    }

    private func codeBlock(_ text: String, lang: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if !lang.isEmpty {
                Text(lang.uppercased()).font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
            }
            ScrollView([.horizontal, .vertical]) {
                Text(text)
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .frame(maxWidth: .infinity).frame(height: min(320, max(68, CGFloat(text.prefix(4096).split(separator: "\n", omittingEmptySubsequences: false).count) * 18 + 24)))
            .background(Color.floating)
            .border(Color.primary.opacity(0.18))
        }
    }

    private func formatNumber(_ v: Double) -> String {
        if v.isFinite && v.rounded() == v && abs(v) < 1_000_000_000 {
            return String(Int64(v))
        }
        return String(format: "%.2f", v)
    }
}
