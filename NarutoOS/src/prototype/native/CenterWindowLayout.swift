import AppKit

@MainActor enum CenterWindowLayout {
    private static let buttons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]

    // Screen changes and position restoration must keep the same fixture size as launch.
    private static let target: NSSize = {
        let env = ProcessInfo.processInfo.environment
        let small = env["NARUTO_C_FIXTURE"] == "1" && ["launcher", "i18n"].contains(env["NARUTO_C_UI_CHECKS"] ?? "")
            && env["NARUTO_C_LAUNCHER_SMALL"] == "1"
        return small ? NSSize(width: 700, height: 490) : NSSize(width: 1000, height: 700)
    }()

    static func initialContentRect() -> NSRect {
        let area = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1000, height: 732)
        return NSRect(x: 0, y: 0,
                      width: min(target.width, area.width),
                      height: min(target.height, max(300, area.height - 32)))
    }

    static func fitWindow(_ window: NSWindow, fixtureSize: NSSize? = nil) {
        let target = fixtureSize ?? Self.target
        guard let screen = window.screen ?? NSScreen.main else { return }
        let area = screen.visibleFrame
        let titleHeight = window.frame.height - (window.contentView?.frame.height ?? 0)
        window.setContentSize(NSSize(width: min(target.width, area.width), height: min(target.height, max(200, area.height - titleHeight))))
        var frame = window.frame
        frame.origin.x = min(max(frame.minX, area.minX), max(area.minX, area.maxX - frame.width))
        frame.origin.y = min(max(frame.minY, area.minY), max(area.minY, area.maxY - frame.height))
        window.setFrame(frame, display: true)
    }

    static func alignTrafficLights(in window: NSWindow) {
        guard let content = window.contentView else { return }
        for (index, type) in buttons.enumerated() {
            guard let button = window.standardWindowButton(type), let parent = button.superview else { continue }
            let size = button.frame.size
            let y = content.isFlipped ? CGFloat(21) : content.bounds.height - 21
            let frame = parent.convert(NSRect(x: 21 + CGFloat(index) * 22 - size.width / 2, y: y - size.height / 2,
                                              width: size.width, height: size.height), from: content)
            if abs(button.frame.minX - frame.minX) > 0.1 || abs(button.frame.minY - frame.minY) > 0.1 {
                button.setFrameOrigin(frame.origin)
            }
        }
    }

    static func trafficLightCenters(in window: NSWindow) -> [CGFloat] {
        guard let content = window.contentView else { return [] }
        return buttons.compactMap { type in
            guard let button = window.standardWindowButton(type), let parent = button.superview else { return nil }
            let frame = content.convert(button.frame, from: parent)
            return content.isFlipped ? frame.midY : content.bounds.height - frame.midY
        }
    }
}

// Only the timer's center.open may defer a timeout to the next scheduled poll.
@MainActor final class CenterPollNotice: NSTextField {
    private var timeouts = 0

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func receive(periodic: Bool, code: String?, message: String = "") -> Bool {
        guard periodic, code == "error.coreTimeout" else {
            timeouts = 0
            removeFromSuperview()
            return false
        }
        timeouts += 1
        if timeouts == 3 {
            stringValue = message
            alignment = .center
            drawsBackground = true
            backgroundColor = .controlBackgroundColor
            textColor = .labelColor
            sizeToFit()
            frame.size.width += 20
        }
        return true
    }

    func presentIfNeeded(in content: NSView) {
        guard timeouts >= 3, superview == nil else { return }
        setFrameOrigin(NSPoint(x: (content.bounds.width - frame.width) / 2, y: 12))
        autoresizingMask = [.minXMargin, .maxXMargin, .maxYMargin]
        content.addSubview(self)
    }
}
