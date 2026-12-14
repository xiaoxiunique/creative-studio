import Foundation

/// `/api/creation/ws`, reconnecting with backoff (1 s doubling to 15 s). The
/// server opens every connection with a `hello`, so a reconnect resyncs.
@MainActor
final class CreationEventSocket {
    private let url: URL
    private let onEvent: (CreationEvent) -> Void
    private let onConnection: (CreationConnection) -> Void
    private var task: URLSessionWebSocketTask?
    private var loop: Task<Void, Never>?

    init(url: URL, onEvent: @escaping (CreationEvent) -> Void, onConnection: @escaping (CreationConnection) -> Void) {
        self.url = url
        self.onEvent = onEvent
        self.onConnection = onConnection
    }

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in
            var delay: Double = 1
            while !Task.isCancelled {
                guard let self else { return }
                let gotAny = await self.runOnce()
                if Task.isCancelled { return }
                self.onConnection(.offline)
                delay = gotAny ? 1 : min(delay * 2, 15)
                try? await Task.sleep(for: .seconds(delay))
                self.onConnection(.connecting)
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
    }

    /// One connection's life; whether it ever received anything.
    private func runOnce() async -> Bool {
        let task = URLSession.shared.webSocketTask(with: url)
        self.task = task
        task.resume()
        var gotAny = false
        while !Task.isCancelled {
            guard let message = try? await task.receive() else { break }
            let data: Data? = switch message {
            case .string(let text): Data(text.utf8)
            case .data(let data): data
            @unknown default: nil
            }
            guard let data, let event = try? JSONDecoder().decode(CreationEvent.self, from: data) else { continue }
            if !gotAny {
                gotAny = true
                onConnection(.live)
            }
            onEvent(event)
        }
        task.cancel(with: .goingAway, reason: nil)
        return gotAny
    }
}
