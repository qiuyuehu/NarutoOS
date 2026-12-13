// Foreground-slot diagnostic only. Retain counts, never window titles, screen images or keystrokes.
import AppKit
import Darwin

let arguments = Array(CommandLine.arguments.dropFirst())
let calibration = arguments == ["--calibrate"]
let candidate = arguments.first == "--candidate"
let behind = arguments.first=="--behind" || arguments.first=="--behind-reuse"
let reuse = arguments.first=="--reuse" || arguments.first=="--behind-reuse"
guard calibration || (arguments.count == 3 && (candidate || behind || reuse || arguments[0] == "--reference")
  && (reuse ? ["--probe","--all"] : ["--pair","--remaining","--all"]).contains(arguments[1])
  && arguments[2].hasPrefix("/")) else {
    print("Use --calibrate or (--reference|--candidate|--behind|--reuse|--behind-reuse) (--pair|--remaining|--probe|--all) /absolute/path/to/node")
    exit(2)
}

let app = NSApplication.shared
guard app.setActivationPolicy(.accessory) else {exit(2)}
let workspace = NSWorkspace.shared
let child = Process()
let observation=UUID().uuidString
let start = ProcessInfo.processInfo.systemUptime
var activations = 0, switches = 0, spaces = 0, visible = 0, samples = 0
var last = Set<CGWindowID>()
var observed = Set<CGWindowID>()
var coveredSamples=0, partialSamples=0, exposedSamples=0
var previousPoint=NSEvent.mouseLocation, pointerChanges=0
var stopped = false, unavailable = false
var panel: NSPanel?
var group: pid_t = 0
var finished: Double?
var interruptedAt: Double?

func belongs(_ pid: pid_t) -> Bool {
    if calibration {return pid == getpid()}
    return group > 0 && (pid == group || getpgid(pid) == group)
}
func stop() {
    guard !stopped else {return}
    stopped = true
    if child.isRunning {
        interruptedAt = ProcessInfo.processInfo.systemUptime
        child.terminate() // The launcher owns Core and Center and waits for both to exit.
    }
}
let notifications = workspace.notificationCenter
let activated = notifications.addObserver(forName: NSWorkspace.didActivateApplicationNotification,
    object: nil, queue: .main) { event in
    guard let target = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        else {unavailable = true; stop(); return}
    if belongs(target.processIdentifier) {activations += 1} else {switches += 1}
    if candidate || (behind && belongs(target.processIdentifier)) || (reuse && activations>1) {stop()}
}
let changed = notifications.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification,
    object: nil, queue: .main) { _ in
    spaces += 1
    if candidate || behind || reuse {stop()}
}
let signals = [SIGTERM,SIGINT,SIGHUP].map { number -> DispatchSourceSignal in
    signal(number,SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal:number,queue:.main)
    source.setEventHandler { stop() }
    source.resume()
    return source
}

func sample() {
    guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID)
        as? [[String:Any]], !rows.isEmpty else {unavailable=true;stop();return}
    var current = Set<CGWindowID>()
    if previousPoint != NSEvent.mouseLocation {previousPoint=NSEvent.mouseLocation;pointerChanges+=1}
    let front=workspace.frontmostApplication?.processIdentifier
    var frontFrames=[CGRect](), testFrames=[CGRect]()
    for row in rows {
        guard let owner = row[kCGWindowOwnerPID as String] as? pid_t,
              let id = row[kCGWindowNumber as String] as? CGWindowID else {continue}
        let own=belongs(owner)
        if own {current.insert(id)}
        guard behind, own || owner==front, row[kCGWindowLayer as String] as? Int == 0,
              let bounds=row[kCGWindowBounds as String] as? NSDictionary,
              let rect=CGRect(dictionaryRepresentation:bounds),!rect.isEmpty else {continue}
        if own {
            testFrames.append(rect)
            if frontFrames.contains(where:{$0.contains(rect)}) {coveredSamples+=1}
            else if frontFrames.contains(where:{$0.intersects(rect)}) {partialSamples+=1}
            else {exposedSamples+=1}
        } else {
            if testFrames.contains(where:{$0.intersects(rect)}) {stop()}
            frontFrames.append(rect)
        }
    }
    observed.formUnion(current)
    samples += 1
    visible += current.subtracting(last).count
    last = current
    if candidate && !current.isEmpty {stop()}
}

