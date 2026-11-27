// swift-tools-version:6.0
import PackageDescription

let package = Package(
  name: "apple-stream",
  platforms: [.macOS("26.0")],
  targets: [
    .executableTarget(
      name: "apple-stream",
      swiftSettings: [.swiftLanguageMode(.v5)]
    )
  ]
)
