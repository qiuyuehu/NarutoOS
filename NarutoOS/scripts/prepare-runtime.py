#!/usr/bin/env python3
"""Prepare private development resources. Never installs a package or edits 360."""
import argparse
import hashlib
import json
import lzma
import pathlib
import plistlib
import re
import shutil
import struct
import subprocess
import tempfile
import urllib.request
from xml.parsers.expat import ExpatError

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNTIME = ROOT / 'runtime'
SOURCE = 'https://www.flash.cn/flashplayer/latest/install_flash_player_osx_ppapi.dmg'
FALLBACK = pathlib.Path('/Applications/360Chrome.app/Contents/Frameworks/360Chrome Framework.framework/Versions/12.2.1636.0/Internet Plug-Ins/PepperFlash/PepperFlashPlayer.plugin')

def extract_adobe(data, destination):
    # Adobe's archive uses 2 flag bytes, an 8-bit UTF-8 name length and a
    # big-endian 32-bit payload length; directories contain nested entries.
    def entries(start, end, base):
        cursor = start
        while cursor < end:
            if cursor + 7 > end:
                raise ValueError('Flash archive truncated')
            flag, kind, length = data[cursor:cursor + 3]
            if flag != 2 or cursor + 7 + length > end:
                raise ValueError('Unsupported Flash archive format')
            name = data[cursor + 3:cursor + 3 + length].decode('utf-8')
            if '/' in name or '\\' in name or name in ('.', '..'):
                raise ValueError('Invalid archive path')
            size = struct.unpack_from('>I', data, cursor + 3 + length)[0]
            offset = cursor + 7 + length
            if offset + size > end:
                raise ValueError('Flash archive size mismatch')
            target = base / name
            if kind & 0x80:
                target.mkdir(parents=True, exist_ok=True)
                entries(offset, offset + size, target)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data[offset:offset + size])
                target.chmod(0o755 if name == 'PepperFlashPlayer' else 0o644)
            cursor = offset + size
        if cursor != end:
            raise ValueError('Flash archive boundary mismatch')
    entries(0, len(data), destination)

PLUGIN = 'PepperFlashPlayer.plugin'


def local_plugin(runtime, major):
    # The checkout root is resolved once. Never traverse a redirected runtime
    # or channel directory while inspecting a reuse candidate or installing.
    folder = runtime / f'flash-{major}'
    if runtime.is_symlink() or folder.is_symlink():
        raise ValueError(f'Flash {major} 运行时目录不能是符号链接')
    return folder / PLUGIN


def check_plugin(plugin, major):
    """Validate a whole signed bundle before reuse, installation or packaging."""
    try:
        info = plugin / 'Contents/Info.plist'
        executable = plugin / 'Contents/MacOS/PepperFlashPlayer'
        if plugin.is_symlink() or not plugin.is_dir():
            raise ValueError('缺少独立的 ' + PLUGIN)
        if (plugin / 'Contents').is_symlink() or executable.parent.is_symlink():
            raise ValueError('插件必需目录不能是符号链接')
        for required in (info, executable):
            if required.is_symlink() or not required.is_file() or not required.stat().st_size:
                raise ValueError('缺少必需文件 ' + required.name)
        metadata = plistlib.loads(info.read_bytes())
        if not isinstance(metadata, dict):
            raise ValueError('Info.plist 格式不正确')
        version = metadata.get('CFBundleShortVersionString')
        if not isinstance(version, str) or not re.fullmatch(str(major) + r'(?:\.[0-9]+)+', version):
            raise ValueError('主版本不匹配')
        if metadata.get('CFBundleExecutable') != executable.name:
            raise ValueError('可执行文件声明不匹配')
        # The signed plugin is the unit of distribution. Never follow a link
        # outside that unit or include files alongside its sealed Contents.
        for entry in plugin.iterdir():
            if entry.name != 'Contents' or entry.is_symlink():
                raise ValueError('插件包含未知条目')
        for entry in plugin.rglob('*'):
            if entry.is_symlink() and (entry.readlink().is_absolute() or
                                       plugin.resolve() not in entry.resolve(strict=True).parents):
                raise ValueError('插件链接超出组件范围')
        for command, reason in [
            (['/usr/bin/lipo', '-verify_arch', 'x86_64', str(executable)], '缺少 x86_64 架构'),
            (['/usr/bin/codesign', '--verify', '--strict', str(plugin)], '严格签名校验失败'),
        ]:
            try:
                subprocess.run(command, check=True, capture_output=True)
            except subprocess.CalledProcessError as error:
                raise ValueError(reason) from error
        return version
    except (ValueError, OSError, plistlib.InvalidFileException, ExpatError) as error:
        raise ValueError(f'Flash {major} 校验失败，{error}') from error