sample()
if unavailable {print("Window monitor unavailable");exit(2)}
if calibration {
    panel = NSPanel(contentRect:NSRect(x:0,y:0,width:260,height:80),
        styleMask:[.nonactivatingPanel,.titled],backing:.buffered,defer:false)
    panel?.title = "Naruto OS · 可见性校验"
    panel?.center()
    panel?.orderFrontRegardless()
} else {
    child.executableURL = URL(fileURLWithPath:arguments[2])
    var args=["scripts/test-launcher-center.mjs","--matrix"]
    if arguments[1] != "--all" {args.append(arguments[1])}
    if candidate {args.append("--candidate")}
    if behind {args.append("--behind")}
    if reuse {args.append("--reuse")}
    child.arguments=args
    var env=ProcessInfo.processInfo.environment
    env["NARUTO_C_OBSERVER_ID"]=observation
    child.environment=env
    try child.run()
    group = child.processIdentifier
    if getpgid(group) != group {unavailable = true;stop()}
}
var visibleSeconds = 0.0, previous = start
repeat {
    RunLoop.main.run(until:Date(timeIntervalSinceNow:0.02))
    let now = ProcessInfo.processInfo.systemUptime
    if !last.isEmpty {visibleSeconds += now - previous}
    previous = now
    sample()
    if calibration && now-start > 0.6 {panel?.orderOut(nil)}
    if (calibration ? now-start > 0.6 : !child.isRunning) && finished == nil {finished=now}
    // Once the leader exits, its private group can still contain a stranded Core or Center.
    if let then=finished, !calibration, group>0, !child.isRunning, getpgid(group) == -1,
       kill(-group,0)==0 {
        stopped=true
        _ = kill(-group,now-then>1 ? SIGKILL : SIGTERM)
        if now-then<3 {continue}
    }
    if let then=finished, now-then > 1 {break}
    if let then=interruptedAt, now-then > 8, group > 0, child.isRunning {
        if getpgid(group)==group {_ = kill(-group,SIGKILL)} else {child.interrupt()}
        break
    }
} while true
print("windows=\(observed.count) covered=\(coveredSamples) partial=\(partialSamples) exposed=\(exposedSamples) pointerChanges=\(pointerChanges)")
print("activation=\(activations) visible=\(visible) otherActivation=\(switches) spaceChanges=\(spaces) samples=\(samples) visibleSeconds=\(visibleSeconds) elapsed=\(previous-start) unavailable=\(unavailable) stopped=\(stopped)")
if calibration {exit(!stopped && !unavailable && visible > 0 && activations == 0 ? 0 : 1)}
let valid = !stopped && !unavailable && samples>0 && !child.isRunning && child.terminationStatus==0 &&
    (candidate || behind || (activations>0 && visible>0))
let evidence:[String:Any]=["id":observation,"ok":valid,"mode":arguments[0],"scope":arguments[1],
    "activations":activations,"windows":observed.count,"visible":visible,"seconds":visibleSeconds,
    "otherActivations":switches,"spaces":spaces,"samples":samples,"pointerChanges":pointerChanges,
    "covered":coveredSamples,"partial":partialSamples,"exposed":exposedSamples,
    "stopped":stopped,"unavailable":unavailable,"elapsed":previous-start]
let output=URL(fileURLWithPath:".test-artifacts/observer-"+observation+".json")
try JSONSerialization.data(withJSONObject:evidence).write(to:output,options:.withoutOverwriting)
print("observation="+observation)
exit(valid ? 0 : 1)
