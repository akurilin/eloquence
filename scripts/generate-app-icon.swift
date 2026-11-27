#!/usr/bin/env swift
import AppKit
import CoreGraphics
import Foundation

private let iconSize = 1024
private let backgroundColor = CGColor(red: 0.04, green: 0.42, blue: 0.91, alpha: 1)
private let bubbleColor = CGColor(gray: 1, alpha: 1)

let output = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("Eloquence/Assets.xcassets/AppIcon.appiconset/AppIcon.png")

let colorSpace = CGColorSpaceCreateDeviceRGB()
let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.noneSkipLast.rawValue
guard let context = CGContext(
    data: nil,
    width: iconSize,
    height: iconSize,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: bitmapInfo
) else {
    fatalError("Cannot create icon bitmap")
}

// Fill every pixel so iOS can apply its own icon mask.
context.setFillColor(backgroundColor)
context.fill(CGRect(x: 0, y: 0, width: iconSize, height: iconSize))

// Put the short tail behind the rounded speech bubble.
context.setFillColor(bubbleColor)
context.beginPath()
context.move(to: CGPoint(x: 222, y: 200))
context.addLine(to: CGPoint(x: 308, y: 352))
context.addLine(to: CGPoint(x: 448, y: 280))
context.closePath()
context.fillPath()
context.addPath(CGPath(roundedRect: CGRect(x: 164, y: 270, width: 696, height: 556), cornerWidth: 145, cornerHeight: 145, transform: nil))
context.fillPath()

// Three bars identify speech at Home Screen size.
let barWidth: CGFloat = 84
let bars: [(x: CGFloat, y: CGFloat, height: CGFloat)] = [
    (328, 484, 144),
    (470, 428, 256),
    (612, 466, 180),
]
context.setFillColor(backgroundColor)
for bar in bars {
    let rect = CGRect(x: bar.x, y: bar.y, width: barWidth, height: bar.height)
    context.addPath(CGPath(roundedRect: rect, cornerWidth: barWidth / 2, cornerHeight: barWidth / 2, transform: nil))
    context.fillPath()
}

guard let image = context.makeImage(),
      let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
    fatalError("Cannot encode icon PNG")
}
try FileManager.default.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
try png.write(to: output)
