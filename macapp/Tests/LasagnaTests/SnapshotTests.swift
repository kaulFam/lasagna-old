import AppKit
import SwiftUI
import XCTest
@testable import Lasagna

/// Renders the app's main views with SampleData to PNG files, light and
/// dark, so their look can be checked without opening the app. The window
/// is drawn offscreen and never shown. Set LASAGNA_SNAPSHOTS to a folder to
/// keep the images; without it the test only checks the views render.
@MainActor
final class SnapshotTests: XCTestCase {
    private var folder: URL? {
        ProcessInfo.processInfo.environment["LASAGNA_SNAPSHOTS"].map { URL(fileURLWithPath: $0) }
    }

    func testRenderMainWindow() throws {
        // A CI runner started as a background service has no screen
        // session to draw windows in, even offscreen ones.
        try XCTSkipIf(CGSessionCopyCurrentDictionary() == nil, "no window server session")
        _ = NSApplication.shared
        let cases: [(String, AppStore)] = [
            ("chat", SampleData.store()),
            ("permission", SampleData.store(prompt: SampleData.permission)),
            ("question", SampleData.store(prompt: SampleData.question)),
            ("working-remote", SampleData.store(selected: "mini:w-92fa")),
            ("asking", SampleData.store(selected: "w-1a2b")),
        ]
        let down = SampleData.store()
        down.daemonDown = true
        let sheets: [(String, AnyView, CGSize)] = [
            ("offline", AnyView(RootView().environment(down)), CGSize(width: 1100, height: 700)),
            ("new-work", AnyView(NewWorkSheet().environment(SampleData.store())), CGSize(width: 520, height: 420)),
            ("history-empty", AnyView(HistoryView().environment(SampleData.store())), CGSize(width: 600, height: 520)),
            ("slash-menu", AnyView(VStack {
                Spacer()
                Composer(work: SampleData.works[1], blocked: false, draft: "/re")
            }
            .padding(24)
            .background(Palette.canvas)
            .environment(SampleData.store())), CGSize(width: 760, height: 560)),
        ]
        for (name, view, size) in sheets {
            for dark in [true, false] {
                let png = try render(view, size: size, dark: dark)
                if let folder {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try png.write(to: folder.appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
                }
            }
        }
        for (name, store) in cases {
            for dark in [true, false] {
                let png = try render(RootView().environment(store), size: CGSize(width: 1440, height: 900), dark: dark)
                XCTAssertGreaterThan(png.count, 10_000, name)
                if let folder {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try png.write(to: folder.appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
                }
            }
        }
    }

    private func render(_ view: some View, size: CGSize, dark: Bool) throws -> Data {
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height))
        host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: size),
                              styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.appearance = host.appearance
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        // Let SwiftUI lay out, load fonts and settle lists.
        for _ in 0..<5 { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        return try XCTUnwrap(rep.representation(using: .png, properties: [:]))
    }
}
