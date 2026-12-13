"""Compile the shared daily assistant and attach it to the verified HUD activity bar."""
import argparse
import hashlib
import json
import lzma
from pathlib import Path
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from urllib.parse import urlsplit

from naruto_swf import decode_game_swf
from assist_publish import load_prebuilt_module, publish_modules, swf_path
from patch_provenance import PatchBuild, bundled, inputs, toolchain

ROOT = Path(__file__).resolve().parent.parent
SPEC = ROOT / 'flash-patches/cn-daily-wanted.json'
SOURCE = ROOT / 'flash-patches/cn-daily-wanted'
ARTIFACTS = ROOT / '.test-artifacts'
TOOLS = ARTIFACTS / 'battle-memory-analysis/tools'
FLEX_TOOLS = ARTIFACTS / 'pure-timer-speed-probe/toolchain'
HUD_CLASS = 'com.tencent.morefun.naruto.plugin.hud.view.functionBar.FunctionBarView'
BR_HUD_HOST = 'cdnnaruto-pt.oasgames.com'
CN_HUD_HOST = 'res.huoying.qq.com'


def validate_br_hud_target(build, url):
    parsed = urlsplit(url)
    expected_path = f'/{build}/flash/hud/HudPlugin.swf'
    if (not re.fullmatch(r'PT_NarutoAlpha[0-9]+\.[0-9]+Build[0-9]+', build)
            or parsed.scheme != 'https' or parsed.hostname != BR_HUD_HOST or parsed.port
            or parsed.path != expected_path or parsed.query or parsed.fragment or parsed.username or parsed.password):
        raise ValueError('新巴服 HUD 必须提供与构建版本一致的官方实际请求 URL')


def validate_cn_hud_target(build, url):
    parsed = urlsplit(url)
    expected_path = f'/{build}/flash/hud/HudPlugin.swf'
    if (not re.fullmatch(r'NarutoBeta[0-9]+\.[0-9]+Build[0-9]+', build)
            or parsed.scheme != 'https' or parsed.hostname != CN_HUD_HOST or parsed.port
            or parsed.path != expected_path or parsed.query or parsed.fragment or parsed.username or parsed.password):
        raise ValueError('新国服 HUD 必须提供与构建版本一致的官方实际请求 URL')


def ffdec(*args):
    java = TOOLS / 'jre/jdk-21.0.13+9-jre/Contents/Home/bin/java'
    subprocess.run([java, '-Djava.awt.headless=true', '-jar', TOOLS / 'ffdec/ffdec.jar', *args], check=True)


def ffdec_swf(data):
    # FFDec does not accept the BR ZWS wrapper's modified LZMA header. Keep the
    # original decoded bytes for version hashing, but hand FFDec a plain FWS body.
    if data[:3] != b'ZWS':
        return data
    expected = int.from_bytes(data[4:8], 'little') - 8
    if expected < 0 or len(data) < 17:
        raise ValueError('Invalid ZWS HUD')
    stream = data[12:17] + expected.to_bytes(8, 'little') + data[17:]
    body = lzma.decompress(stream, format=lzma.FORMAT_ALONE)
    if len(body) != expected:
        raise ValueError('ZWS HUD decompressed length mismatch')
    return b'FWS' + data[3:8] + body


