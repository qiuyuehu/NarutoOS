"""Build and update the bundled assist pack from explicit patch inventories."""
import argparse
from contextlib import ExitStack
import fcntl
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit

from naruto_swf import decode_game_swf

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / '.test-artifacts/battle-memory-analysis/tools'
MANIFEST_ID = 'naruto-assists-v1'
BR_DAMO_SPEC = 'damo-assist-br.json'
BR_ACTIVITY_SPEC = 'activity-assist-br-9.43.json'
ACTIVITY_PACKAGE = 'com.tencent.morefun.naruto.plugin.operatingActivity'
ACTIVITY_PLUGIN_CLASS = f'{ACTIVITY_PACKAGE}.OperatingActivityPlugin'
BR_DAMO_URL = re.compile(
    r'https://cdnnaruto-pt\.oasgames\.com/(PT_NarutoAlpha[0-9]+\.[0-9]+Build[0-9]+)/'
    r'flash/operatingActivity/OperatingActivityPlugin\.swf(?:\?[^#\s]*)?'
)


def br_damo_build(url):
    match = BR_DAMO_URL.fullmatch(url)
    if not match or len(match[1]) > 64:
        raise SystemExit('巴服达摩 URL 必须是官方 CDN 的 OperatingActivityPlugin.swf 实际请求地址')
    return match[1]


def script_hash(path):
    # FFDec writes platform-dependent line endings.
    return hashlib.sha256(path.read_text(encoding='utf-8').encode('utf-8')).hexdigest()


