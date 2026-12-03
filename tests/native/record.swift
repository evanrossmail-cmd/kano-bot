import AVFoundation
import AppKit
guard CommandLine.arguments.count == 3 else { fatalError("Usage: swift tests/native/record.swift <frames-directory> <new-output.mp4>") }
let files = try FileManager.default.contentsOfDirectory(at:URL(fileURLWithPath:CommandLine.arguments[1]), includingPropertiesForKeys:nil).filter{$0.pathExtension == "png"}.sorted{$0.lastPathComponent < $1.lastPathComponent}
precondition(files.count > 3)
let writer = try AVAssetWriter(outputURL:URL(fileURLWithPath:CommandLine.arguments[2]),fileType:.mp4)
let width = 1120, height = 760
let input = AVAssetWriterInput(mediaType:.video,outputSettings:[AVVideoCodecKey:AVVideoCodecType.h264,AVVideoWidthKey:width,AVVideoHeightKey:height,AVVideoCompressionPropertiesKey:[AVVideoAverageBitRateKey:2_200_000]])
let adapter = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:input,sourcePixelBufferAttributes:[kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,kCVPixelBufferWidthKey as String:width,kCVPixelBufferHeightKey as String:height])
writer.add(input); precondition(writer.startWriting()); writer.startSession(atSourceTime:.zero)
for (index,file) in files.enumerated() {
    while !input.isReadyForMoreMediaData && writer.status == .writing { Thread.sleep(forTimeInterval:0.03) }
    try autoreleasepool {
        guard let source = CGImageSourceCreateWithURL(file as CFURL,nil),let image = CGImageSourceCreateImageAtIndex(source,0,nil) else { throw CocoaError(.fileReadCorruptFile) }
        var maybe:CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(nil,adapter.pixelBufferPool!,&maybe) == kCVReturnSuccess, let pixel = maybe else { throw CocoaError(.fileWriteUnknown) }
        CVPixelBufferLockBaseAddress(pixel,[]); defer { CVPixelBufferUnlockBaseAddress(pixel,[]) }
        let context = CGContext(data:CVPixelBufferGetBaseAddress(pixel),width:width,height:height,bitsPerComponent:8,bytesPerRow:CVPixelBufferGetBytesPerRow(pixel),space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue)!
        let scale = min(CGFloat(width)/CGFloat(image.width), CGFloat(height)/CGFloat(image.height))
        let w = CGFloat(image.width)*scale, h = CGFloat(image.height)*scale
        context.setFillColor(NSColor.windowBackgroundColor.cgColor)
        context.fill(CGRect(x:0,y:0,width:width,height:height))
        context.draw(image,in:CGRect(x:(CGFloat(width)-w)/2,y:(CGFloat(height)-h)/2,width:w,height:h))
        precondition(adapter.append(pixel,withPresentationTime:CMTime(value:Int64(index),timescale:3)))
    }
}
writer.endSession(atSourceTime:CMTime(value:Int64(files.count),timescale:3))
input.markAsFinished()
let done = DispatchSemaphore(value:0)
writer.finishWriting { done.signal() }; done.wait()
precondition(writer.status == .completed)
print("Recorded \(files.count) native frames.")