def compile_assistant(work):
    # Only link the assistant's own ActionScript. Flash supplies playerglobal at runtime.
    library = work / 'assistant.swc'
    subprocess.run([
        FLEX_TOOLS / 'java/jdk8u504-b01/Contents/Home/bin/java', '-jar', FLEX_TOOLS / 'flex/lib/compc.jar',
        '-load-config=', '-target-player=11.2', '-swf-version=13', '-debug=false',
        '-external-library-path=' + str(FLEX_TOOLS / 'playerglobal/32.0/playerglobal.swc'),
        '-source-path=' + str(SOURCE), '-include-classes=narutoos.daily.DailyAssistant',
        '-output=' + str(library),
    ], check=True, cwd=FLEX_TOOLS / 'flex/frameworks')
    with zipfile.ZipFile(library) as swc:
        (work / 'assistant.swf').write_bytes(swc.read('library.swf'))
    ffdec('-swf2xml', work / 'assistant.swf', work / 'assistant.xml')
    tags = [tag for tag in ET.parse(work / 'assistant.xml').findall('./tags/item[@type="DoABC2Tag"]')
            if tag.get('name', '').startswith('narutoos/daily/')]
    required = {
        'DailyAssistant', 'DailyEntryPortrait', 'DailyQueue', 'IDailyTask', 'DailyActivity', 'DailyTrace', 'DailyTaskFactory', 'NativeFightResult',
        'NativeAutoBattle', 'NativePlayerVisibility', 'NativeAutoMode', 'GrocerySettings', 'GroceryTask', 'GroceryCatalog', 'NativeGrocery',
        'QuizBox', 'QuizWait', 'NativeReturnHome', 'CnWantedRun', 'BrWantedRun', 'WantedNative',
        'ExpeditionRun', 'ExpeditionMap', 'ExpeditionResetLabel', 'ExpeditionBattle',
        'CnQuizRun', 'BrQuizRun', 'CnStrongRun', 'BrStrongRun',
        'TeamDungeonPanel', 'TeamDungeonProgress', 'TeamDungeonRun',
        'CnEscortTask', 'BrEscortTask', 'EscortEntry', 'EscortDeliveryNpc', 'EscortNativePanel', 'EscortTransit', 'EscortRewardPopup',
        'DailyRegion', 'InfiniteIllusionSweep', 'NativeInfiniteIllusion',
    }
    compiled = {tag.get('name').rsplit('/', 1)[-1] for tag in tags}
    if missing := required - compiled:
        raise ValueError('Missing daily assistant classes: ' + ', '.join(sorted(missing)))
    return tags


def u30(number):
    result = bytearray()
    while number >= 128:
        result.append((number & 127) | 128)
        number >>= 7
    result.append(number)
    return result


def qname(constants, package, local_name):
    strings = constants.find('constant_string')
    namespaces = constants.find('constant_namespace')
    names = constants.find('constant_multiname')

    def string_id(value):
        for index, item in enumerate(strings):
            if index and (item.text or '') == value:
                return index
        ET.SubElement(strings, 'item').text = value
        return len(strings) - 1

    def intern(pool, attributes):
        for index, item in enumerate(pool):
            if item.attrib == attributes:
                return index
        ET.SubElement(pool, 'item', attributes)
        return len(pool) - 1

    ns = intern(namespaces, dict(type='Namespace', kind='22', name_index=str(string_id(package))))
    return intern(names, dict(type='Multiname', kind='7', name_index=str(string_id(local_name)),
                              namespace_index=str(ns), namespace_set_index='0', qname_index='0'))


def validate_injection_method(name, code, local_count, exception_count):
    if code[-1:] != b'\x47' or exception_count:
        raise ValueError(f'HUD 结构变化：FunctionBarView.{name} 的返回或异常表已变化')
    if local_count < (12 if name == 'updateIcons' else 1):
        raise ValueError(f'HUD 结构变化：FunctionBarView.{name} 的局部变量布局已变化')
    if name == 'updateIcons' and (b'\x62\x0a' not in code or b'\x62\x0b' not in code):
        raise ValueError('HUD 结构变化：FunctionBarView.updateIcons 的空闲入口参数槽 10/11 已变化')


