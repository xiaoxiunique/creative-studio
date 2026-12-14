import AVKit
import SwiftUI

/// A muted, looping clip for cards; tapping opens it full screen with sound.
struct CreationPlayerView: View {
    let url: URL
    var gravity: AVLayerVideoGravity = .resizeAspectFill
    @State private var fullScreen = false
    /// Off screen (scrolled away, a page pushed on top): don't play.
    @State private var onScreen = false

    var body: some View {
        LoopingPlayer(url: url, gravity: gravity, playing: onScreen && !fullScreen)
            .onAppear { onScreen = true }
            .onDisappear { onScreen = false }
            .contentShape(Rectangle())
            .onTapGesture { fullScreen = true }
            .fullScreenCover(isPresented: $fullScreen) {
                FullScreenPlayer(url: url)
            }
    }
}

/// A still with a play badge; tapping plays it full screen.
struct StillPlayer: View {
    let url: URL
    @State private var fullScreen = false

    var body: some View {
        VideoThumbnail(url: url, name: url.lastPathComponent, at: 1)
            .overlay {
                Image(systemName: "play.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(.white)
                    .frame(width: 52, height: 52)
                    .background(.ultraThinMaterial, in: Circle())
            }
            .contentShape(Rectangle())
            .onTapGesture { fullScreen = true }
            .fullScreenCover(isPresented: $fullScreen) { FullScreenPlayer(url: url) }
    }
}

private struct LoopingPlayer: UIViewRepresentable {
    let url: URL
    let gravity: AVLayerVideoGravity
    let playing: Bool

    func makeUIView(context: Context) -> PlayerLayerView {
        let view = PlayerLayerView()
        view.configure(url: url, gravity: gravity)
        view.setPlaying(playing)
        return view
    }

    func updateUIView(_ view: PlayerLayerView, context: Context) {
        view.configure(url: url, gravity: gravity)
        view.setPlaying(playing)
    }

    static func dismantleUIView(_ view: PlayerLayerView, coordinator: ()) {
        view.stop()
    }
}

final class PlayerLayerView: UIView {
    override static var layerClass: AnyClass { AVPlayerLayer.self }
    private var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    private var currentURL: URL?
    private var loopObserver: NSObjectProtocol?

    func configure(url: URL, gravity: AVLayerVideoGravity) {
        playerLayer.videoGravity = gravity
        guard url != currentURL else { return }
        stop()
        currentURL = url
        // One player rewound at the end, not an AVPlayerLooper: the looper
        // queues several copies of the item and each one streams the file
        // from the Mac again, which starved playback.
        let item = AVPlayerItem(url: MediaCache.shared.playable(url))
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        player.actionAtItemEnd = .none
        loopObserver = NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main
        ) { [weak player] _ in
            player?.seek(to: .zero)
        }
        playerLayer.player = player
    }

    func setPlaying(_ playing: Bool) {
        if playing { playerLayer.player?.play() } else { playerLayer.player?.pause() }
    }

    func stop() {
        playerLayer.player?.pause()
        if let loopObserver { NotificationCenter.default.removeObserver(loopObserver) }
        loopObserver = nil
        currentURL = nil
        playerLayer.player = nil
    }
}

/// Sound plays even with the ring/silent switch on, like any media app.
/// Without it the session stays ambient (muted by the switch), or stays
/// record-only after voice input.
enum MediaAudio {
    static func activate() {
        try? AVAudioSession.sharedInstance().setCategory(.playback)
    }
}

/// An in-page player with sound and the system controls; starts paused.
struct InlineVideoPlayer: View {
    let url: URL
    @State private var player: AVPlayer?

    var body: some View {
        VideoPlayer(player: player)
            .onAppear {
                MediaAudio.activate()
                if player == nil { player = AVPlayer(url: MediaCache.shared.playable(url)) }
            }
            .onChange(of: url) { _, url in player = AVPlayer(url: MediaCache.shared.playable(url)) }
            .onDisappear { player?.pause() }
    }
}

struct FullScreenPlayer: View {
    let url: URL
    var startAt: Double = 0
    @Environment(\.dismiss) private var dismiss
    @State private var player: AVPlayer?

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            if let player {
                VideoPlayer(player: player).ignoresSafeArea()
            }
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(.ultraThinMaterial, in: Circle())
            }
            .padding(16)
            .accessibilityLabel("关闭")
        }
        .onAppear {
            MediaAudio.activate()
            let p = AVPlayer(url: MediaCache.shared.playable(url))
            if startAt > 0 { p.seek(to: CMTime(seconds: startAt, preferredTimescale: 600)) }
            p.play()
            player = p
        }
        .onDisappear { player?.pause() }
    }
}
