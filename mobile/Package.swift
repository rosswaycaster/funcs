// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Funcs",
    platforms: [.iOS("15.1")],
    products: [
        .library(name: "Funcs", targets: ["Funcs"])
    ],
    targets: [
        .binaryTarget(name: "FuncsNative", path: "dist/FuncsNative.xcframework"),
        .target(
            name: "Funcs",
            dependencies: ["FuncsNative"],
            path: "ios",
            exclude: ["RCTFuncsMobile.h", "RCTFuncsMobile.mm"],
            sources: ["FuncsEngine.swift"],
            linkerSettings: [.linkedFramework("Accelerate")]
        )
    ]
)
