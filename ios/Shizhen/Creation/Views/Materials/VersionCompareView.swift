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
    @State private var listenToBottom = false
    @State private var playing = false
    @State private var position: Double = 0
    @State private var scrubbing = false

    private var duration: Double { max(a.duration ?? 0, b.duration ?? 0, 0.1) }

    var body: some View {
        NavigationStack {
            VStack(spacing: 8) {
                pane(a, top)
                pane(b, bottom)
                Picker("声音", selection: $listenToBottom) {
                    Text("听上方").tag(false)
                    Text("听下方").tag(true)
                }
                .pickerStyle(.segmented)
                .onChange(of: listenToBottom) { _, _ in updateAudio() }
                controls
            }
            .padding(12)
            .background(Color.black.ignoresSafeArea())
            .navigationTitle("版本对比")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .toolbarColorScheme(.dark, for: .navigationBar)
        }
        .environment(\.colorScheme, .dark)
        .tint(.white)
        .onAppear(perform: setUp)
        .onDisappear {
            top.pause()
            bottom.pause()
        }
        .task {
            let clock = (a.duration ?? 0) >= (b.duration ?? 0) ? top : bottom
            while !Task.isCancelled {
                if !scrubbing {
                    let time = clock.currentTime().seconds
                    position = time.isFinite ? min(duration, max(0, time)) : 0
                    if position >= duration { playing = false }
                }
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }

    private func pane(_ v: CreationVersion, _ player: AVPlayer) -> some View {
        ZStack(alignment: .topLeading) {
            VideoPlayer(player: player).disabled(true)
            Text(CreationFormat.versionTitle(v.version))
                .font(.caption.weight(.semibold))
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
                if !playing && position >= duration { seek(0) }
                playing.toggle()
                for p in [top, bottom] { playing ? p.play() : p.pause() }
            } label: {
                Image(systemName: playing ? "pause.fill" : "play.fill")
                    .font(.body)
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel(playing ? "暂停" : "播放")
            Text(CreationFormat.timecode(position))
            GeometryReader { track in
                let width = max(track.size.width - 14, 1)
                let x = width * position / duration
                ZStack(alignment: .leading) {
                    Capsule().fill(.white.opacity(0.25)).frame(height: 3)
                    Capsule().fill(.white).frame(width: x + 7, height: 3)
                    Circle().fill(.white).frame(width: 14, height: 14).offset(x: x)
                }
                .frame(height: 44)
                .contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        scrubbing = true
                        position = min(1, max(0, (value.location.x - 7) / width)) * duration
                    }
                    .onEnded { _ in
                        seek(position)
                        scrubbing = false
                    })
            }
            .frame(height: 44)
            .accessibilityElement()
            .accessibilityLabel("进度")
            .accessibilityValue(CreationFormat.timecode(position))
            .accessibilityAdjustableAction { direction in
                seek(min(duration, max(0, position + (direction == .increment ? 1 : -1))))
            }
            Text(CreationFormat.timecode(duration))
        }
        .font(.caption.monospacedDigit())
        .foregroundStyle(.white)
    }

    private func updateAudio() {
        top.isMuted = listenToBottom
        bottom.isMuted = !listenToBottom
    }

    private func setUp() {
        updateAudio()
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
