// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "BuddyMobile", platforms: [.macOS(.v14), .iOS(.v17)], targets: [
    .target(name: "BuddyCore", path: "Core"),
    .executableTarget(name: "Probe", dependencies: ["BuddyCore"], path: "Probe"),
    .executableTarget(name: "BuddyTests", dependencies: ["BuddyCore"], path: "Tests")
], swiftLanguageModes: [.v5])
