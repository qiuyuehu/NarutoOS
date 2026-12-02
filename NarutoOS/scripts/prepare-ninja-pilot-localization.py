"""Generate the weekly ninja localization rules and optionally rebuild the old sample."""
import argparse
import hashlib
import json
import copy
import struct
import tempfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = ROOT / '.test-artifacts/localization-2026-11-03'
SOURCE_DIR = BASE / 'ninja-research'
OUT = ROOT / 'assets/localization/pack'
CATALOGS = ROOT / 'localization'
ARCHIVE_SECTIONS = {
    'config/skill/SkillCFG.cfg': 'skills',
    'config/user/NinjaInfoCFG.cfg': 'ninjaInfo',
}
RULES_VERSION = 1


def read_catalog(catalog):
    def unique_object(items):
        result = {}
        for key, value in items:
            if key in result and result[key] != value:
                raise ValueError(f'Conflicting key {key!r} in {catalog.name}')
            result[key] = value
        return result

    return json.loads(catalog.read_text(encoding='utf8'), object_pairs_hook=unique_object)


def merge_rows(spec, section, config, source_name):
    target_config = spec[section]
    if config['class'] != target_config['class']:
        raise ValueError(f'Config class mismatch: {source_name} {section}')
    for row_id, fields in config['rows'].items():
        target = target_config['rows'].setdefault(row_id, {})
        for field, entry in fields.items():
            source, translation = entry['source'], entry['translation']
            if not isinstance(source, str) or not isinstance(translation, str) or (source and not translation):
                raise ValueError(f'Invalid translation: {source_name} {section} {row_id} {field}')
            value = {'source': source, 'translation': translation}
            if field in target and target[field] != value:
                raise ValueError(f'Conflicting translation: {source_name} {section} {row_id} {field}')
            target[field] = value


def load_spec():
    base = CATALOGS / 'ninja-madara-final-valley.zh-CN.json'
    pilot = read_catalog(base)
    sections = ('ninjaInfo', 'skills', 'skillDetails')
    spec = {section: {'class': pilot[section]['class'], 'rows': {}} for section in sections}
    for section in sections:
        merge_rows(spec, section, pilot[section], base.name)

    assist = CATALOGS / 'ninja-assist.zh-CN.json'
    merge_rows(spec, 'ninjaInfo', read_catalog(assist)['ninjaInfo'], assist.name)
    for catalog in sorted(CATALOGS.glob('ninja-target-*.zh-CN.json')):
        extra = read_catalog(catalog)
        for section in sections:
            merge_rows(spec, section, extra[section], catalog.name)

    # Talent, player and assist detail titles also use the archive's SkillCFG.
    for name in ('talent-skills', 'role-skills', 'ninja-aid-skill-titles'):
        catalog = CATALOGS / f'{name}.zh-CN.json'
        merge_rows(spec, 'skills', read_catalog(catalog), catalog.name)
    return spec


def u29_bytes(value):
    if value < 0x80:
        return bytes([value])
    if value < 0x4000:
        return bytes([(value >> 7) | 0x80, value & 0x7f])
    if value < 0x200000:
        return bytes([(value >> 14) | 0x80, ((value >> 7) & 0x7f) | 0x80, value & 0x7f])
    return bytes([(value >> 22) | 0x80, ((value >> 15) & 0x7f) | 0x80,
                  ((value >> 8) & 0x7f) | 0x80, value & 0xff])


