import Foundation

// An unchanged reply is skippable only after the current document accepted it
// and the bridge confirmed that no receipt lookup or write is outstanding.
struct CenterSnapshotDelivery {
    private var ready = false
    private var acknowledged: Data?
    private var sequence = 0

    mutating func invalidate() {
        sequence += 1
        acknowledged = nil
    }

    mutating func navigation(ready: Bool) {
        invalidate()
        self.ready = ready
    }

    mutating func begin(_ bytes: Data, force: Bool = false) -> Int? {
        if !force && acknowledged == bytes { return nil }
        invalidate()
        return sequence
    }

    mutating func finish(_ ticket: Int, bytes: Data, accepted: Bool) {
        if ready && accepted && ticket == sequence { acknowledged = bytes }
    }
}
