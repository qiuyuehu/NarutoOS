import AppKit

@main struct CenterPollingTest {
    @MainActor static func main() {
        var delivery = CenterSnapshotDelivery()
        let first = Data(#"{"revision":1,"hostPID":0}"#.utf8)
        let changed = Data(#"{"revision":1,"hostPID":1}"#.utf8)
        let early = delivery.begin(first)!
        delivery.finish(early, bytes: first, accepted: true)
        precondition(delivery.begin(first) != nil, "pre-navigation acknowledgement must not suppress retries")
        delivery.navigation(ready: true)
        let failed = delivery.begin(first)!
        delivery.finish(failed, bytes: first, accepted: false)
        let retry = delivery.begin(first)!
        delivery.finish(retry, bytes: first, accepted: true)
        precondition(delivery.begin(first) == nil)
        let wake = delivery.begin(first, force: true)!
        let newer = delivery.begin(changed)!
        delivery.finish(newer, bytes: changed, accepted: true)
        delivery.finish(wake, bytes: first, accepted: true)
        precondition(delivery.begin(changed) == nil)
        let old = delivery.begin(first)!
        delivery.navigation(ready: false)
        delivery.navigation(ready: true)
        delivery.finish(old, bytes: first, accepted: true)
        let edit = delivery.begin(first)!
        delivery.invalidate()
        delivery.finish(edit, bytes: first, accepted: true)
        precondition(delivery.begin(first) != nil)
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 700, height: 490))
        let notice = CenterPollNotice(labelWithString: "")
        func timeout() {
            precondition(notice.receive(periodic: true, code: "error.coreTimeout", message: "Timeout"))
            notice.presentIfNeeded(in: content)
        }
        timeout()
        precondition(content.subviews.isEmpty)
        precondition(!notice.receive(periodic: true, code: nil))
        timeout()
        timeout()
        precondition(content.subviews.isEmpty)
        timeout()
        timeout()
        precondition(content.subviews.count == 1 && notice.stringValue == "Timeout")
        precondition(content.bounds.contains(notice.frame) && notice.hitTest(notice.frame.origin) == nil)
        precondition(!notice.receive(periodic: true, code: nil) && content.subviews.isEmpty)
        timeout()
        precondition(content.subviews.isEmpty)
        precondition(!notice.receive(periodic: true, code: "error.coreDisconnected"))
        precondition(!notice.receive(periodic: false, code: "error.coreTimeout"))
        precondition(!notice.receive(periodic: true, code: "error.coreClosed"))
    }
}
