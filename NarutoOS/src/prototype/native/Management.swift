import Foundation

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