class Reader:
    def __init__(self, raw):
        # The three-byte AMF external-object envelope is followed by an ID/object stream.
        self.raw = raw
        self.pos = 3
        self.strings = []
        self.string_spans = []
        self.objects = [{}]
        self.traits = [('', True, [], False)]

    def byte(self):
        value = self.raw[self.pos]
        self.pos += 1
        return value

    def u29(self):
        value = 0
        for index in range(4):
            part = self.byte()
            if index == 3:
                return (value << 8) | part
            value = (value << 7) | (part & 0x7f)
            if part < 0x80:
                return value
        raise ValueError('Invalid AMF3 U29')

    def string(self):
        start = self.pos
        header = self.u29()
        if not header & 1:
            value = self.strings[header >> 1]
        else:
            length = header >> 1
            value = self.raw[self.pos:self.pos + length].decode('utf8')
            self.pos += length
            if length:
                self.strings.append(value)
        self.string_spans.append((start, self.pos, value))
        return value

    def value(self, parent=None, property_name=None):
        start = self.pos
        kind = self.byte()
        if kind in (0, 1):
            return None
        if kind in (2, 3):
            return kind == 3
        if kind == 4:
            number = self.u29()
            return number - (1 << 29) if number & (1 << 28) else number
        if kind == 5:
            import struct
            value = struct.unpack('>d', self.raw[self.pos:self.pos + 8])[0]
            self.pos += 8
            return value
        if kind == 6:
            value = self.string()
            if parent is not None:
                parent.setdefault('_spans', {})[property_name] = (start, self.pos)
            return value
        if kind == 9:
            header = self.u29()
            if not header & 1:
                return self.objects[header >> 1]
            count = header >> 1
            value = {}
            self.objects.append(value)
            while True:
                key = self.string()
                if not key:
                    break
                value[key] = self.value(value, key)
            value['_dense'] = [self.value() for _ in range(count)]
            return value
        if kind == 17:
            header = self.u29()
            if not header & 1:
                return self.objects[header >> 1]
            self.byte()  # weak keys
            value = {}
            self.objects.append(value)
            for _ in range(header >> 1):
                key = self.value()
                value[str(key)] = self.value()
            return value
        if kind != 10:
            raise ValueError(f'Unsupported AMF3 value type {kind} at {start}')

        header = self.u29()
        if not header & 1:
            return self.objects[header >> 1]
        if header & 2:
            trait = (self.string(), bool(header & 8),
                     [self.string() for _ in range(header >> 4)], bool(header & 4))
            self.traits.append(trait)
        else:
            trait = self.traits[header >> 2]
        class_name, dynamic, names, externalizable = trait
        value = {'_class': class_name} if class_name else {}
        self.objects.append(value)
        if externalizable:
            raise ValueError(f'Unexpected externalizable config record {class_name!r}')
        for name in names:
            value[name] = self.value(value, name)
        if dynamic:
            while True:
                name = self.string()
                if not name:
                    break
                value[name] = self.value(value, name)
        return value


def encode_amf_string(value):
    encoded = value.encode('utf8')
    return b'\x06' + u29_bytes((len(encoded) << 1) | 1) + encoded


def read_rows(raw):
    reader = Reader(raw)
    rows = {}
    while reader.pos < len(raw):
        key = reader.string()
        if not key:
            break
        if key in rows:
            raise ValueError(f'Duplicate config key {key}')
        rows[key] = reader.value()
    if reader.pos != len(raw):
        raise ValueError('Trailing config data')
    return rows, reader


def without_spans(value):
    if isinstance(value, dict):
        return {key: without_spans(item) for key, item in value.items() if key != '_spans'}
    if isinstance(value, list):
        return [without_spans(item) for item in value]
    return value


def patch_rows(raw, config):
    rows, reader = read_rows(raw)
    expected = copy.deepcopy(without_spans(rows))
    replacements = {}
    entries = []
    for row_id, fields in config['rows'].items():
        row = rows[row_id]
        if row.get('_class') != config['class'] or str(row.get('id')) != row_id:
            raise ValueError(f'Config class/id mismatch: {row_id}')
        for field, entry in fields.items():
            if row.get(field) != entry['source']:
                raise ValueError(f'Config source mismatch: {row_id} {field}')
            start, _ = row['_spans'][field]
            replacements[start + 1] = entry['translation']
            expected[row_id][field] = entry['translation']
            entries.append({'rowId': row_id, 'field': field, **entry})

    # Rewrite every string occurrence using a new string table. Copying only a
    # target's inline bytes also changes later references to the original string;
    # expanding a reference alone shifts every subsequent string-table index.
    strings = {}
    pieces = []
    cursor = 0
    for start, end, original in reader.string_spans:
        value = replacements.get(start, original)
        if not value:
            encoded = b'\x01'
        elif value in strings:
            encoded = u29_bytes(strings[value] << 1)
        else:
            strings[value] = len(strings)
            data = value.encode('utf8')
            encoded = u29_bytes((len(data) << 1) | 1) + data
        pieces.extend((raw[cursor:start], encoded))
        cursor = end
    pieces.append(raw[cursor:])
    patched = b''.join(pieces)
    actual, _ = read_rows(patched)
    if without_spans(actual) != expected:
        raise ValueError('Full config verification failed, including untargeted rows')
    return patched, entries


