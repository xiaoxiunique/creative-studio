import SwiftUI
import VisionKit

/// 封装 VisionKit `DataScannerViewController`，把扫到的任意二维码原文回调给上层，
/// 让上层既能处理拾帧配对码，也能对非拾帧二维码给出人话报错。
struct QRScannerView: UIViewControllerRepresentable {
    var isPaused: Bool
    var onScan: (String) -> Void
    var onUnavailable: (String) -> Void

    static var isSupportedAndAvailable: Bool {
        DataScannerViewController.isSupported && DataScannerViewController.isAvailable
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(onScan: onScan)
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: false,
            isHighlightingEnabled: true
        )
        controller.delegate = context.coordinator
        if !isPaused {
            do {
                try controller.startScanning()
            } catch {
                let message = "相机扫码暂时无法启动，请稍后重试或改用手动输入。"
                Task { @MainActor in onUnavailable(message) }
            }
        }
        return controller
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {
        context.coordinator.onScan = onScan
        if isPaused {
            if controller.isScanning {
                controller.stopScanning()
            }
        } else if !controller.isScanning {
            try? controller.startScanning()
        }
    }

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        if controller.isScanning {
            controller.stopScanning()
        }
    }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onScan: (String) -> Void

        init(onScan: @escaping (String) -> Void) {
            self.onScan = onScan
        }

        func dataScanner(
            _ dataScanner: DataScannerViewController,
            didAdd addedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            forwardFirstQR(from: addedItems)
        }

        func dataScanner(
            _ dataScanner: DataScannerViewController,
            didUpdate updatedItems: [RecognizedItem],
            allItems: [RecognizedItem]
        ) {
            forwardFirstQR(from: updatedItems)
        }

        private func forwardFirstQR(from items: [RecognizedItem]) {
            for case let .barcode(barcode) in items {
                guard let payload = barcode.payloadStringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !payload.isEmpty
                else { continue }
                onScan(payload)
                return
            }
        }
    }
}
