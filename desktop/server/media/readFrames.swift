import AVFoundation
import ImageIO
import Vision

// Each item is independent: one unreadable file must not hide matches from the rest.
struct Frame: Encodable {
  let time: Double
  let text: String
  let labels: [String]
}

struct Scan: Encodable {
  let duration: Double?
  let frames: [Frame]
}

func read(_ image: CGImage, at time: Double) throws -> Frame {
  let request = VNRecognizeTextRequest()
  request.recognitionLanguages = ["zh-Hans", "en-US"]
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  let handler = VNImageRequestHandler(cgImage: image)
  try handler.perform([request])
  let classification = VNClassifyImageRequest()
  try? handler.perform([classification])
  let labels = (classification.results ?? []).prefix(8).filter { $0.confidence >= 0.55 }.map(\.identifier)
  let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  return Frame(time: time, text: String(lines.joined(separator: "\n").prefix(2400)), labels: labels)
}

func scan(_ url: URL, video: Bool) async throws -> Scan? {
  if !video {
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1800]
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    return Scan(duration: nil, frames: [try read(image, at: 0)])
  }

  let asset = AVURLAsset(url: url)
  let duration = try await asset.load(.duration).seconds
  guard duration.isFinite, duration >= 0.5 else { return nil }
  let generator = AVAssetImageGenerator(asset: asset)
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: 1440, height: 1440)
  generator.requestedTimeToleranceBefore = .zero
  generator.requestedTimeToleranceAfter = .zero
  let count = min(12, Int(ceil(duration / 2)))
  var frames: [Frame] = []
  for i in 0..<count {
    let time = (Double(i) + 0.5) * duration / Double(count)
    if let result = try? await generator.image(at: CMTime(seconds: time, preferredTimescale: 600)),
      let frame = try? autoreleasepool(invoking: { try read(result.image, at: result.actualTime.seconds) }) {
      frames.append(frame)
    }
  }
  return frames.isEmpty ? nil : Scan(duration: duration, frames: frames)
}

let args = CommandLine.arguments
var scans: [Scan?] = []
for i in stride(from: 1, to: args.count, by: 2) {
  scans.append(try? await scan(URL(fileURLWithPath: args[i + 1]), video: args[i] == "video"))
}
FileHandle.standardOutput.write(try JSONEncoder().encode(scans))
