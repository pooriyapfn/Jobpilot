import SwiftUI
import UniformTypeIdentifiers

/// Paste a job description and/or screenshots of it, get a tailored resume. Standalone: nothing is added to Jobs or Applications.
struct QuickResumeView: View {
    @Environment(AppStore.self) private var store
    @State private var importing = false
    @State private var dropTargeted = false

    private var model: QuickResumeModel { store.quickResume }
    private var blockedReason: String? {
        store.info?.hasOpenrouterKey == false ? "Add OPENROUTER_API_KEY to .env.local in your data folder first." : nil
    }

    var body: some View {
        @Bindable var model = model
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Quick Resume").font(.title2.weight(.semibold))
                Text("Paste a job description, add screenshots of it, or both. The resume is tailored from your base resume. No job or application is created, and there is no fit check.")
                    .foregroundStyle(.secondary)

                HStack(spacing: 12) {
                    TextField("Job title (optional)", text: $model.title)
                    TextField("Company (optional)", text: $model.company)
                }
                .textFieldStyle(.roundedBorder)

                VStack(alignment: .leading, spacing: 6) {
                    Text("Job description").font(.headline)
                    TextEditor(text: $model.text)
                        .font(.body)
                        .frame(minHeight: 160, maxHeight: 260)
                        .padding(4)
                        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 8))
                }

                screenshots

                HStack(spacing: 12) {
                    Button { Task { await model.generate(client: store.client) } } label: {
                        if model.running { HStack(spacing: 6) { ProgressView().controlSize(.small); Text(model.step) } }
                        else { Text("Generate Resume") }
                    }
                    .buttonStyle(.borderedProminent).controlSize(.large)
                    .disabled(!model.hasInput || model.running || blockedReason != nil)
                    if let blockedReason { Text(blockedReason).font(.caption).foregroundStyle(.secondary) }
                }

                if let error = model.error {
                    Label(error, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange).textSelection(.enabled)
                }
                if let result = model.result { resultSection(result) }
                recentSection
            }
            .padding(24)
            .frame(maxWidth: 820, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .task { await model.loadRecent(store.client) }
        .onPasteCommand(of: [.image]) { model.add(providers: $0) }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.png, .jpeg, .heic], allowsMultipleSelection: true) { result in
            guard case let .success(urls) = result else { return }
            let accessed = urls.filter { $0.startAccessingSecurityScopedResource() }
            model.add(urls: urls)
            accessed.forEach { $0.stopAccessingSecurityScopedResource() }
        }
    }

    // MARK: screenshots

    private var screenshots: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Screenshots").font(.headline)
                Spacer()
                Button("Paste Image", systemImage: "doc.on.clipboard") {
                    if let image = NSImage(pasteboard: .general) { model.add(image) }
                }
                Button("Add Screenshots…", systemImage: "photo.badge.plus") { importing = true }
            }
            .controlSize(.small)

            Group {
                if model.images.isEmpty {
                    Text("Drop images here, paste with ⌘V, or use Add Screenshots…")
                        .foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 70)
                } else {
                    ScrollView(.horizontal) {
                        HStack(spacing: 10) {
                            ForEach(model.images) { image in
                                Image(nsImage: image.thumbnail)
                                    .resizable().scaledToFit().frame(height: 110)
                                    .clipShape(RoundedRectangle(cornerRadius: 6))
                                    .overlay(alignment: .topTrailing) {
                                        Button { model.remove(image.id) } label: { Image(systemName: "xmark.circle.fill") }
                                            .buttonStyle(.plain).foregroundStyle(.white, .black.opacity(0.6)).padding(4)
                                            .accessibilityLabel("Remove screenshot")
                                    }
                            }
                        }
                        .padding(8)
                    }
                }
            }
            .background(dropTargeted ? Color.accentColor.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [5])).foregroundStyle(.secondary.opacity(0.5)))
            .onDrop(of: [.image, .fileURL], isTargeted: $dropTargeted) { model.add(providers: $0); return true }
        }
    }

    // MARK: result + recent

    private func resultSection(_ r: QuickResumeStatus) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            Text("Your resume").font(.headline)
            ResumeFileRow(status: r)
            if let docx = r.docxPath {
                QuickLookPreview(url: URL(fileURLWithPath: docx)).id(r.id)
                    .frame(height: 520)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.separator))
            }
        }
    }

    @ViewBuilder private var recentSection: some View {
        let others = model.recent.filter { $0.id != model.result?.id }
        if !others.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Divider()
                Text("Recent").font(.headline)
                ForEach(others) { ResumeFileRow(status: $0) }
            }
        }
    }
}

/// One finished quick resume with its actions: open, reveal, save as .docx or PDF.
private struct ResumeFileRow: View {
    @Environment(AppStore.self) private var store
    let status: QuickResumeStatus
    @State private var makingPDF = false

    private var name: String { [status.company, status.title].compactMap { $0 }.joined(separator: " – ") }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "doc.text").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 1) {
                Text(name.isEmpty ? status.id : name).lineLimit(1)
                Text(status.docxPath.map { URL(fileURLWithPath: $0).lastPathComponent } ?? status.id).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            if let docx = status.docxPath {
                let url = URL(fileURLWithPath: docx)
                Button("Open", systemImage: "arrow.up.forward.app") { NSWorkspace.shared.open(url) }
                Button("Reveal in Finder", systemImage: "folder") { NSWorkspace.shared.activateFileViewerSelecting([url]) }
                Button("Save .docx…", systemImage: "square.and.arrow.down") {
                    FileSaver.copy(docx, suggestedName: "\(name.isEmpty ? status.id : name) resume.docx", type: UTType(filenameExtension: "docx") ?? .data)
                }
                Button(makingPDF ? "Making PDF…" : "Save PDF…", systemImage: "doc.richtext") { Task { await savePDF() } }
                    .disabled(makingPDF)
            }
        }
        .buttonStyle(.bordered).controlSize(.small)
        .labelStyle(.titleOnly)
    }

    private func savePDF() async {
        guard let client = store.client else { return }
        makingPDF = true
        defer { makingPDF = false }
        do {
            let path = try await client.quickResumePDF(status.id)
            FileSaver.copy(path, suggestedName: "\(name.isEmpty ? status.id : name) resume.pdf", type: .pdf)
        } catch {
            FileSaver.alert("Couldn't make the PDF", error)
        }
    }
}