def patch_activity_bar(tags, assistant_tags, region):
    # The verified CN 11.17 and BR 9.39 HUD layouts both use locals 10 and 11
    # for the first free activity-bar slot in updateIcons.
    # Append before the final return so the original branches, listeners and layout stay intact.
    for tag in tags.findall('item[@type="DoABC2Tag"]'):
        abc = tag.find('abc')
        constants = abc.find('constants')
        names = constants.find('constant_multiname')
        strings = constants.find('constant_string')
        namespaces = constants.find('constant_namespace')

        def qualified_name(index):
            name = names[int(index)]
            namespace = namespaces[int(name.get('namespace_index'))]
            package = strings[int(namespace.get('name_index'))].text
            local = strings[int(name.get('name_index'))].text
            return (package + '.' if package else '') + local

        for owner in abc.find('instance_info'):
            if qualified_name(owner.get('name_index')) != HUD_CLASS:
                continue
            assistant = qname(constants, 'narutoos.daily', 'DailyAssistant')
            methods = {strings[int(names[int(trait.get('name_index'))].get('name_index'))].text:
                       trait.get('method_info') for trait in owner.findall('./instance_traits/traits/item[@method_info]')}
            required_methods = {'updateIcons', 'hideMenu'}
            missing = required_methods - methods.keys()
            if missing:
                raise ValueError('HUD 结构变化：FunctionBarView 缺少方法 ' + ', '.join(sorted(missing)))
            install = 'installBR' if region == 'br' else 'install'
            for native, call, args, count in [('updateIcons', install, bytes.fromhex('d0 62 0a 62 0b'), 3),
                                               ('hideMenu', 'hide', bytes.fromhex('d0'), 1)]:
                body = abc.find('bodies/item[@method_info="' + methods[native] + '"]')
                if body is None:
                    raise ValueError('HUD 结构变化：FunctionBarView.' + native + ' 缺少方法体')
                code = bytes.fromhex(body.get('codeBytes'))
                validate_injection_method(native, code, int(body.get('max_regs')), len(body.find('exceptions')))
                # getlex DailyAssistant, getlocal arguments, callpropvoid, returnvoid.
                suffix = b'\x60' + u30(assistant) + args + b'\x4f' + u30(qname(constants, '', call)) + u30(count)
                body.set('codeBytes', (code[:-1] + suffix + code[-1:]).hex())
                body.set('max_stack', str(max(int(body.get('max_stack')), count + 1)))
            insert_at = list(tags).index(tag)
            for index, helper in enumerate(assistant_tags):
                tags.insert(insert_at + index, helper)
            return
    raise ValueError('Activity bar class missing from HUD')


def attach_portrait(tags):
    # DefineBitsJPEG2 also accepts PNG. Allocate a fresh SWF dictionary entry.
    last_id = max((int(value) for tag in tags.iter('item') if tag.get('type', '').startswith('Define')
                   for key, value in tag.attrib.items() if key.lower().endswith('id')), default=0)
    portrait_id = str(last_id + 1)
    data = (SOURCE / 'narutoos/daily/daily-entry-portrait.png').read_bytes()
    symbol = tags.find('item[@type="SymbolClassTag"]')
    image = ET.Element('item', type='DefineBitsJPEG2Tag', characterID=portrait_id, imageData=data.hex())
    tags.insert(list(tags).index(symbol), image)
    ET.SubElement(symbol.find('tags'), 'item').text = portrait_id
    ET.SubElement(symbol.find('names'), 'item').text = 'narutoos.daily.DailyEntryPortrait'


def build_hud(work, base, output, helpers, region):
    (work / 'original.swf').write_bytes(ffdec_swf(base))
    xml = work / 'hud.xml'
    ffdec('-swf2xml', work / 'original.swf', xml)
    tree = ET.parse(xml)
    patch_activity_bar(tree.find('tags'), helpers, region)
    attach_portrait(tree.find('tags'))
    tree.write(xml, encoding='utf-8', xml_declaration=True)
    output.parent.mkdir(parents=True, exist_ok=True)
    ffdec('-xml2swf', xml, output)


