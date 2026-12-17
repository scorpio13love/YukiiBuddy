#if os(iOS)
import SwiftUI
import VisionKit

struct Scanner: UIViewControllerRepresentable {
    let scanned: (String) -> Void
    func makeCoordinator() -> Delegate { Delegate(scanned) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let controller = DataScannerViewController(recognizedDataTypes:[.barcode(symbologies:[.qr])],
            qualityLevel:.balanced,recognizesMultipleItems:false,isHighlightingEnabled:true)
        controller.delegate = context.coordinator
        do { try controller.startScanning() } catch { DispatchQueue.main.async { scanned("") } }
        return controller
    }
    func updateUIViewController(_ controller: DataScannerViewController,context: Context) {}
    static func dismantleUIViewController(_ controller: DataScannerViewController,coordinator: Delegate) {
        controller.stopScanning()
    }
    final class Delegate: NSObject, DataScannerViewControllerDelegate {
        private var callback: ((String) -> Void)?
        init(_ callback: @escaping (String) -> Void) { self.callback = callback }
        func dataScanner(_ dataScanner: DataScannerViewController,didAdd addedItems: [RecognizedItem],allItems: [RecognizedItem]) {
            for item in addedItems {
                if case .barcode(let barcode) = item, let text = barcode.payloadStringValue {
                    callback?(text)
                    callback = nil
                    break
                }
            }
        }
    }
}
#endif