def row_entries(config):
    for row_id, fields in config['rows'].items():
        for field, entry in fields.items():
            yield {'rowId': row_id, 'field': field, **entry}


def rules_payloads(spec):
    archive = [{'member': member, **entry} for member, section in ARCHIVE_SECTIONS.items()
               for entry in row_entries(spec[section])]
    return {'archive': archive, 'detail': list(row_entries(spec['skillDetails']))}


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def rules_document(kind, entries):
    # The TypeScript reader hashes JSON.stringify([version, kind, entries]).
    digest = hashlib.sha256(compact_json([RULES_VERSION, kind, entries]).encode('utf8')).hexdigest()
    header = compact_json({'version': RULES_VERSION, 'kind': kind, 'digest': digest})
    lines = ',\n'.join('    ' + compact_json(entry) for entry in entries)
    return (header[:-1] + ',\n  "entries": [\n' + lines + '\n  ]\n}\n').encode('utf8')


def reference_archive(spec):
    original = (SOURCE_DIR / 'item1-9.40Build300.pkg').read_bytes()
    raw = zlib.decompress(original)
    cursor = 0
    pieces = []
    seen = set()
    while cursor < len(raw):
        start = cursor
        length = struct.unpack_from('>H', raw, cursor)[0]
        cursor += 2
        name = raw[cursor:cursor + length].decode('utf8')
        cursor += length
        size = struct.unpack_from('>I', raw, cursor)[0]
        cursor += 4
        data = raw[cursor:cursor + size]
        if len(data) != size:
            raise ValueError('Truncated archive member')
        if name in ARCHIVE_SECTIONS:
            if name in seen:
                raise ValueError(f'Duplicate archive member: {name}')
            data, _ = patch_rows(data, spec[ARCHIVE_SECTIONS[name]])
            seen.add(name)
        pieces.extend((raw[start:cursor - 4], struct.pack('>I', len(data)), data))
        cursor += size
    if seen != set(ARCHIVE_SECTIONS):
        raise ValueError('Missing archive member')
    return zlib.compress(b''.join(pieces), 9)


def write_reference(directory, spec):
    archive = reference_archive(spec)
    original = (SOURCE_DIR / 'SkillKeyDescCFG.cfg').read_bytes()
    detail, _ = patch_rows(zlib.decompress(original), spec['skillDetails'])
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'item1.madara-zh-CN.pkg').write_bytes(archive)
    (directory / 'SkillKeyDescCFG.madara-zh-CN.cfg').write_bytes(zlib.compress(detail, 9))


def write_rule(target, document):
    with tempfile.TemporaryDirectory(dir=target.parent, prefix='.ninja-rules-') as directory:
        staged = Path(directory) / target.name
        staged.write_bytes(document)
        staged.replace(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, default=OUT)
    parser.add_argument('--check', action='store_true', help='Verify the rules match the catalogs.')
    parser.add_argument('--reference-dir', type=Path, help='Write patched copies of the two old offline samples.')
    options = parser.parse_args()
    spec = load_spec()
    if not options.check:
        options.output_dir.mkdir(parents=True, exist_ok=True)
    for kind, entries in rules_payloads(spec).items():
        target = options.output_dir / f'ninja-{kind}.zh-CN.json'
        document = rules_document(kind, entries)
        if options.check:
            if not target.is_file() or target.read_bytes() != document:
                raise SystemExit(f'Outdated ninja localization rules: {target.name}. Regenerate with {Path(__file__).name}.')
        else:
            write_rule(target, document)
            print(f'{target.name}: {len(entries)} fields')
    if options.reference_dir is not None:
        write_reference(options.reference_dir, spec)


if __name__ == '__main__':
    main()
