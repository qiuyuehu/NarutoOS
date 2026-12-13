"""Offline evidence for generated patches. Never infer a build from matching output bytes."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import re
import subprocess
import tempfile
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
DAILY = ('cn-daily-wanted', 'br-daily-wanted')
SPECS = {'huntlife-batch': 'huntlife-assist', 'huntlife-batch-br': 'huntlife-assist-br',
         'damo-round-cn': 'damo-assist-cn', 'damo-round-br': 'damo-assist-br'}
ACTIVITY = {'assist': ('file', 'patchedSha256'), 'localized-assist': ('localizedFile', 'localizedSha256'),
            'localization-only': ('localizationOnlyFile', 'localizationOnlySha256')}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(value):
    return sha(json.dumps(value, sort_keys=True, separators=(',', ':')).encode())


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def spec(name):
    return read(ROOT / 'flash-patches' / (name + '.json'))


def relative(root, name):
    path = root / name
    if Path(name).is_absolute() or '..' in Path(name).parts or root.resolve() not in path.resolve().parents:
        raise ValueError('补丁文件超出资源目录')
    return path


def toolchain(tools, flex=None):
    def version(path):
        return re.search(r'^JAVA_VERSION="([^"]+)"', path.read_text(), re.M)[1]

    jre = tools / 'jre/jdk-21.0.13+9-jre/Contents/Home'
    jar = tools / 'ffdec/ffdec.jar'
    with tempfile.TemporaryDirectory() as home:
        info = subprocess.run([jre / 'bin/java', '-Djava.awt.headless=true', '-Duser.home=' + home,
                               '-jar', jar, '-help', '-selectclass'], check=True,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    found = re.search(r'JPEXS Free Flash Decompiler v\.([\w.-]+)', info.stdout)
    if not found:
        raise ValueError('无法识别 FFDec 版本')
    versions = {'python': platform.python_version(), 'java': version(jre / 'release'),
                'ffdec': found[1], 'ffdecSha256': sha(jar.read_bytes()),
                'ffdecLibSha256': sha((jar.parent / 'lib/ffdec_lib.jar').read_bytes())}
    if flex:
        compiler = flex / 'flex/lib/compc.jar'
        with zipfile.ZipFile(compiler) as archive:
            manifest = archive.read('META-INF/MANIFEST.MF').decode()
        versions.update(flex=re.search(r'Implementation-Version: (\S+)', manifest)[1],
                        compilerJava=version(flex / 'java/jdk8u504-b01/Contents/Home/release'),
                        playerglobal='32.0', playerglobalSha256=sha((flex / 'playerglobal/32.0/playerglobal.swc').read_bytes()))
    return versions


def inputs(module, target, *, probe_activity=False):
    """One compilation unit per target. Other versions in a HUD inventory are independent."""
    patches = ROOT / 'flash-patches'
    scripts = ['naruto_swf.py', 'assist_publish.py'] if module not in ACTIVITY else ['naruto_swf.py']
    files = []
    config = []
    directories = []
    if module in DAILY:
        inventory = spec(module)
        config.append({k: v for k, v in inventory.items() if k != 'targets'})
        scripts.append('prepare-daily-wanted.py')
        # The same SWC links both regions, including included art and the portrait.
        source = patches / 'cn-daily-wanted'
        files = [p for p in source.rglob('*') if p.suffix.lower() in ('.as', '.asinc', '.png')]
        if not files:
            raise ValueError('缺少日常补丁源码')
    elif module in ACTIVITY:
        inventory = spec('activity-assist')
        scripts.append('prepare-activity-assist.py')
        if module != 'localization-only':
            directories.extend(inventory['patches'])
        if module != 'assist':
            directories.extend(inventory['localizationPatches'])
        config.extend([{k: v for k, v in inventory.items() if k not in ('patches', 'localizationPatches')}, directories])
    else:
        inventory = spec(SPECS[module])
        scripts.append('prepare-assist.py')
        directories.append({'directory': inventory['patchDirectory'], 'files': inventory['files']})
        config.append(inventory)
        if module == 'damo-round-br':
            combined = spec('activity-assist-br-9.43')
            if probe_activity or combined['version'] == target['build']:
                training = next(p for p in spec('activity-assist')['patches'] if p['id'] == 'ninjutsu-train')
                config.extend([combined, training])
                directories.append(training)
    for patch in directories:
        directory = relative(patches, patch['directory'])
        files.extend(relative(directory, name) for name in patch['files'])
    files.extend(ROOT / 'scripts' / name for name in scripts)
    sources = {path.relative_to(ROOT).as_posix(): sha(path.read_bytes()) for path in sorted(files)}
    identity = {key: target[key] for key in ('region', 'build', 'file', 'baseSha256')}
    if not re.fullmatch('[a-f0-9]{64}', identity['baseSha256']):
        raise ValueError('原件摘要格式错误')
    return dict(identity, module=module, sourceSha256=digest(sources),
                configSha256=digest([config, target['url'], target['build'], target['region']]))


def evidence_path(folder, info):
    name = info['module'] + '-' + info['build']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+', name):
        raise ValueError('补丁构建标识错误')
    return folder / (name + '.json')


def read_evidence(folder, info):
    path = evidence_path(folder, info)
    return read(path) if path.exists() else None


def proven(record, info):
    if not isinstance(record, dict) or record.get('schema') != 1 or record.get('action') not in ('rebuilt', 'reused'):
        return False
    tools = record.get('tools')
    required = ['java', 'python', 'ffdec', 'ffdecSha256', 'ffdecLibSha256']
    if info['module'] in DAILY:
        required += ['flex', 'compilerJava', 'playerglobal', 'playerglobalSha256']
    if not isinstance(tools, dict) or any(not isinstance(tools.get(key), str) or not tools[key] for key in required):
        return False
    return (all(record.get(key) == value for key, value in info.items()) and
            all(re.fullmatch('[a-f0-9]{64}', tools[key]) for key in required if key.endswith('Sha256')) and
            all(re.fullmatch('[a-f0-9]{32}', str(record.get(key, ''))) for key in ('buildId', 'runId')))


def bundled():
    return ROOT / 'flash-patches/provenance'


class PatchBuild:
    def __init__(self, tools):
        self.run = uuid.uuid4().hex
        self.tools = tools
        self.results = []

    def add(self, module, target, before, original, output, *, probe_activity=False):
        current = inputs(module, target, probe_activity=probe_activity)
        if current != before:
            raise ValueError('编译期间补丁输入改变，需重建 ' + target['build'])
        info = dict(current, outputSha256=sha(output))
        if original is not None:
            if sha(original) != info['baseSha256']:
                raise ValueError('原件摘要不匹配 ' + target['build'])
            if len(output) < 8 or output[:3] not in (b'FWS', b'ZWS', b'CWS') or not output[3] or output == original:
                raise ValueError('未生成有效的新补丁 ' + target['build'])
            record = dict(info, schema=1, buildId=self.run, tools=self.tools, action='rebuilt')
        else:
            prior = read_evidence(bundled(), info)
            if proven(prior, info):
                record = dict(info, schema=1, buildId=prior['buildId'], tools=prior['tools'], action='reused')
            else:
                # Keep observations separate from original compiler inputs. A second reuse cannot upgrade them.
                record = dict(info, schema=1, action='unproven-reuse')
                print(f"{module}/{target['build']} 仅复用已核对字节，未证明与当前源码一致，需原件重建")
        record['runId'] = self.run
        self.results.append(record)

    def publish(self, directory):
        directory.mkdir(parents=True, exist_ok=True)
        for record in self.results:
            final = evidence_path(directory, record)
            with tempfile.NamedTemporaryFile('w', dir=directory, delete=False, encoding='utf-8') as stage:
                json.dump(record, stage, indent=2, sort_keys=True)
                stage.write('\n')
            Path(stage.name).replace(final)


def activity_targets(manifest):
    for variant, (file_key, hash_key) in ACTIVITY.items():
        if file_key in manifest:
            yield variant, dict(region='br', build=manifest['version'], url=manifest['resourceURL'],
                                file=manifest[file_key], baseSha256=manifest['baseSha256'], sha256=manifest[hash_key])


def inventory(assets):
    assists = assets / 'assists'
    modules = read(assists / 'manifest.json')['modules']
    for name in DAILY:
        configured = [entry['build'] for entry in spec(name)['targets']]
        registered = [t['build'] for m in modules if m['id'] == name for t in m['targets']]
        if sorted(configured) != sorted(registered):
            raise ValueError('日常补丁目标不完整 ' + name)
    for module in modules:
        for target in module['targets']:
            name = module['id']
            if name in DAILY:
                matches = [entry for entry in spec(name)['targets'] if entry['build'] == target['build']]
                if len(matches) != 1 or any(target.get(k) != v for k, v in matches[0].items()):
                    raise ValueError('日常补丁目标与配置不符 ' + target['build'])
            yield assists, name, target
    activity = assets / ('activity-assist-' + spec('activity-assist')['version'])
    for name, target in activity_targets(read(activity / 'manifest.json')):
        yield activity, name, target


def audit(assets, evidence, baseline):
    for directory, name, target in inventory(assets):
        output = relative(directory, target['file']).read_bytes()
        if sha(output) != target['sha256']:
            raise ValueError('补丁输出摘要不符 ' + target['build'])
        if name not in DAILY and name not in SPECS and name not in ACTIVITY:
            yield {}, name, '未知构建入口，未证明与当前源码一致'
            continue
        info = dict(inputs(name, target), outputSha256=sha(output))
        label = '/'.join([info['region'], name, info['build']])
        record = read_evidence(evidence, info)
        if proven(record, info):
            state = '源码一致 ' + record['action'] + ' ' + record['buildId']
        else:
            previous = record if record is not None else baseline.get(label)
            changed = previous and any(previous.get(k) != v for k, v in info.items())
            state = ('输入或产物变化，需重建' if changed else '缺少重建证据') + '，未证明与当前源码一致'
        yield info, label, state


def check_required(results):
    registered = {(info.get('module'), info.get('build')) for info, _, _ in results}
    required = {(name, spec(file)['version']) for name, file in SPECS.items()}
    required.update((variant, spec('activity-assist')['version']) for variant in ACTIVITY)
    required.add(('damo-round-br', spec('activity-assist-br-9.43')['version']))
    if required - registered:
        raise ValueError('固定补丁缺失 ' + str(sorted(required - registered)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--strict', action='store_true', help='任一补丁缺少源码证明时失败')
    args = parser.parse_args()
    baseline = read(ROOT / 'flash-patches/legacy-observations.json')
    missing = 0
    results = list(audit(ROOT / 'assets', bundled(), baseline))
    check_required(results)
    for _, label, state in results:
        print(label, state)
        if not state.startswith('源码一致 '):
            missing += 1
    print(f'未证明与当前源码一致的补丁共 {missing} 项。静态汉化资源仅验证完整性，规则另按目录重算。')
    if args.strict and missing:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
