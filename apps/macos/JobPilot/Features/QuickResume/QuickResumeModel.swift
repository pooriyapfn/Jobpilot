import AppKit
import Foundation
import UniformTypeIdentifiers

/// One screenshot waiting to be sent: already downscaled and encoded.
struct QuickImage: Identifiable, @unchecked Sendable {
    let id = UUID()
    let mediaType: String
    let data: Data
    let thumbnail: NSImage

    static let maxWidth: CGFloat = 2000

    /// Downscales anything wider than `maxWidth`, then encodes as PNG (JPEG if the PNG gets big).
    init?(_ image: NSImage) {
        guard let rep = image.representations.first, rep.pixelsWide > 0 else { return nil }
        let (w, h) = (CGFloat(rep.pixelsWide), CGFloat(rep.pixelsHigh))
        let scale = min(1, Self.maxWidth / w)
        let (tw, th) = (Int((w * scale).rounded()), Int((h * scale).rounded()))
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: tw, pixelsHigh: th, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        NSColor.white.setFill()
        NSRect(x: 0, y: 0, width: tw, height: th).fill()
        image.draw(in: NSRect(x: 0, y: 0, width: tw, height: th), from: .zero, operation: .sourceOver, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        if let png = bitmap.representation(using: .png, properties: [:]), png.count < 3_000_000 {
            (mediaType, data) = ("image/png", png)
        } else if let jpeg = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.85]) {
            (mediaType, data) = ("image/jpeg", jpeg)
        } else {
            return nil
        }
        thumbnail = image
    }
}

/// State of the Quick Resume screen. Lives in the store so a running job survives switching sections.
@MainActor @Observable
final class QuickResumeModel {
    var title = ""
    var company = ""
    var text = ""
    var images: [QuickImage] = []

    private(set) var running = false
    private(set) var step = ""
    private(set) var error: String?
    private(set) var result: QuickResumeStatus?
    private(set) var recent: [QuickResumeStatus] = []

    var hasInput: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !images.isEmpty }

    func add(_ image: NSImage?) {
        if let image, let item = QuickImage(image) { images.append(item) }
    }

    /// Images from a drop or a paste. Encoding happens in the provider's callback; only the result comes back to the main actor.
    func add(providers: [NSItemProvider]) {
        for provider in providers where provider.canLoadObject(ofClass: NSImage.self) {
            _ = provider.loadObject(ofClass: NSImage.self) { [weak self] image, _ in
                let item = (image as? NSImage).flatMap { QuickImage($0) }
                Task { @MainActor in if let item { self?.images.append(item) } }
            }
        }
    }

    func add(urls: [URL]) {
        for url in urls { add(NSImage(contentsOf: url)) }
    }

    func remove(_ id: QuickImage.ID) { images.removeAll { $0.id == id } }

    func loadRecent(_ client: EngineClient?) async {
        guard let client, let list = try? await client.quickResumes() else { return }
        recent = list
    }

    func generate(client: EngineClient?) async {
        guard let client, !running, hasInput else { return }
        running = true
        error = nil
        result = nil
        step = "Starting"
        defer { running = false }
        do {
            let request = QuickResumeRequest(
                text: text.nilIfBlank,
                images: images.isEmpty ? nil : images.map { QuickResumeImage(mediaType: $0.mediaType, data: $0.data.base64EncodedString()) },
                title: title.nilIfBlank, company: company.nilIfBlank
            )
            let id = try await client.startQuickResume(request)
            while true {
                try await Task.sleep(for: .milliseconds(1500))
                let status = try await client.quickResume(id)
                switch status.state {
                case .running: step = status.step ?? "Working"
                case .done: result = status; await loadRecent(client); return
                case .failed: error = status.error ?? "The resume couldn't be made."; return
                }
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private extension String {
    var nilIfBlank: String? { trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : self }
}

/// Save panel that copies a finished file (docx, pdf) byte for byte.
enum FileSaver {
    @MainActor static func copy(_ path: String, suggestedName: String, type: UTType) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.nameFieldStringValue = suggestedName.replacingOccurrences(of: "/", with: "-")
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let destination = panel.url else { return }
        do {
            if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
            try FileManager.default.copyItem(at: URL(fileURLWithPath: path), to: destination)
        } catch {
            NSAlert(error: error).runModal()
        }
    }

    @MainActor static func alert(_ title: String, _ error: Error) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = error.localizedDescription
        alert.runModal()
    }
}