def export_scripts(ffdec, swf, classes, directory):
    result = subprocess.run([
        *ffdec, '-config', 'decompile=true,autoDeobfuscate=false', '-onerror', 'abort',
        '-format', 'script:as', '-selectclass', ','.join(classes), '-export', 'script',
        str(directory), str(swf),
    ], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    directory.mkdir(parents=True, exist_ok=True)
    log = directory / 'export.log'
    log.write_text(result.stdout, encoding='utf-8')
    if result.returncode or 'Export finished' not in result.stdout or 'FAIL' in result.stdout:
        raise SystemExit(f'FFDec 导出失败（{", ".join(classes)}），见 {log}')
    scripts = {}
    for name in classes:
        source = directory / 'scripts' / (name.replace('.', '/') + '.as')
        if source.is_file():
            scripts[name] = source
    return scripts


def verify_br_damo(ffdec, original, spec, report):
    compatibility = spec['compatibility']
    version = compatibility['ffdecVersion']
    info = subprocess.run([*ffdec, '-help', '-selectclass'], check=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if not re.search(rf'^JPEXS Free Flash Decompiler v\.{re.escape(version)}\s*$',
                     info.stdout, re.MULTILINE):
        raise SystemExit(f'巴服达摩兼容检查需要 FFDec {version}')

    targets = [Path(file).with_suffix('').as_posix().replace('/', '.') for file in spec['files']]
    dependencies = compatibility['dependencies']
    classes = [*targets, *dependencies]
    scripts = export_scripts(ffdec, original, [*classes, ACTIVITY_PLUGIN_CLASS], report)
    actual = {name: script_hash(scripts[name]) for name in classes if name in scripts}
    candidate = {'build': spec['version'], 'sha256': actual}
    (report / 'candidate.json').write_text(json.dumps(candidate, indent=2) + '\n', encoding='utf-8')
    missing = [name for name in classes if name not in actual]
    if missing:
        raise SystemExit(f'巴服达摩缺少目标类或依赖：{", ".join(missing)}，见 {report}')
    dispatcher = scripts.get(ACTIVITY_PLUGIN_CLASS)
    if not dispatcher or not re.search(
        r'^\s*case 800180:\s*content = new YuanDanJiView\(\);\s*break;',
        dispatcher.read_text(encoding='utf-8'), re.MULTILINE
    ):
        raise SystemExit(f'巴服达摩活动入口 800180 → YuanDanJiView 已变更或缺失，见 {report}')

    differences = []
    for baseline in compatibility['baselines']:
        expected = baseline['sha256']
        changed = [name for name in classes if expected.get(name) != actual[name]]
        if not changed:
            print(f"巴服达摩兼容基准：{baseline['build']}，导出记录：{report}")
            return {name: actual[name] for name in targets}
        differences.append(f"{baseline['build']}：{', '.join(changed)}")
    raise SystemExit(f'巴服达摩兼容摘要不匹配（{"；".join(differences)}），见 {report}')


def stage_br_training(ffdec, original, spec, damo_sources, work, report):
    inventory = json.loads((ROOT / 'flash-patches/activity-assist.json').read_text(encoding='utf-8'))
    training = next(patch for patch in inventory['patches'] if patch['id'] == 'ninjutsu-train')
    target_classes = {Path(file).with_suffix('').as_posix().replace('/', '.') for file in training['files']}
    expected = {f'{ACTIVITY_PACKAGE}.activitys.{name}': digest for name, digest in spec['trainingSha256'].items()}
    constants_class = f'{ACTIVITY_PACKAGE}.Const'
    scripts = export_scripts(ffdec, original, [ACTIVITY_PLUGIN_CLASS, constants_class, *expected], report)
    if ACTIVITY_PLUGIN_CLASS not in scripts or constants_class not in scripts:
        raise SystemExit(f'巴服忍术训练缺少分发类或活动常量，见 {report}')
    dispatcher = scripts[ACTIVITY_PLUGIN_CLASS].read_text(encoding='utf-8')
    constants = scripts[constants_class].read_text(encoding='utf-8')
    for key, activity_type, view in [('NINJUTSU_TRAIN', 800223, 'NinjutsuTrainView'),
                                    ('NINJUTSU_TRAIN2', 800264, 'NinjutsuTrainView2')]:
        if (not re.search(rf'\bconst {key}\s*:\s*uint\s*=\s*{activity_type}\s*;', constants) or
                not re.search(rf'^\s*case Const\.{key}:\s*content = new {view}\(\);\s*break;', dispatcher, re.MULTILINE)):
            raise SystemExit(f'巴服忍术训练活动入口 {activity_type} → {view} 已变更或缺失，见 {report}')
    changed = [name for name, digest in expected.items() if name not in scripts or script_hash(scripts[name]) != digest]
    if changed or not target_classes.issubset(expected):
        raise SystemExit(f'巴服忍术训练兼容摘要不匹配：{", ".join(changed or sorted(target_classes - expected.keys()))}，见 {report}')

    sources = work / 'combined-scripts'
    shutil.copytree(damo_sources, sources)
    training_sources = ROOT / 'flash-patches' / training['directory']
    for file in training['files']:
        target = sources / file
        if target.exists():
            raise SystemExit(f'活动补丁的目标类重复（{file}）')
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(training_sources / file, target)
    return sources, {name: expected[name] for name in sorted(target_classes)}


def make_target(region, build, url, file, base_sha256, data):
    resource_url = urlsplit(url)
    if region not in ('cn', 'br') or not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', build):
        raise SystemExit(f'辅助资源区服或构建标识无效（{file}）')
    if resource_url.scheme not in ('http', 'https') or not resource_url.hostname or resource_url.username is not None:
        raise SystemExit(f'辅助资源 URL 无效（{file}）')
    if not re.fullmatch(r'[a-f0-9]{64}', base_sha256):
        raise SystemExit(f'基准 SWF 摘要无效（{file}）')
    if len(data) < 8 or data[:3] not in (b'FWS', b'CWS', b'ZWS') or data[3] == 0:
        raise SystemExit(f'输出不是标准 SWF（{file}）')
    return {
        'region': region,
        'build': build,
        'url': url,
        'file': file,
        'sha256': hashlib.sha256(data).hexdigest(),
        'baseSha256': base_sha256,
        'contentType': 'application/x-shockwave-flash',
    }


def swf_path(file):
    relative = Path(file)
    if relative.is_absolute() or '..' in relative.parts or relative.suffix != '.swf' or relative.as_posix() != file:
        raise SystemExit(f'辅助资源路径无效（{file}）')
    return relative


def build_patches(inputs, br_damo_url=None, probe_activity=False):
    selected = []
    for spec_file, base_path in inputs:
        if base_path is None:
            continue
        spec = json.loads((ROOT / 'flash-patches' / spec_file).read_text(encoding='utf-8'))
        region = spec['region']
        base = decode_game_swf(base_path.expanduser().read_bytes())
        base_sha256 = hashlib.sha256(base).hexdigest()
        weekly = spec_file == BR_DAMO_SPEC and br_damo_url is not None
        activity = None
        if weekly:
            build = br_damo_build(br_damo_url)
            combined = json.loads((ROOT / 'flash-patches' / BR_ACTIVITY_SPEC).read_text(encoding='utf-8'))
            if build == combined['version'] and base_sha256 != combined['baseSha256']:
                raise SystemExit(f'巴服组合活动插件原版摘要不匹配（{build}）')
            if build == combined['version'] or probe_activity:
                activity = combined
            spec.update(version=build, resourceURL=br_damo_url, baseSha256=base_sha256)
        elif base_sha256 != spec['baseSha256']:
            raise SystemExit(f'基准 SWF 摘要不匹配（{region}）；拒绝对未知版本应用补丁')
        patch_directory = ROOT / 'flash-patches' / spec['patchDirectory']
        expected = set(spec['files'])
        actual = {p.relative_to(patch_directory).as_posix() for p in patch_directory.rglob('*.as')}
        if expected != actual:
            raise SystemExit(f'补丁源码清单不匹配（{region}）')
        selected.append((spec, base, patch_directory, weekly, activity))

    java = TOOLS / 'jre/jdk-21.0.13+9-jre/Contents/Home/bin/java'
    jar = TOOLS / 'ffdec/ffdec.jar'
    if not java.is_file() or not jar.is_file():
        raise SystemExit(f'FFDec 工具未准备好：{TOOLS}')
    modules = []
    for spec, base, patch_directory, weekly, activity in selected:
        output_dir = ROOT / f".test-artifacts/assists-build-{spec['version']}"
        output_dir.mkdir(parents=True, exist_ok=True)
        # A fresh staging directory prevents old or unrelated sources entering a build.
        with tempfile.TemporaryDirectory(prefix='build-', dir=output_dir) as temporary:
            work = Path(temporary)
            original = work / 'original.swf'
            original.write_bytes(base)
            file = spec['outputFile']
            output = work / Path(file).name
            ffdec = [str(java), '-Djava.awt.headless=true', '-Duser.home=' + str(work), '-jar', str(jar)]
            if weekly:
                report = Path(tempfile.mkdtemp(prefix='compatibility-', dir=output_dir))
                originals = verify_br_damo(ffdec, original, spec, report)
            if activity:
                patch_directory, training = stage_br_training(ffdec, original, activity, patch_directory, work, report / 'training')
                originals.update(training)
            result = subprocess.run([*ffdec, '-onerror', 'abort', '-importScript', str(original), str(output), str(patch_directory)],
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            (report if weekly else output_dir).joinpath('compile.log').write_text(result.stdout, encoding='utf-8')
            print(result.stdout[-2000:])
            if result.returncode or not output.is_file():
                raise SystemExit(result.returncode or 'FFDec 未生成输出 SWF')
            if weekly:
                patched = export_scripts(ffdec, output, originals, report / 'patched')
                unchanged = [name for name, digest in originals.items()
                             if name not in patched or script_hash(patched[name]) == digest]
                if unchanged:
                    raise SystemExit(f'FFDec 未替换活动辅助目标类：{", ".join(unchanged)}，见 {report}')
            data = output.read_bytes()
            if weekly:
                file = f"damo/br/{spec['version']}/{hashlib.sha256(data).hexdigest()}.swf"
        target = make_target(spec['region'], spec['version'], spec['resourceURL'], file, spec['baseSha256'], data)
        module = {'id': spec['id'], 'nameKey': spec['nameKey'], 'targets': [target]}
        modules.append((module, {file: data}))
    return modules


def load_prebuilt_module(spec_path, source):
    spec = json.loads(spec_path.read_text(encoding='utf-8'))
    module_id = spec['id']
    name_key = spec['nameKey']
    if not module_id or not re.fullmatch(r'ui\.[A-Za-z0-9_.]+', name_key):
        raise SystemExit(f'辅助模块标识或名称键无效（{spec_path}）')
    if not isinstance(spec['targets'], list) or not spec['targets']:
        raise SystemExit(f'辅助模块没有已登记目标（{module_id}）')

    targets = []
    resources = {}
    for entry in spec['targets']:
        file = entry['file']
        relative = swf_path(file)
        if file in resources:
            raise SystemExit(f'辅助资源路径重复（{file}）')
        data = (source / relative).read_bytes()
        targets.append(make_target(entry['region'], entry['build'], entry['url'], file, entry['baseSha256'], data))
        resources[file] = data
    return {'id': module_id, 'nameKey': name_key, 'targets': targets}, resources


def staged_manifest(destination, updates, resources, merge_targets):
    path = destination / 'manifest.json'
    if path.exists():
        manifest = json.loads(path.read_text(encoding='utf-8'))
        if manifest.get('id') != MANIFEST_ID or manifest.get('version') != 1 or not isinstance(manifest.get('modules'), list):
            raise SystemExit(f'辅助清单版本不匹配（{path}）')
    else:
        manifest = {'id': MANIFEST_ID, 'version': 1, 'modules': []}
    existing = {module['id']: module for module in manifest['modules']}
    if len(existing) != len(manifest['modules']):
        raise SystemExit(f'辅助清单存在重复模块（{path}）')
    for module_id, module in updates.items():
        if module_id in merge_targets and module_id in existing:
            # The client matches origin and path, including when the query string changes.
            def identity(target):
                return urlsplit(target['url'])._replace(query='', fragment='').geturl()

            merged = {identity(target): target for target in existing[module_id]['targets']}
            for target in module['targets']:
                key = identity(target)
                previous = merged.get(key)
                if previous and previous['baseSha256'] != target['baseSha256']:
                    raise SystemExit(f'该资源 URL 已登记其他原版摘要（{key}）')
                merged[key] = target
            for target in merged.values():
                if target['file'] in resources:
                    continue
                path = destination / swf_path(target['file'])
                if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != target['sha256']:
                    raise SystemExit(f'保留的辅助资源缺失或摘要不匹配（{path}）')
            module = {**module, 'targets': list(merged.values())}
        existing[module_id] = module
    for module in existing.values():
        for target in module['targets']:
            file = target['file']
            if file in resources and resources[file] != target['sha256']:
                raise SystemExit(f'辅助资源与现有模块冲突（{file}）')
    manifest['modules'] = list(existing.values())
    return json.dumps(manifest, ensure_ascii=False, indent=2) + '\n'


def publish_modules(prepared, destinations, merge_targets=()):
    modules = {}
    resources = {}
    hashes = {}
    for module, files in prepared:
        module_id = module['id']
        if module_id in modules:
            raise SystemExit(f'本次构建重复登记辅助模块（{module_id}）')
        modules[module_id] = module
        for target in module['targets']:
            file = target['file']
            if file in resources:
                raise SystemExit(f'本次构建重复登记辅助资源（{file}）')
            resources[file] = files[file]
            hashes[file] = target['sha256']

    lock_path = ROOT / '.test-artifacts/assists-build.lock'
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open('a') as lock, ExitStack() as stack:
        fcntl.flock(lock, fcntl.LOCK_EX)
        staged = []
        for destination in destinations:
            source = destination
            bundled = ROOT / 'assets/assists'
            if (merge_targets and destination != bundled and not (destination / 'manifest.json').exists()
                    and (bundled / 'manifest.json').is_file()):
                # The client chooses the dev pack as a whole once its manifest exists.
                source = bundled
            manifest = staged_manifest(source, modules, hashes, merge_targets)
            files = resources.copy()
            if source != destination:
                for module in json.loads(manifest)['modules']:
                    for target in module['targets']:
                        file = target['file']
                        if file in files:
                            continue
                        data = (source / swf_path(file)).read_bytes()
                        if hashlib.sha256(data).hexdigest() != target['sha256']:
                            raise SystemExit(f'内置辅助资源摘要不匹配（{file}）')
                        files[file] = data
            destination.mkdir(parents=True, exist_ok=True)
            work = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='publish-', dir=destination)))
            for file, data in files.items():
                (destination / file).parent.mkdir(parents=True, exist_ok=True)
                if (destination / file).is_dir():
                    raise SystemExit(f'辅助资源输出路径指向目录（{destination / file}）')
                (work / file).parent.mkdir(parents=True, exist_ok=True)
                (work / file).write_bytes(data)
            (work / 'manifest.json').write_text(manifest, encoding='utf-8')
            staged.append((work, destination, files))

        for work, destination, files in staged:
            for file in files:
                (work / file).replace(destination / file)
            (work / 'manifest.json').replace(destination / 'manifest.json')

    for file, sha256 in hashes.items():
        print(f'辅助资源: {destinations[0] / file}')
        print(f'SHA256: {sha256}')