def generated_spec_path(region_work, region):
    return region_work / f'{region}-daily-wanted.generated.json'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hud', type=Path, help='Original CN HudPlugin.swf')
    parser.add_argument('--cn-hud-target', nargs=3, action='append', metavar=('BUILD', 'URL', 'SWF'),
                        help='Generate a structurally compatible CN HUD target from an explicit build, actual URL, and original SWF; repeatable')
    parser.add_argument('--br-hud', type=Path, action='append', help='Original Brazil HudPlugin.swf (repeat for multiple builds)')
    parser.add_argument('--br-hud-target', nargs=3, action='append', metavar=('BUILD', 'URL', 'SWF'),
                        help='Generate a structurally compatible Brazil HUD target from an explicit build, actual URL, and original SWF; repeatable')
    parser.add_argument('--update-asset', action='store_true')
    args = parser.parse_args()
    builds = []
    if args.hud or args.cn_hud_target:
        builds.append(('cn', [args.hud] if args.hud else [], SPEC))
    if args.br_hud or args.br_hud_target:
        builds.append(('br', args.br_hud, ROOT / 'flash-patches/br-daily-wanted.json'))
    if not builds:
        parser.error('需至少提供 --hud、--cn-hud-target、--br-hud 或 --br-hud-target')
    with tempfile.TemporaryDirectory(prefix='daily-wanted-', dir=ARTIFACTS) as tmp:
        work = Path(tmp)
        evidence = PatchBuild(toolchain(TOOLS, FLEX_TOOLS))
        helpers = None
        compiled_digest = None
        prepared = []
        inventory_updates = {}
        for region, hud_files, spec_path in builds:
            spec_data = json.loads(spec_path.read_text())
            targets = list(spec_data['targets'])
            candidate_inputs = []
            candidate_targets = (args.br_hud_target or []) if region == 'br' else (args.cn_hud_target or [])
            for build, url, filename in candidate_targets:
                (validate_br_hud_target if region == 'br' else validate_cn_hud_target)(build, url)
                candidate_inputs.append((build, url, Path(filename).expanduser()))
            originals = {}
            for hud in (hud_files or []):
                base = decode_game_swf(hud.read_bytes())
                digest = hashlib.sha256(base).hexdigest()
                if not any(target['baseSha256'] == digest for target in targets):
                    raise ValueError(f'{region.upper()} HUD version mismatch: {hud.name}')
                originals[digest] = base
            for build, url, hud in candidate_inputs:
                base = decode_game_swf(hud.read_bytes())
                digest = hashlib.sha256(base).hexdigest()
                if any(item['build'] == build or item['url'] == url for item in targets):
                    raise ValueError(f'{region.upper()} HUD 构建版本或 URL 已登记：{build}')
                file = f'daily-wanted/HudPlugin.daily-wanted-{region}-{build.replace(".", "-")}.swf'
                targets.append({'region': region, 'build': build, 'url': url, 'file': file, 'baseSha256': digest})
                originals[digest] = base
            region_work = work / region
            region_work.mkdir()
            for target in targets:
                output = region_work / swf_path(target['file'])
                if target['region'] != region:
                    raise ValueError('日常补丁区服与清单不符')
                (validate_br_hud_target if region == 'br' else validate_cn_hud_target)(target['build'], target['url'])
                before = inputs(spec_data['id'], target)
                base = originals.get(target['baseSha256'])
                if base is None:
                    # An incremental build retains the verified bundled sibling target.
                    assets = ROOT / 'assets/assists'
                    manifest = json.loads((assets / 'manifest.json').read_text())
                    registered = next((entry for module in manifest['modules']
                                       if module['id'] == spec_data['id'] for entry in module['targets']
                                       if all(entry.get(k) == v for k, v in target.items())), None)
                    if registered is None:
                        raise ValueError(f"Missing original HUD for {target['build']}")
                    data = (assets / target['file']).read_bytes()
                    if hashlib.sha256(data).hexdigest() != registered['sha256']:
                        raise ValueError(f"Bundled HUD digest mismatch for {target['build']}")
                    output.parent.mkdir(parents=True, exist_ok=True)
                    output.write_bytes(data)
                else:
                    if helpers is None:
                        compiled_digest = before['sourceSha256']
                        helpers = compile_assistant(work)
                    if before['sourceSha256'] != compiled_digest:
                        raise ValueError('公共源码在日常编译期间变化，需重建')
                    target_work = region_work / target['build']
                    target_work.mkdir()
                    build_hud(target_work, base, output, helpers, region)
                evidence.add(spec_data['id'], target, before, base, output.read_bytes())
            register_spec = spec_path
            if candidate_inputs:
                spec_data['targets'] = targets
                generated_spec = generated_spec_path(region_work, region)
                generated_spec.write_text(json.dumps(spec_data, indent=2) + '\n', encoding='utf-8')
                register_spec = generated_spec
                if args.update_asset:
                    inventory_updates[spec_path] = spec_data
            prepared.append(load_prebuilt_module(register_spec, region_work))
        destinations = [ARTIFACTS / 'assists']
        if args.update_asset:
            destinations.append(ROOT / 'assets/assists')
        publish_modules(prepared, destinations)
        for spec_path, spec_data in inventory_updates.items():
            staged = spec_path.with_suffix('.json.tmp')
            staged.write_text(json.dumps(spec_data, indent=2) + '\n', encoding='utf-8')
            staged.replace(spec_path)
        evidence.publish(ARTIFACTS / 'provenance')
        if args.update_asset:
            evidence.publish(bundled())


if __name__ == '__main__':
    main()
