import AppKit

extension Center {
 func updateMenu(){
  if Bundle.main.bundleIdentifier=="cn.youye.naruto-os" || (ProcessInfo.processInfo.environment["NARUTO_C_FIXTURE"]=="1" && ProcessInfo.processInfo.environment["NARUTO_C_UI_CHECKS"]=="i18n") {
   let menu=NSMenu(),item=NSMenuItem(),submenu=NSMenu(title:"Naruto OS");menu.addItem(item);item.submenu=submenu
   let about=NSMenuItem(title:localized(msg("ui.about_naruto_os")),action:#selector(showAboutPanel),keyEquivalent:"");about.target=self;submenu.addItem(about)
   let settings=NSMenuItem(title:localized(msg("ui.settings")),action:#selector(openSettings),keyEquivalent:",");settings.target=self;submenu.addItem(settings)
   let checkUpdate=NSMenuItem(title:localized(msg("update.menu_check")),action:#selector(checkForUpdates),keyEquivalent:"");checkUpdate.target=self;submenu.addItem(checkUpdate)
   let close=NSMenuItem(title:localized(msg("ui.close_launch_center")),action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w");close.target=window;submenu.addItem(close)
   submenu.addItem(.separator());let quit=NSMenuItem(title:localized(msg("ui.quit_launch_center")),action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q");quit.target=NSApp;submenu.addItem(quit)
   let edit=NSMenu(title:localized(msg("ui.edit")))
   for (title,action,key) in [(localized(msg("ui.cut")),"cut:","x"),(localized(msg("ui.copy")),"copy:","c"),(localized(msg("ui.paste")),"paste:","v"),(localized(msg("ui.select_all")),"selectAll:","a")] { edit.addItem(NSMenuItem(title:title,action:Selector(action),keyEquivalent:key)) }
   let editItem=NSMenuItem();editItem.submenu=edit;menu.addItem(editItem);NSApp.mainMenu=menu
  }
 }

 func installStatusItem() {
  guard !matrixFixture, !recordsFixtureView, statusItem == nil else {return}
  let url = Bundle.main.url(forResource:"menu-bar-template",withExtension:"png")
   ?? URL(fileURLWithPath:project).appendingPathComponent("assets/menu-bar-template.png")
  guard let image = NSImage(contentsOf:url) else {logCenter("status-image-missing");return}
  image.size = NSSize(width:18,height:18)
  image.isTemplate = true
  let item = NSStatusBar.system.statusItem(withLength:NSStatusItem.squareLength)
  statusItem = item
  item.button?.image = image
  item.button?.toolTip = "Naruto OS"
  item.button?.target = self
  item.button?.action = #selector(statusClick(_:))
  item.button?.sendAction(on:[.leftMouseUp,.rightMouseUp])
 }

 @objc private func statusClick(_ button:NSStatusBarButton) {
  guard NSApp.currentEvent?.type == .rightMouseUp else {showWindow();return}
  statusMenu().popUp(positioning:nil,at:NSPoint(x:0,y:button.bounds.maxY),in:button)
 }

 @objc private func revealCenter() {showWindow()}

 // Resolve titles at click time so language changes keep the same status item.
 func statusMenu() -> NSMenu {
  let menu = NSMenu()
  func add(_ title:String,_ action:Selector) {
   menu.addItem(withTitle:title,action:action,keyEquivalent:"").target = self
  }
  add(localized(msg("ui.show_launch_center")),#selector(revealCenter))
  add(localized(msg("ui.preferences_menu")),#selector(openSettings))
  menu.addItem(.separator())
  add(localized(msg("update.menu_check")),#selector(checkForUpdates))
  menu.addItem(.separator())
  menu.addItem(withTitle:localized(msg("ui.quit_naruto_os")),action:#selector(NSApplication.terminate(_:)),keyEquivalent:"").target = NSApp
  return menu
 }
}