def main():
    parser = argparse.ArgumentParser(description='生成随应用提供的辅助脚本资源包')
    parser.add_argument('--base-swf', type=Path, help='国服原版 HuntLifePlugin.swf，允许游戏包装格式')
    parser.add_argument('--br-base-swf', type=Path, help='巴西服原版 HuntLifePlugin.swf，允许游戏包装格式')
    parser.add_argument('--cn-damo-base-swf', type=Path, help='国服周末达摩所在的原版活动插件')
    parser.add_argument('--br-damo-base-swf', type=Path, help='巴服元旦祭达摩所在的原版活动插件（9.41Build300）')
    parser.add_argument('--br-damo-resource-url', help='与 --br-damo-base-swf 一起使用，按巴服实际活动资源 URL 检查周更兼容性')
    parser.add_argument('--probe-br-activity', action='store_true', help='离线验证巴服周更合包，输出到独立目录')
    parser.add_argument('--prebuilt-module', nargs=2, action='append', type=Path, metavar=('SPEC', 'SWF_DIR'),
                        default=[], help='登记完整模块规格 JSON 与预构建 SWF 所在目录，可重复提供')
    parser.add_argument('--update-asset', action='store_true', help='更新项目内置资源；不会打包应用')
    args = parser.parse_args()
    if args.br_damo_resource_url is not None and args.br_damo_base_swf is None:
        parser.error('--br-damo-resource-url 需要 --br-damo-base-swf')
    if args.probe_br_activity and (not args.br_damo_resource_url or args.update_asset or
                                  any((args.base_swf, args.br_base_swf, args.cn_damo_base_swf, args.prebuilt_module))):
        parser.error('--probe-br-activity 需要且只接受巴服活动原件及 URL')
    inputs = [('huntlife-assist.json', args.base_swf), ('huntlife-assist-br.json', args.br_base_swf),
              ('damo-assist-cn.json', args.cn_damo_base_swf), (BR_DAMO_SPEC, args.br_damo_base_swf)]
    has_patches = any(base for _, base in inputs)
    if not (has_patches or args.prebuilt_module):
        parser.error('需提供基准 SWF 或预构建模块')
    prepared = [load_prebuilt_module(spec.expanduser(), source.expanduser()) for spec, source in args.prebuilt_module]
    if has_patches:
        prepared.extend(build_patches(inputs, args.br_damo_resource_url, args.probe_br_activity))
    destinations = [ROOT / '.test-artifacts/assists']
    if args.probe_br_activity:
        destinations = [Path(tempfile.mkdtemp(prefix='br-activity-weekly-probe-', dir=ROOT / '.test-artifacts'))]
    elif args.update_asset:
        destinations.append(ROOT / 'assets/assists')
    merge_targets = ('damo-round-br',) if args.br_damo_base_swf and not args.probe_br_activity else ()
    publish_modules(prepared, destinations, merge_targets)


if __name__ == '__main__':
    main()
