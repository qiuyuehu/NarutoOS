"""Validate, stage and atomically replace only the supplied assist modules."""
from contextlib import ExitStack
import fcntl
import hashlib
import json
from pathlib import Path
import re
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
MANIFEST_ID = 'naruto-assists-v1'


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
