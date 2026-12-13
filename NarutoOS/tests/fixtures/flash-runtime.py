"""Exercise plugin validation with synthetic bundles, never a system installer."""
import importlib.util
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('runtime', Path(__file__).resolve().parents[2] / 'scripts/prepare-runtime.py')
runtime = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runtime)


def plugin(root, major, fault=''):
    bundle = root / f'flash-{major}' / runtime.PLUGIN
    contents = bundle / 'Contents'
    (contents / 'MacOS').mkdir(parents=True)
    (contents / 'Info.plist').write_bytes(plistlib.dumps({
        'CFBundleShortVersionString': '32.0.1' if fault == 'version' else f'{major}.0.0.1',
        'CFBundleExecutable': 'PepperFlashPlayer',
    }))
    if fault != 'missing':
        (contents / 'MacOS/PepperFlashPlayer').write_bytes(b'synthetic')
    (bundle.parent / 'stale.dylib').write_bytes(b'old')
    if fault == 'unknown':
        (bundle / 'unknown').write_bytes(b'old')
    return bundle


class FlashRuntimeTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.calls = []
        self.fault = None

        def probe(args, **options):
            self.assertTrue(options['check'])
            self.assertIn(args[0], ['/usr/bin/lipo', '/usr/bin/codesign'])
            self.calls.append(args)
            if self.fault == Path(args[0]).name:
                raise subprocess.CalledProcessError(1, args)

        self.enter = patch.object(runtime.subprocess, 'run', probe)
        self.enter.start()
        self.addCleanup(self.enter.stop)
        runtime.RUNTIME = self.root / 'runtime'
        runtime.FALLBACK = self.root / 'absent'

    def test_assembly(self):
        for major in (31, 34):
            plugin(runtime.RUNTIME, major)
        runtime.check_runtime(runtime.RUNTIME)
        self.assertEqual(len(self.calls), 4)
        for args in self.calls:
            expected = ['-verify_arch', 'x86_64'] if args[0].endswith('lipo') else ['--verify', '--strict']
            self.assertEqual(args[1:-1], expected)
        target = self.root / 'stage'
        runtime.stage_runtime(runtime.RUNTIME, target)
        for major in (31, 34):
            self.assertEqual([entry.name for entry in (target / f'flash-{major}').iterdir()], [runtime.PLUGIN])
        self.assertEqual(len(self.calls), 12)
        with self.assertRaises(FileExistsError):
            runtime.stage_runtime(runtime.RUNTIME, target)

    def test_linked_runtime_or_channel(self):
        for major in (31, 34):
            for parent in ('runtime', 'channel'):
                with self.subTest(major=major, parent=parent):
                    root = self.root / f'{major}-{parent}'
                    external = root / 'external'
                    external.mkdir(parents=True)
                    runtime.RUNTIME = root / 'runtime'
                    if parent == 'runtime':
                        runtime.RUNTIME.symlink_to(external, target_is_directory=True)
                    else:
                        runtime.RUNTIME.mkdir()
                        (runtime.RUNTIME / f'flash-{major}').symlink_to(external / f'flash-{major}', target_is_directory=True)
                    prepare = runtime.prepare34 if major == 34 else runtime.prepare31
                    runtime.FALLBACK = plugin(root / 'local-browser', 31)
                    with self.assertRaisesRegex(ValueError, '运行时目录不能是符号链接'):
                        prepare()
                    self.assertEqual(list(external.iterdir()), [])
                    plugin(external, major)
                    with self.assertRaisesRegex(ValueError, '运行时目录不能是符号链接'):
                        prepare()
                    if parent == 'channel' and major == 31:
                        plugin(runtime.RUNTIME, 34)
                    with self.assertRaisesRegex(ValueError, '运行时目录不能是符号链接'):
                        runtime.check_runtime(runtime.RUNTIME)
                    with self.assertRaisesRegex(ValueError, '运行时目录不能是符号链接'):
                        runtime.stage_runtime(runtime.RUNTIME, root / 'stage')

    def test_rejections(self):
        for major in (31, 34):
            for fault, reason in [('version', '主版本'), ('lipo', 'x86_64'), ('codesign', '签名'),
                                  ('missing', '必需文件'), ('unknown', '未知条目')]:
                with self.subTest(major=major, fault=fault):
                    runtime.RUNTIME = self.root / f'{major}-{fault}'
                    source = plugin(runtime.RUNTIME, major, fault)
                    target = runtime.RUNTIME / 'copied'
                    self.fault = fault
                    expected = f'Flash {major}.*{reason}'
                    if major == 31:
                        runtime.FALLBACK = source
                        with patch.object(runtime, 'RUNTIME', target), self.assertRaisesRegex(ValueError, expected):
                            runtime.prepare31()
                    else:
                        # New 34 uses the extracted staging folder. Do not mount or fetch a DMG.
                        with self.assertRaisesRegex(ValueError, expected):
                            runtime.copy_plugin(source, target, major)
                    self.assertFalse(target.exists())
                    with self.assertRaisesRegex(ValueError, expected):
                        (runtime.prepare34 if major == 34 else runtime.prepare31)()
                    self.assertTrue((source / 'Contents/Info.plist').is_file())


if __name__ == '__main__':
    unittest.main()
