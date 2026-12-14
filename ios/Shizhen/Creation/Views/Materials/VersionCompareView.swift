import AVKit
import SwiftUI

/// Two versions stacked, driven by one set of controls so they stay in step.
struct VersionCompareView: View {
    let name: String
    let a: CreationVersion
    let b: CreationVersion

    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @State private var top = AVPlayer()
    @State private var bottom = AVPlayer()
    @State private var playing = false
    @State private var position: Double = 0
    @State private var scrubbing = false

    private var duration: Double { max(a.duration ?? 0, b.duration ?? 0, 0.1) }

    var body: some View {
        NavigationStack {
            VStack(spacing: 8) {
                pane(a, top)
                pane(b, bottom)
                controls
            }
            .padding(12)
            .background(Color.black.ignoresSafeArea())
            .navigationTitle("版本对比")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .toolbarColorScheme(.dark, for: .navigationBar)
        }
        .onAppear(perform: setUp)
        .onDisappear {
            top.pause()
            bottom.pause()
        }
        .task {
            // Follow the top player's clock for the scrubber.
            while !Task.isCancelled {
                if !scrubbing { position = top.currentTime().seconds.isFinite ? top.currentTime().seconds : 0 }
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    private func pane(_ v: CreationVersion, _ player: AVPlayer) -> some View {
        ZStack(alignment: .topLeading) {
            VideoPlayer(player: player).disabled(true)
            Text(CreationFormat.versionTitle(v.version))
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(.black.opacity(0.5), in: Capsule())
                .padding(8)
        }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var controls: some View {
        HStack(spacing: 12) {
            Button {
                playing.toggle()
                for p in [top, bottom] { playing ? p.play() : p.pause() }
            } label: {
                Image(systemName: playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
            }
            .accessibilityLabel(playing ? "暂停" : "播放")
            Slider(value: $position, in: 0...duration) { editing in
                scrubbing = editing
                if !editing { seek(position) }
            }
            .tint(CreationTheme.accent)
        }
    }

    private func setUp() {
        MediaAudio.activate()
        for (v, p) in [(a, top), (b, bottom)] {
            if let path = v.outputs.first, let url = creation.client?.mediaURL(name, path: path) {
                p.replaceCurrentItem(with: AVPlayerItem(url: MediaCache.shared.playable(url)))
            }
        }
    }

    private func seek(_ seconds: Double) {
        let time = CMTime(seconds: seconds, preferredTimescale: 600)
        for p in [top, bottom] { p.seek(to: time, toleranceBefore: .zero, toleranceAfter: .zero) }
    }
}
