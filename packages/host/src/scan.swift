import Foundation
import Vision
import PDFKit
import ImageIO
import UniformTypeIdentifiers

// Only stdin is decoded. Never copy source metadata into the outbound JPEG.
let input = FileHandle.standardInput.readDataToEndOfFile()
let options = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: 2048
] as CFDictionary

func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage:image, options:[:]).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator:"\n")
}

func pdfText() throws -> String {
    guard let pdf = PDFDocument(data:input), !pdf.isLocked else { exit(1) }
    var sections = [String](), scans = 0, length = 0
    for index in 0..<pdf.pageCount {
        let text = try autoreleasepool { () throws -> String in
            guard let page = pdf.page(at:index) else { exit(1) }
            let layer = page.string?.trimmingCharacters(in:.whitespacesAndNewlines) ?? ""
            if !layer.isEmpty { return layer }
            scans += 1
            guard scans <= 12 else { exit(2) }
            let box = page.bounds(for:.cropBox)
            guard box.width > 0, box.height > 0, max(box.width,box.height) <= 100000 else { exit(1) }
            let scale = 2048 / max(box.width,box.height)
            let size = NSSize(width:box.width*scale,height:box.height*scale)
            let thumb = page.thumbnail(of:size, for:.cropBox)
            guard let image = thumb.cgImage(forProposedRect:nil,context:nil,hints:nil) else { exit(1) }
            return try recognize(image)
        }
        if !text.isEmpty {
            let section = "【第 \(index+1) 页】\n" + text
            length += section.utf16.count
            guard length <= 16000 else { exit(2) }
            sections.append(section)
        }
    }
    return sections.joined(separator:"\n")
}

do {
    if CommandLine.arguments.contains("--pdf") {
        print(try pdfText())
    } else {
        guard let source = CGImageSourceCreateWithData(input as CFData,nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source,0,options) else { exit(1) }
        if CommandLine.arguments.contains("--jpeg") {
            guard let type = CGImageSourceGetType(source),
                  ["public.jpeg","public.png","public.heic","public.heif","org.webmproject.webp","com.compuserve.gif"].contains(type as String)
            else { exit(1) }
            let output = NSMutableData()
            guard let dest = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString,1,nil) else { exit(1) }
            CGImageDestinationAddImage(dest,image,[kCGImageDestinationLossyCompressionQuality:0.85] as CFDictionary)
            guard CGImageDestinationFinalize(dest) else { exit(1) }
            FileHandle.standardOutput.write(output as Data)
        } else {
            print(try recognize(image).prefix(16000))
        }
    }
} catch { exit(1) }