def check_runtime(runtime):
    for major in (34, 31):
        check_plugin(local_plugin(runtime, major), major)


def copy_plugin(source, target, major):
    version = check_plugin(source, major)
    shutil.copytree(source, target, symlinks=True)
    if check_plugin(target, major) != version:
        raise ValueError(f'Flash {major} 复制后版本不一致')
    return version


def stage_runtime(source, destination):
    # Never merge a previous build, a DMG, source.json or sibling files.
    destination.mkdir()
    for major in (34, 31):
        copy_plugin(local_plugin(source, major), local_plugin(destination, major), major)


def prepare31():
    target = local_plugin(RUNTIME, 31)
    if target.exists() or target.is_symlink():
        check_plugin(target, 31)
        print('Flash 31 已通过校验，保留现有组件。')
        return
    if not FALLBACK.exists():
        raise FileNotFoundError('指定的 Flash 31 来源不存在')
    # 31 comes only from a local browser copy. It has no official DMG record.
    copy_plugin(FALLBACK, target, 31)
    print('已复制独立 Flash 31 备用组件，原浏览器未改动。')


def prepare34():
    destination = local_plugin(RUNTIME, 34)
    if destination.exists() or destination.is_symlink():
        check_plugin(destination, 34)
        print('Flash 34 已存在，保留现有组件。')
        return
    image = RUNTIME / 'flash-official.dmg'
    temporary = image.with_suffix('.download')
    record = destination.parent / 'source.json'
    if any(file.is_symlink() for file in (image, temporary, record)):
        raise ValueError('Flash 34 来源文件不能是符号链接')
    if not image.exists():
        print('从 Flash 官方下载开发组件…')
        with urllib.request.urlopen(SOURCE, timeout=90) as response, temporary.open('wb') as output:
            shutil.copyfileobj(response, output)
        temporary.rename(image)
    # Mount read-only and expand into a dedicated project-local scratch directory.
    with tempfile.TemporaryDirectory(prefix='flash-source-', dir=RUNTIME) as scratch:
        scratch = pathlib.Path(scratch)
        mount = scratch / 'volume'
        subprocess.run(['hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', str(mount), str(image)], check=True)
        try:
            packages = list(mount.glob('*.app/Contents/Resources/Adobe Flash Player.pkg'))
            if len(packages) != 1:
                raise ValueError('官方包结构已变化，停止提取')
            expanded = scratch / 'expanded'
            subprocess.run(['pkgutil', '--expand-full', str(packages[0]), str(expanded)], check=True)
            archives = list(expanded.rglob('PepperFlashPlayer.plugin.lzma'))
            if len(archives) != 1:
                raise ValueError('PPAPI 插件结构已变化，停止提取')
            compressed = archives[0].read_bytes()
            if compressed[:2] != b'\x02\x81' or len(compressed) < 16:
                raise ValueError('插件压缩格式不受支持')
            properties = compressed[11]
            dictionary = int.from_bytes(compressed[12:16], 'little')
            lc = properties % 9
            lp = (properties // 9) % 5
            pb = properties // 45
            decoder = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[{
                'id': lzma.FILTER_LZMA1, 'dict_size': dictionary, 'lc': lc, 'lp': lp, 'pb': pb}])
            data = decoder.decompress(compressed[16:], max_length=100 * 1024 * 1024)
            staging = scratch / PLUGIN
            extract_adobe(data, staging)
            version = copy_plugin(staging, destination, 34)
            record.write_text(json.dumps({
                'source': SOURCE, 'version': version,
                'installerSHA256': hashlib.sha256(image.read_bytes()).hexdigest()
            }, indent=2), encoding='utf-8')
            print('已准备独立 Flash', version)
        finally:
            subprocess.run(['hdiutil', 'detach', str(mount)], check=True)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--fallback31', action='store_true', help='仅复制已有 360 插件到本项目，不修改浏览器')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check-only', action='store_true', help='仅校验两份插件，不下载、安装或改写')
    mode.add_argument('--stage', type=pathlib.Path, metavar='RUNTIME', help='仅复制已验证的两份插件到新装配目录')
    args = parser.parse_args()
    if args.check_only:
        check_runtime(RUNTIME)
        return
    if args.stage is not None:
        stage_runtime(RUNTIME, args.stage)
        return
    local_plugin(RUNTIME, 34)
    if args.fallback31:
        local_plugin(RUNTIME, 31)
    RUNTIME.mkdir(exist_ok=True)
    prepare34()
    if args.fallback31:
        prepare31()


if __name__ == '__main__':
    main()
