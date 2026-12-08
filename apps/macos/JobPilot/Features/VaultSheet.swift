import AppKit
import SwiftUI

/// Move JobPilot to another Mac: export everything personal to one encrypted file, or import such a file.
/// The passphrase is typed here and sent only to the local engine; it is never stored.
struct VaultSheet: View {
    enum Mode { case export, `import` }

    let mode: Mode
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var fileURL: URL?
    @State private var passphrase = ""
    @State private var repeatPassphrase = ""
    @State private var replace = false
    @State private var working = false
    @State private var message: String?
    @State private var failed = false

    private var title: String { mode == .export ? "Export to another Mac" : "Import from another Mac" }
    private var canRun: Bool {
        guard fileURL != nil, passphrase.count >= 8, !working else { return false }
        return mode == .import || passphrase == repeatPassphrase
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(title).font(.title3.bold())
            Text(mode == .export
                 ? "Saves your resume, profile, answers, job database and API keys into one file protected by a passphrase. Keep the file and passphrase safe: without the passphrase it cannot be opened."
                 : "Restores a file made by Export. If this Mac already has JobPilot data, tick Replace: the old data is moved to a backup folder first.")
                .font(.callout).foregroundStyle(.secondary)

            LabeledContent("File") {
                HStack {
                    Text(fileURL?.lastPathComponent ?? "None chosen").foregroundStyle(fileURL == nil ? .secondary : .primary)
                        .lineLimit(1).truncationMode(.middle)
                    Button("Choose…") { chooseFile() }
                }
            }
            SecureField("Passphrase (8+ characters)", text: $passphrase)
            if mode == .export {
                SecureField("Repeat passphrase", text: $repeatPassphrase)
                if !repeatPassphrase.isEmpty, repeatPassphrase != passphrase {
                    Text("Passphrases do not match").font(.caption).foregroundStyle(.red)
                }
            } else {
                Toggle("Replace existing data on this Mac", isOn: $replace)
            }

            if let message {
                Label(message, systemImage: failed ? "xmark.octagon.fill" : "checkmark.circle.fill")
                    .foregroundStyle(failed ? .red : .green).font(.callout)
            }

            HStack {
                Spacer()
                Button(message != nil && !failed ? "Done" : "Cancel", role: .cancel) { dismiss() }
                if !(message != nil && !failed) {
                    Button(mode == .export ? "Export" : "Import") { Task { await run() } }
                        .keyboardShortcut(.defaultAction).disabled(!canRun)
                }
            }
        }
        .padding(20)
        .frame(width: 460)
        .disabled(working)
        .overlay { if working { ProgressView().controlSize(.large) } }
    }

    private func chooseFile() {
        if mode == .export {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "JobPilot.jobpilot"
            panel.canCreateDirectories = true
            if panel.runModal() == .OK { fileURL = panel.url }
        } else {
            let panel = NSOpenPanel()
            panel.canChooseDirectories = false
            panel.allowsMultipleSelection = false
            if panel.runModal() == .OK { fileURL = panel.url }
        }
    }

    private func run() async {
        guard let client = store.client, let fileURL else { return }
        working = true
        failed = false
        message = nil
        defer { working = false }
        do {
            if mode == .export {
                let r = try await client.vaultExport(path: fileURL.path, passphrase: passphrase)
                message = "Exported \(r.files) files. Copy the file to the other Mac and use Import there."
            } else {
                let r = try await client.vaultImport(path: fileURL.path, passphrase: passphrase, force: replace)
                message = "Imported \(r.files) files." + (r.backup.map { " Previous data saved to \($0)." } ?? "")
                await store.restart()
            }
            passphrase = ""
            repeatPassphrase = ""
        } catch {
            failed = true
            message = error.localizedDescription
        }
    }
}
