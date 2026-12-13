import Foundation
import Security
import CryptoKit

func defaultPreferences()->[String:Any] {
 ["language":"zh-CN","quality":"high","muted":false,"localization":false,"assistsEnabled":false,"gameSpeed":false,"gameSpeedRate":1,"flash":"34","autoClose":true,"theme":"system","titleBarColor":NSNull(),"region":"br","lobbyBackground":NSNull(),"lobbyMotion":true,"cnEntry":"qq"]
}

func validatePreference(_ key:String, _ value:Any) throws {
 switch key {
 case "language": guard let s=value as? String,["zh-CN","en","pt-BR"].contains(s) else {throw ProtoError.failure(msg("error.invalidLanguage"))}
 case "quality": guard let s=value as? String,["low","medium","high"].contains(s) else {throw ProtoError.failure(msg("ui.quality_must_be_low_medium_or_high"))}
 case "flash": guard let s=value as? String,["31","34"].contains(s) else {throw ProtoError.failure(msg("ui.invalid_flash_version"))}
 case "theme": guard let s=value as? String,["system","light","dark"].contains(s) else {throw ProtoError.failure(msg("ui.invalid_theme"))}
 case "region": guard let s=value as? String,["br","cn"].contains(s) else {throw ProtoError.failure(msg("ui.invalid_region"))}
 case "cnEntry": guard let s=value as? String,["qq","official"].contains(s) else {throw ProtoError.failure(msg("ui.invalid_cn_entry"))}
 case "autoClose","muted","localization","assistsEnabled","lobbyMotion","gameSpeed": guard let n=value as? NSNumber,CFGetTypeID(n)==CFBooleanGetTypeID() else {throw ProtoError.failure(msg("ui.invalid_switch_value"))}
 case "gameSpeedRate": guard let r=managementInteger(value),r>=1,r<=10 else {throw ProtoError.failure(msg("ui.invalid_switch_value"))}
 case "lobbyBackground","titleBarColor": guard value is NSNull || ((value as? String)?.range(of:"^#[0-9a-fA-F]{6}$",options:.regularExpression) != nil) else {throw ProtoError.failure(msg("ui.invalid_color"))}
 default: throw ProtoError.failure(msg("ui.setting_field_is_not_available"))
 }
}
func checkedName(_ payload:[String:Any]) throws -> (String,String) {
 let name=(payload["name"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
 let note=(payload["serverNote"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
 guard !name.isEmpty,name.count<=40,note.count<=40 else {throw ProtoError.failure(msg("ui.name_must_be_1_40_characters_note"))};return(name,note)
}
final class CoreVault {
 let service:String;let key:SymmetricKey
 private struct SavePrompt {
  let origin:String, user:String, version:String?, expires:Int
 }
 private var prompts=[String:SavePrompt]()
 init(_ root:String,_ secret:String){service="cn.youye.naruto-os.test.native-core.credentials.\(URL(fileURLWithPath:root).lastPathComponent)";key=SymmetricKey(data:Data(secret.utf8))}
 var query:[String:Any]{[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,kSecAttrAccount as String:"vault-v1"]}
 func read() throws -> [[String:Any]] {
  var q=query;q[kSecReturnData as String]=true;q[kSecMatchLimit as String]=kSecMatchLimitOne;var item:CFTypeRef?
  // Only the isolated screenshot Core is prohibited from asking for authentication.
  let env=ProcessInfo.processInfo.environment
  if env["NARUTO_C_FIXTURE"]=="1",env["NARUTO_C_PACKAGED"]==nil,
     env["NARUTO_C_MATRIX_NO_PROMPT"]=="1",env["NARUTO_C_ELECTRON"]=="/usr/bin/true",
     let root=env["NARUTO_C_ROOT"],let project=env["NARUTO_C_PROJECT"],
     root.hasPrefix(project+"/.test-artifacts/native-core-launcher-") {
   q[kSecUseAuthenticationUI as String]=kSecUseAuthenticationUIFail
  }
  let status=SecItemCopyMatching(q as CFDictionary,&item);if status==errSecItemNotFound{return []}
  guard status==errSecSuccess,let data=item as? Data,let records=try JSONSerialization.jsonObject(with:data) as? [[String:Any]],records.allSatisfy({$0["id"] is String && $0["origin"] is String && $0["username"] is String && $0["password"] is String}) else {throw ProtoError.failure(msg("ui.password_vault_could_not_be_read_original"))};return records
 }
 func write(_ records:[[String:Any]]) throws {
  let data=try json(records);var status=SecItemUpdate(query as CFDictionary,[kSecValueData as String:data] as CFDictionary)
  if status==errSecItemNotFound {var q=query;q[kSecValueData as String]=data;q[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly;status=SecItemAdd(q as CFDictionary,nil)}
  guard status==errSecSuccess else {throw ProtoError.failure(msg("ui.password_could_not_be_saved_to_keychain"))}
  // An absent record can be created and then deleted before a confirmation
  // arrives. Invalidate its original proof on the first successful change.
  prompts=prompts.filter { _, prompt in
   let current=records.first{$0["origin"] as? String==prompt.origin && $0["username"] as? String==prompt.user}
   return current.map(version) == prompt.version
  }
 }
 // Preserve the same subsecond precision used to compare imported updates.
 func updateTimestamp() -> String {
  let formatter=ISO8601DateFormatter()
  formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
  return formatter.string(from:Date())
 }
 func importedDate(_ text:String) throws -> Date {
  let formatter=ISO8601DateFormatter();formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
  if let date=formatter.date(from:text){return date}
  formatter.formatOptions=[.withInternetDateTime]
  guard let date=formatter.date(from:text) else{throw ProtoError.failure(msg("ui.invalid_password_update_time"))};return date
 }
 func mergedImport(_ incoming:[[String:Any]]) throws -> (records:[[String:Any]],changed:Int) {
  var records=try read();var changed=0
  for item in incoming {
   guard let id=item["id"] as? String,!id.isEmpty,let origin=item["origin"] as? String,credentialStorageOrigin(origin),let user=item["username"] as? String,!user.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,user.count<=320,let password=item["password"] as? String,!password.isEmpty,password.count<=4096,let updated=item["updatedAt"] as? String else{throw ProtoError.failure(msg("ui.invalid_legacy_password_data_format"))}
   let sourceDate=try importedDate(updated)
   var record=item;record["username"]=user.trimmingCharacters(in:.whitespacesAndNewlines)
   if let i=records.firstIndex(where:{$0["origin"] as? String==origin && $0["username"] as? String==record["username"] as? String}) {
    if records[i]["password"] as? String==password {continue}
    let currentDate=try importedDate(records[i]["updatedAt"] as? String ?? "")
    guard sourceDate>currentDate else{continue}
    record["id"]=records[i]["id"];records[i]=record;changed+=1
   }else{
    if records.contains(where:{$0["id"] as? String==id}){record["id"]=UUID().uuidString}
    records.append(record);changed+=1
   }
  }
  return (records,changed)
 }
 func version(_ record:[String:Any])->String {HMAC<SHA256>.authenticationCode(for:(try? json(record)) ?? Data(),using:key).map{String(format:"%02x",$0)}.joined()}
 func metadata(_ record:[String:Any])->[String:Any]{var value=record;value.removeValue(forKey:"password");value["version"]=version(record);return value}
 // A game prompt names the exact record (or its absence) and proposed
 // change. Reusing a prompt for a different task, account or value fails.
 private func gameSave(_ command:String, _ payload:[String:Any], origin:String, user:String,
                       password:String, record:[String:Any]?) throws -> [String:Any]? {
  guard let operation=payload["operationId"] as? String,!operation.isEmpty,
        trustedCredentialOrigin(origin),payload["siteId"] == nil,payload["id"] == nil else {
   throw ProtoError.failure(msg("ui.invalid_save_task"))
  }
  let now=Int(Date().timeIntervalSince1970*1000)
  prompts=prompts.filter{$0.value.expires>now}
  func binding(_ condition:[String:Any]) -> String {
   version(["command":"credentials.stageSave","operationId":operation,"origin":origin,
            "username":user,"password":password,"condition":condition])
  }
  let same=record?["password"] as? String == password
  if command=="credentials.needsSave" {
   var expected:[String:Any]=["expires":now+60_000,"nonce":UUID().uuidString]
   if let record=record {
    expected["id"]=record["id"];expected["version"]=version(record)
   } else {
    expected["absent"]=true
   }
   let proof=binding(expected)
   expected["binding"]=proof
   if !same {prompts[proof]=SavePrompt(origin:origin,user:user,version:record.map(version),expires:now+60_000)}
   return ["needed":!same,"update":record != nil,"expected":expected]
  }
  guard var expected=payload["expected"] as? [String:Any],
        let expires=expected["expires"] as? Int,expires>now,
        let proof=expected.removeValue(forKey:"binding") as? String,proof==binding(expected)
  else {return ["status":"stale"]}
  // A lost save reply may be retried while the original proof is still valid.
  if same {return ["status":"unchanged"]}
  guard prompts[proof] != nil else {return ["status":"stale"]}
  if let record=record {
   guard expected["id"] as? String == record["id"] as? String,
         expected["version"] as? String == version(record) else {return ["status":"stale"]}
  } else if expected["absent"] as? Bool != true {return ["status":"stale"]}
  return nil
 }
 func manage(_ command:String,_ payload:[String:Any]) throws -> [String:Any] {
  var records=try read()
  if command=="credentials.metadata"{return ["records":records.map(metadata)]}
  if command=="credentials.reveal" {guard let r=records.first(where:{$0["id"] as? String==payload["id"] as? String}) else {throw ProtoError.failure(msg("ui.record_no_longer_exists"))};return ["password":r["password"]!]}
  if command=="credentials.remove" {
   guard let i=records.firstIndex(where:{$0["id"] as? String==payload["id"] as? String}) else {return [:]}
   records.remove(at:i);try write(records);return [:]
  }
  let origin:String
  if let site=payload["siteId"] as? String {guard ["br","cn"].contains(site) else {throw ProtoError.failure(msg("ui.invalid_site"))};origin=site=="br" ? "https://naruto.narutowebgame.com":"https://huoying.qq.com"}
  else {guard let s=payload["origin"] as? String,credentialStorageOrigin(s) else {throw ProtoError.failure(msg("ui.invalid_site"))};origin=s}
  let user=(payload["username"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines);let password=payload["password"] as? String ?? ""
  guard !user.isEmpty,user.count<=320,!password.isEmpty,password.count<=4096 else {throw ProtoError.failure(msg("ui.invalid_username_or_password"))}
  let index=records.firstIndex{r in if let id=payload["id"] as? String{return r["id"] as? String==id && r["origin"] as? String==origin};return r["origin"] as? String==origin && r["username"] as? String==user}
  if command=="credentials.needsSave" || command=="credentials.stageSave" {
   if let result=try gameSave(command,payload,origin:origin,user:user,password:password,record:index.map({records[$0]})) {
    return result
   }
  } else if index==nil && payload["expected"] != nil {return ["status":"stale"]}
  if index==nil && command=="credentials.edit" {throw ProtoError.failure(msg("ui.record_was_deleted_reopen_the_password_list"))}
  let currentID=index.flatMap{records[$0]["id"] as? String}
  guard !records.contains(where:{$0["origin"] as? String==origin && $0["username"] as? String==user && $0["id"] as? String != currentID}) else{throw ProtoError.failure(msg("ui.this_site_already_has_an_account_with"))}

  if let i=index {
   if command=="credentials.edit" {
    guard let expected=payload["expectedVersion"] as? String,expected==version(records[i]) else {throw ProtoError.failure(msg("ui.password_record_changed_reopen_it_before_saving"))}
   }
   if records[i]["username"] as? String==user && records[i]["password"] as? String==password {return ["status":"unchanged"]}
   if command=="credentials.addManual" {
    guard let expected=payload["expected"] as? [String:Any],expected["id"] as? String==records[i]["id"] as? String,expected["version"] as? String==version(records[i]) else {return ["status":"confirm-update","id":records[i]["id"]!,"version":version(records[i])]}
   }
   records[i]["username"]=user;records[i]["password"]=password;records[i]["updatedAt"]=updateTimestamp()
  }else {records.append(["id":UUID().uuidString,"origin":origin,"username":user,"password":password,"updatedAt":updateTimestamp()])}
  try write(records);return ["status":"saved"]
 }
}

func trustedCredentialOrigin(_ origin:String)->Bool {
 guard let url=URLComponents(string:origin),url.scheme=="https",url.user==nil,url.password==nil,url.path.isEmpty,url.query==nil,url.fragment==nil,let host=url.host else{return false}
 return ["naruto.narutowebgame.com","naruto.oasgames.com","passport.oasgames.com","passport.narutowebgame.com"].contains(host) || host.range(of:#"^(?:s[0-9]+-naruto(?:pt|br)?|naruto-(?:pt|br)(?:-s?[0-9]+)?)\.oasgames\.com$"#,options:.regularExpression) != nil
}

func credentialStorageOrigin(_ origin:String)->Bool {
 trustedCredentialOrigin(origin) || origin=="https://huoying.qq.com"
}
