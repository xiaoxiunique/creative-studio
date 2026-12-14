import UIKit
import XCTest
@testable import Shizhen

/// Serves a fixed body for any URL and counts the requests.
final class CountingProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var body = Data()
    nonisolated(unsafe) static var requests = 0

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests += 1
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class MediaCacheTests: XCTestCase {
    private var folder: URL!
    private var session: URLSession!

    override func setUp() {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CountingProtocol.self]
        session = URLSession(configuration: config)
        CountingProtocol.requests = 0
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        CountingProtocol.body = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4), format: format)
            .image { ctx in UIColor.red.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 4, height: 4)) }
            .pngData()!
    }

    func testAnImageIsFetchedOnceThenComesFromMemoryAndDisk() async {
        let url = URL(string: "http://mac:8787/api/creation/media/p/builds/v001/cover.png?token=a")!
        let cache = MediaCache(folder: folder, session: session)

        let first = await cache.image(url)
        XCTAssertNotNil(first)
        XCTAssertEqual(CountingProtocol.requests, 1)
        XCTAssertNotNil(cache.memoryImage(url))

        // A new token is the same file.
        let again = URL(string: "http://mac:8787/api/creation/media/p/builds/v001/cover.png?token=b")!
        _ = await cache.image(again)
        XCTAssertEqual(CountingProtocol.requests, 1)

        // After a relaunch the disk still has it.
        let relaunched = MediaCache(folder: folder, session: session)
        XCTAssertNil(relaunched.memoryImage(url))
        let fromDisk = await relaunched.image(url)
        XCTAssertNotNil(fromDisk)
        XCTAssertEqual(CountingProtocol.requests, 1)
    }

    func testAThumbnailIsDecodedSmallAndKeptApartFromTheFullImage() async {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        CountingProtocol.body = UIGraphicsImageRenderer(size: CGSize(width: 1080, height: 1440), format: format)
            .image { ctx in UIColor.red.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 1080, height: 1440)) }
            .pngData()!
        let url = URL(string: "http://mac:8787/api/creation/media/p/builds/v001/cover.png?token=a")!
        let cache = MediaCache(folder: folder, session: session)

        let thumb = await cache.thumbnail(url)
        XCTAssertEqual(thumb.map { max($0.size.width, $0.size.height) * $0.scale }, MediaCache.thumbnailPixels)
        XCTAssertNotNil(cache.memoryThumbnail(url))
        XCTAssertNil(cache.memoryImage(url))

        let full = await cache.image(url)
        XCTAssertEqual(full.map { $0.size.height * $0.scale }, 1440)
        XCTAssertEqual(CountingProtocol.requests, 1)
    }

    func testAVideoDownloadsOnceAndThenPlaysFromDisk() async throws {
        CountingProtocol.body = Data(repeating: 7, count: 2048)
        let url = URL(string: "http://mac:8787/api/creation/media/p/builds/v001/a.mp4?token=a")!
        let cache = MediaCache(folder: folder, session: session)
        XCTAssertNil(cache.cachedFile(url))

        async let one = cache.download(url)
        async let two = cache.download(url)
        let (a, b) = try await (one, two)

        XCTAssertEqual(a, b)
        XCTAssertEqual(CountingProtocol.requests, 1)
        XCTAssertEqual(cache.cachedFile(url), a)
        XCTAssertEqual(cache.playable(url), a)
        XCTAssertEqual(try Data(contentsOf: a).count, 2048)
    }

    /// Playing streams from the Mac; fetching the whole file alongside would
    /// split the bandwidth and stall a long video.
    func testPlayingAnUncachedVideoStreamsWithoutAFullDownload() async throws {
        let url = URL(string: "http://mac:8787/api/creation/media/p/builds/v001/long.mp4?token=a")!
        let cache = MediaCache(folder: folder, session: session)
        XCTAssertEqual(cache.playable(url), url)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(CountingProtocol.requests, 0)
        XCTAssertNil(cache.cachedFile(url))
    }

    func testOtherMacsDoNotShareFiles() {
        let cache = MediaCache(folder: folder, session: session)
        XCTAssertNotEqual(
            cache.key(URL(string: "http://mac-a:8787/api/creation/media/p/x.png")!),
            cache.key(URL(string: "http://mac-b:8787/api/creation/media/p/x.png")!)
        )
    }

    func testTrimDropsTheOldestFilesOverTheLimit() throws {
        let cache = MediaCache(folder: folder, session: session)
        let old = folder.appendingPathComponent("old.mp4"), new = folder.appendingPathComponent("new.mp4")
        try Data(count: 600).write(to: old)
        try Data(count: 600).write(to: new)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -3600)], ofItemAtPath: old.path)

        cache.trim(limit: 1000)

        XCTAssertFalse(FileManager.default.fileExists(atPath: old.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: new.path))
    }
}
