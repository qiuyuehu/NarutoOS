"""Offline integration with a synthetic inventory, compiler outputs and originals."""
from pathlib import Path
import json
import sys
import tempfile
import subprocess
import unittest
from unittest.mock import patch
import importlib.util

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import patch_provenance as proof
import assist_publish as publisher


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())


class PatchEvidence(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = proof.ROOT = publisher.ROOT = Path(temporary.name)
        self.assets = self.root / 'assets'
        self.source = self.root / 'flash-patches'
        self.tools = dict(python='3.9', java='21', ffdec='26.4', ffdecSha256='1'*64,
                          ffdecLibSha256='2'*64, compilerJava='8', flex='4', playerglobal='32', playerglobalSha256='3'*64)
        for name in ['prepare-assist.py', 'prepare-daily-wanted.py', 'prepare-activity-assist.py', 'naruto_swf.py', 'assist_publish.py']:
            write(self.root / 'scripts' / name, b'# fixture')
        self.common = self.source / 'cn-daily-wanted/narutoos/daily/DailyAssistant.as'
        write(self.common, b'class DailyAssistant {}')
        write(self.source / 'activity-assist.json', {'version': 'synthetic', 'patches': [], 'localizationPatches': []})
        write(self.assets / 'activity-assist-synthetic/manifest.json', {})
        build = proof.PatchBuild(self.tools)
        prepared = []
        self.targets = {}
        for region in ['br', 'cn']:
            name = region + '-daily-wanted'
            original = b'FWS\x10original-' + region.encode()
            output = b'FWS\x10patched-' + region.encode()
            target = dict(region=region, build='v1', file=region + '.swf', baseSha256=proof.sha(original),
                          url='https://example.invalid/' + region)
            spec = self.source / (name + '.json')
            write(spec, dict(id=name, nameKey='ui.synthetic', targets=[target]))
            write(self.root / 'output' / target['file'], output)
            prepared.append(publisher.load_prebuilt_module(spec, self.root / 'output'))
            before = proof.inputs(name, target)
            build.add(name, target, before, original, output)
            self.targets[region] = (name, target, before, original, output)
        publisher.publish_modules(prepared, [self.assets / 'assists'])
        build.publish(proof.bundled())

    def audit(self):
        return {i['region']: state for i, _, state in proof.audit(self.assets, proof.bundled(), {})}

    def test_shared_source_and_region_config(self):
        self.assertTrue(all('源码一致 rebuilt' in status for status in self.audit().values()))
        self.assertNotIn(str(self.root), ''.join(p.read_text() for p in proof.bundled().glob('*.json')))
        spec = proof.spec('br-daily-wanted')
        spec['nameKey'] = 'ui.changed'
        write(self.source / 'br-daily-wanted.json', spec)
        self.assertIn('需重建', self.audit()['br'])
        self.assertIn('源码一致 rebuilt', self.audit()['cn'])
        write(self.common, b'class DailyAssistant { var changed:Boolean; }')
        self.assertTrue(all('需重建' in status for status in self.audit().values()))
        name, target, before, original, output = self.targets['cn']
        with self.assertRaisesRegex(ValueError, '编译期间'):
            proof.PatchBuild(self.tools).add(name, target, before, original, output)

    def test_lost_evidence_cannot_be_restored_by_reuse(self):
        name, target, before, _, output = self.targets['cn']
        path = proof.evidence_path(proof.bundled(), before)
        prior = proof.read(path)
        run = proof.PatchBuild(self.tools)
        run.add(name, target, before, None, output)
        run.publish(proof.bundled())
        self.assertIn('源码一致 reused', self.audit()['cn'])
        self.assertEqual(proof.read(path)['buildId'], prior['buildId'])
        self.assertNotEqual(proof.read(path)['runId'], prior['runId'])
        path.rename(path.with_suffix('.unavailable'))
        self.assertIn('缺少重建证据', self.audit()['cn'])
        for _ in range(2):
            run = proof.PatchBuild(self.tools)
            run.add(name, target, before, None, output)
            run.publish(proof.bundled())
            self.assertIn('未证明与当前源码一致', self.audit()['cn'])

    def test_candidate_training_and_shared_activity_changes(self):
        training = dict(id='ninjutsu-train', directory='training', files=['Train.as'])
        write(self.source / 'activity-assist.json', dict(version='synthetic', patches=[training], localizationPatches=[]))
        write(self.source / 'damo-assist-br.json', dict(patchDirectory='damo', files=['Event.as']))
        write(self.source / 'activity-assist-br-9.43.json', dict(version='v2'))
        write(self.source / 'damo/Event.as', b'class Event {}')
        train = self.source / 'training/Train.as'
        write(train, b'class Train {}')
        _, target, _, original, output = self.targets['br']
        def snapshot():
            return [proof.inputs('damo-round-br', target, probe_activity=True),
                    proof.inputs('damo-round-br', dict(target, build='v2')),
                    proof.inputs('damo-round-br', target),
                    proof.inputs('assist', target), proof.inputs('localized-assist', target),
                    proof.inputs('localization-only', target)]
        before = snapshot()
        run = proof.PatchBuild(self.tools)
        run.add('damo-round-br', target, before[0], original, output, probe_activity=True)
        write(train, b'class Train { var changed:Boolean; }')
        self.assertEqual([a != b for a, b in zip(before, snapshot())], [True, True, False, True, True, False])
        with self.assertRaisesRegex(ValueError, '编译期间'):
            run.add('damo-round-br', target, before[0], original, output, probe_activity=True)

    def test_daily_command_publishes_only_after_validation(self):
        entry = Path(__file__).resolve().parents[2] / 'scripts/prepare-daily-wanted.py'
        loader = importlib.util.spec_from_file_location('daily_command', entry)
        daily = importlib.util.module_from_spec(loader)
        loader.loader.exec_module(daily)
        daily.ROOT = self.root
        daily.ARTIFACTS = self.root / '.test-artifacts'
        daily.SPEC = self.source / 'cn-daily-wanted.json'
        # Exercise the CLI, original decoding, registration and both publish paths.
        # Replace only the external compilers and their version query.
        daily.toolchain = lambda *_: self.tools
        daily.compile_assistant = lambda work: []
        def compile_hud(work, base, output, helpers, region):
            write(output, b'FWS\x10compiled-' + base)
        daily.build_hud = compile_hud
        name, target, _, original, _ = self.targets['cn']
        original_file = self.root / 'original.swf'
        write(original_file, original)
        spec = proof.spec(name)
        spec['targets'][0].update(build='NarutoBeta1.1Build1',
                                  url='https://res.huoying.qq.com/NarutoBeta1.1Build1/flash/hud/HudPlugin.swf')
        write(daily.SPEC, spec)
        with patch.object(sys, 'argv', ['daily', '--hud', str(original_file), '--update-asset']):
            daily.main()
        self.assertEqual(original_file.read_bytes(), original)
        self.assertIn('源码一致 rebuilt', self.audit()['cn'])
        artifact = self.assets / 'assists' / target['file']
        built = artifact.read_bytes()
        self.assertEqual(built, b'FWS\x10compiled-' + original)
        write(original_file, b'FWS\x10unregistered')
        with patch.object(sys, 'argv', ['daily', '--hud', str(original_file), '--update-asset']):
            with self.assertRaisesRegex(ValueError, 'version mismatch'):
                daily.main()
        self.assertEqual(artifact.read_bytes(), built)
        # A new candidate reuses the sibling only if its own evidence matches.
        args = ['daily', '--cn-hud-target', 'NarutoBeta1.2Build2',
                'https://res.huoying.qq.com/NarutoBeta1.2Build2/flash/hud/HudPlugin.swf',
                str(original_file), '--update-asset']
        with patch.object(sys, 'argv', args):
            daily.main()
        states = {label: state for _, label, state in proof.audit(self.assets, proof.bundled(), {})}
        self.assertIn('源码一致 reused', states['cn/cn-daily-wanted/NarutoBeta1.1Build1'])
        self.assertIn('源码一致 rebuilt', states['cn/cn-daily-wanted/NarutoBeta1.2Build2'])

    def test_activity_and_huntlife_commands_record_compiler_inputs_and_reject_noop(self):
        original = self.root / 'base.swf'
        write(original, b'FWS\x10synthetic-base')
        tool_root = self.root / 'tools'
        for name in ['jre/jdk-21.0.13+9-jre/Contents/Home/bin/java', 'ffdec/ffdec.jar']:
            write(tool_root / name, b'fixture')
        base = dict(resourceURL='https://example.invalid/test', version='synthetic',
                    baseSha256=proof.sha(original.read_bytes()), outputFile='result.swf')
        training = dict(id='training', directory='training', files=['Train.as'])
        localized = dict(id='localized', directory='text', files=['Text.as'])
        write(self.source / 'training/Train.as', b'class Train {}')
        write(self.source / 'text/Text.as', b'class Text {}')
        write(self.source / 'activity-assist.json', dict(base, patches=[training], localizationPatches=[localized]))
        write(self.source / 'huntlife-assist.json', dict(base, id='huntlife-batch', region='cn',
              nameKey='ui.test', patchDirectory='training', files=['Train.as']))
        def compiler(args, **kwargs):
            self.assertIn('-onerror', args)
            self.assertEqual(args[args.index('-onerror') + 1], 'abort')
            source, output, directory = map(Path, args[-3:])
            data = source.read_bytes()
            if not noop:
                data += b''.join(p.read_bytes() for p in sorted(directory.rglob('*.as')))
            write(output, data)
            return subprocess.CompletedProcess(args, 0, stdout='fixture')
        for script in ['prepare-activity-assist', 'prepare-assist']:
            entry = Path(__file__).resolve().parents[2] / 'scripts' / (script + '.py')
            loader = importlib.util.spec_from_file_location('entry', entry)
            generator = importlib.util.module_from_spec(loader)
            loader.loader.exec_module(generator)
            generator.ROOT, generator.TOOLS = self.root, tool_root
            generator.toolchain = lambda *_: self.tools
            args = [script, '--base-swf', str(original), '--update-asset']
            with patch.object(sys, 'argv', args), patch.object(generator.subprocess, 'run', compiler):
                noop = True
                with self.assertRaises(ValueError):
                    generator.main()
                noop = False
                generator.main()
        states = {info['module']: state for info, _, state in proof.audit(self.assets, proof.bundled(), {})}
        for name in ['huntlife-batch', 'assist', 'localized-assist', 'localization-only']:
            self.assertIn('源码一致 rebuilt', states[name])

    def test_prebuilt_cli_preserves_origin_and_records_reuse_without_a_compiler(self):
        entry = Path(__file__).resolve().parents[2] / 'scripts/prepare-assist.py'
        loader = importlib.util.spec_from_file_location('prebuilt', entry)
        generator = importlib.util.module_from_spec(loader)
        loader.loader.exec_module(generator)
        generator.ROOT = self.root
        args = ['assist', '--prebuilt-module', str(self.source / 'cn-daily-wanted.json'),
                str(self.root / 'output'), '--update-asset']
        with patch.object(sys, 'argv', args):
            generator.main()
        self.assertIn('源码一致 reused', self.audit()['cn'])
        self.assertIn('源码一致 rebuilt', self.audit()['br'])
        for name in [*proof.SPECS.values(), 'activity-assist-br-9.43']:
            write(self.source / (name + '.json'), dict(version='test'))
        with self.assertRaisesRegex(ValueError, '固定补丁缺失.*huntlife-batch'):
            proof.check_required(list(proof.audit(self.assets, proof.bundled(), {})))

    def test_wrong_original_config_output_and_tool_record(self):
        name, target, before, _, output = self.targets['cn']
        with self.assertRaisesRegex(ValueError, '未生成有效'):
            proof.PatchBuild(self.tools).add(name, target, before, self.targets['cn'][3], self.targets['cn'][3])
        with self.assertRaisesRegex(ValueError, '原件摘要'):
            proof.PatchBuild(self.tools).add(name, target, before, b'wrong original', output)
        path = proof.evidence_path(proof.bundled(), before)
        write(path, dict(proof.read(path), tools={}))
        self.assertIn('未证明与当前源码一致', self.audit()['cn'])
        file = self.assets / 'assists' / target['file']
        write(file, b'damage')
        with self.assertRaisesRegex(ValueError, '输出摘要'):
            self.audit()
        write(file, output)
        spec = proof.spec(name)
        spec['targets'][0]['baseSha256'] = '0' * 64
        write(self.source / (name + '.json'), spec)
        with self.assertRaisesRegex(ValueError, '配置不符'):
            self.audit()


if __name__ == '__main__':
    unittest.main()
