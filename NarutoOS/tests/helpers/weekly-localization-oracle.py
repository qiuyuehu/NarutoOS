"""Check weekly localization against the catalogs and the original Python decoder."""

import copy
import hashlib
import json
import re
import runpy
import struct
import sys
import zlib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
CODEC = runpy.run_path(str(ROOT / 'scripts/prepare-ninja-pilot-localization.py'))
NINJA = 'config/user/NinjaInfoCFG.cfg'
SKILL = 'config/skill/SkillCFG.cfg'
DETAIL = 'SkillKeyDescCFG.cfg'
SECTIONS = {'ninjaInfo': NINJA, 'skills': SKILL, 'skillDetails': DETAIL}
FILES = {'archive': 'item1.pkg', 'detail': DETAIL}
CATALOGS = ROOT / 'localization'
HISTORICAL_CATALOGS = [CATALOGS / 'ninja-madara-final-valley.zh-CN.json', *(
    CATALOGS / f'ninja-target-{number:02d}.zh-CN.json' for number in range(1, 27)
)]
BASELINES = {
    'archive': 'item1.madara-zh-CN.pkg',
    'detail': 'SkillKeyDescCFG.madara-zh-CN.cfg',
}
BASELINE_MANIFEST_SHA = '6a956c91cf19816d6d364ef028879a397b87da5f4940221aef271bd3414e6cfe'
ORIGINAL_SHA = {
    'old-item1.pkg': 'b1ac16bd9e717452a21f0de3ee17931fc113365dccce6b6732dcbd720055f5ae',
    'old-SkillKeyDescCFG.cfg': 'e4e54871a23648f79e211d085346ee6b1f29511282c020816a1bfdb9dde3723f',
    'new-item1.pkg': '5255f5b5adab228127700f8eceaed3400aafc4583d8892bbe88b01fe9ddbf4fb',
    'new-SkillKeyDescCFG.cfg': '8f4a1e49fcd3b653e1f22d8aa415f2efd657d6a88caec99ee3f233308b138dc1',
}
OLD_ARCHIVE_SAMPLE_SHA = 'b645411b69ef092ef370dbbcde27f6dc00b28e37da9eebcf9bf4530eb8de8a8c'
OLD_ARCHIVE_BODY_SIZE = 1043792
CHANGED_KEYS = 'Explosão de Chakra Y atualizada em revisão oficial'


def read_json(filename):
    return json.loads(filename.read_text(encoding='utf-8'))


def archive_members(raw):
    members = {}
    offset = 0
    while offset < len(raw):
        name_size, = struct.unpack_from('>H', raw, offset)
        start = offset + 2
        name = raw[start:start + name_size].decode('utf-8')
        length_offset = start + name_size
        size, = struct.unpack_from('>I', raw, length_offset)
        start = length_offset + 4
        offset = start + size
        assert name not in members and offset <= len(raw), name
        members[name] = raw[start:offset]
    return members


def rows(raw):
    decoded, _ = CODEC['read_rows'](raw)
    return CODEC['without_spans'](decoded)


def read_resource(filename, kind):
    raw = zlib.decompress(filename.read_bytes())
    members = archive_members(raw) if kind == 'archive' else {DETAIL: raw}
    tables = {name: rows(members[name]) for name in (NINJA, SKILL) if name in members}
    if kind == 'detail':
        tables[DETAIL] = rows(raw)
    return members, tables


def catalog_fields(catalogs):
    fields = {}
    for filename in catalogs:
        catalog = read_json(filename)
        for section, table in SECTIONS.items():
            config = catalog[section]
            assert config['class'] == Path(table).stem, (filename, section)
            for row_id, row_fields in config['rows'].items():
                for name, entry in row_fields.items():
                    key = (table, row_id, name)
                    assert fields.setdefault(key, entry) == entry, (filename, key)
    return fields


def historical_catalog_fields():
    fields = catalog_fields(HISTORICAL_CATALOGS)
    for table, row_count, field_count in ((NINJA, 41, 82), (SKILL, 567, 1134), (DETAIL, 183, 366)):
        assert len({row_id for member, row_id, _ in fields if member == table}) == row_count
        assert sum(member == table for member, _, _ in fields) == field_count
    return fields


def verify_catalog_fields(fields, inputs, outputs):
    for (table, row_id, field), entry in fields.items():
        for version in inputs:
            assert inputs[version][table][row_id][field] == entry['source'], (version, table, row_id, field)
            assert outputs[version][table][row_id][field] == entry['translation'], (version, table, row_id, field)


def verify_shared_catalogs(inputs, outputs):
    for name, table in (
        ('ninja-assist', NINJA), ('role-skills', SKILL), ('talent-skills', SKILL), ('ninja-aid-skill-titles', SKILL),
    ):
        catalog = read_json(ROOT / f'localization/{name}.zh-CN.json')
        catalog_rows = catalog['ninjaInfo']['rows'] if table == NINJA else catalog['rows']
        fields = {
            (table, row_id, field): entry
            for row_id, row in catalog_rows.items()
            for field, entry in row.items()
        }
        assert fields, name
        verify_catalog_fields(fields, inputs, outputs)
        print(f'Shared catalog {name}: {len(catalog_rows):,} rows / {len(fields):,} fields verified in each pair.')


def rule_map(entries, kind):
    fields = {}
    for entry in entries:
        member = entry['member'] if kind == 'archive' else DETAIL
        key = (member, entry['rowId'], entry['field'])
        assert key not in fields, key
        fields[key] = {part: entry[part] for part in ('source', 'translation')}
    return fields


def verify_conversion(original, actual, fields, report, label):
    original_members, original_tables = original
    actual_members, actual_tables = actual
    assert list(actual_members) == list(original_members), (label, 'Archive member names or order changed')
    assert tuple(actual_tables) == tuple(original_tables), label
    for name, original_body in original_members.items():
        if name not in original_tables:
            assert actual_members[name] == original_body, (label, name)
    expected = copy.deepcopy(original_tables)
    reviews = []
    rewritten = 0
    unchanged = 0
    for (table, row_id, field), entry in fields.items():
        class_name = Path(table).stem
        row = original_tables[table].get(row_id)
        if row is None:
            reason = 'missing-row'
        elif field not in row:
            reason = 'missing-field'
        elif not isinstance(row[field], str):
            reason = 'field-type-mismatch'
        elif row[field] != entry['source']:
            reason = 'source-mismatch'
        else:
            assert row['_class'] == class_name and str(row['id']) == row_id, (label, table, row_id)
            expected[table][row_id][field] = entry['translation']
            if row[field] == entry['translation']:
                unchanged += 1
            else:
                rewritten += 1
            continue
        reviews.append({'table': class_name, 'rowId': row_id, 'field': field, 'reason': reason})
    for table, expected_rows in expected.items():
        assert list(actual_tables[table]) == list(expected_rows), (label, table, 'row IDs or order changed')
        for row_id, expected_row in expected_rows.items():
            assert actual_tables[table][row_id] == expected_row, (label, table, row_id, 'unexpected field values')
    expected_counts = {'matched': rewritten + unchanged, 'rewritten': rewritten,
                       'unchanged': unchanged, 'skipped': len(reviews)}
    actual_counts = {field: value for field, value in report.items() if field != 'reviews'}
    assert actual_counts == expected_counts, (label, actual_counts, expected_counts)
    review_order = lambda review: (review['table'], review['rowId'], review['field'], review['reason'])
    assert sorted(report['reviews'], key=review_order) == sorted(reviews, key=review_order), (
        label, report['reviews'], reviews,
    )
    return reviews


def check_official_changes(inputs, outputs):
    old, new = inputs['old'], inputs['new']
    for table, counts, additions in (
        (NINJA, (22243, 22244), {'11008581'}),
        (SKILL, (11571, 11571), set()),
        (DETAIL, (634, 639), {str(row_id) for row_id in range(635, 640)}),
    ):
        assert (len(old[table]), len(new[table])) == counts, table
        assert new[table].keys() - old[table].keys() == additions, table
        assert old[table].keys() <= new[table].keys(), table
        for row_id in additions:
            assert outputs['new'][table][row_id] == new[table][row_id], (table, row_id)

    skill_changes = {row_id for row_id, old_row in old[SKILL].items() if new[SKILL][row_id] != old_row}
    detail_changes = {row_id for row_id, old_row in old[DETAIL].items() if new[DETAIL][row_id] != old_row}
    assert len(skill_changes) == 17, sorted(skill_changes)
    assert detail_changes == {'634'}
    assert old[DETAIL]['634']['isSkillDesc'] != new[DETAIL]['634']['isSkillDesc']
    for table, row_ids in ((SKILL, skill_changes), (DETAIL, detail_changes)):
        for row_id in row_ids:
            for field, value in new[table][row_id].items():
                if value != old[table][row_id].get(field):
                    assert outputs['new'][table][row_id][field] == value, (table, row_id, field)


def verify_originals(fixtures):
    originals = fixtures / 'original'
    old_archive = originals / 'old-item1.pkg'
    old_sample = originals / 'old-item1-cache-sample.pkg'
    old_body = old_archive.read_bytes()
    if hashlib.sha256(old_body).hexdigest() == OLD_ARCHIVE_SAMPLE_SHA:
        # Migrate an already extracted fixture that still has its Chromium cache tail.
        if old_sample.is_file():
            assert old_sample.read_bytes() == old_body
        else:
            old_sample.write_bytes(old_body)
        old_archive.write_bytes(old_body[:OLD_ARCHIVE_BODY_SIZE])
    if old_sample.is_file():
        sample = old_sample.read_bytes()
        assert hashlib.sha256(sample).hexdigest() == OLD_ARCHIVE_SAMPLE_SHA
        body = sample[:OLD_ARCHIVE_BODY_SIZE]
        magic, flags, crc, stream_size, _ = struct.unpack_from('<QIIII', sample, OLD_ARCHIVE_BODY_SIZE)
        assert magic == 0xf4fa6f45970d41d8 and flags & 1
        assert stream_size == len(body) and crc == zlib.crc32(body)
        assert body == old_archive.read_bytes()
    for filename, digest in ORIGINAL_SHA.items():
        body = (originals / filename).read_bytes()
        assert hashlib.sha256(body).hexdigest() == digest, filename


def prepare(fixtures, results):
    manifest = (fixtures / 'baseline/manifest.json').read_bytes()
    assert hashlib.sha256(manifest).hexdigest() == BASELINE_MANIFEST_SHA, 'Historical rules manifest changed'
    verify_originals(fixtures)
    filename = fixtures / 'original' / f'new-{DETAIL}'
    raw = zlib.decompress(filename.read_bytes())
    original, reader = CODEC['read_rows'](raw)
    # Row 85 stores the original key, while row 88 references that string.
    assert original['85']['keys'] == original['88']['keys'] == 'Violência'
    for row_id, inline in (('85', 1), ('88', 0)):
        reader.pos = original[row_id]['_spans']['keys'][0] + 1
        assert reader.u29() & 1 == inline, row_id
    changed, _ = CODEC['patch_rows'](raw, {
        'class': 'SkillKeyDescCFG',
        'rows': {'595': {'keys': {'source': original['595']['keys'], 'translation': CHANGED_KEYS}}},
    })
    expected = CODEC['without_spans'](original)
    expected['595']['keys'] = CHANGED_KEYS
    assert rows(changed) == expected
    (results / 'changed-original.cfg').write_bytes(zlib.compress(changed))

    assert raw.endswith(b'\x01')
    duplicate_key = CODEC['u29_bytes']((len('595') << 1) | 1) + b'595'
    # Append a second row key with an object reference before the table terminator.
    (results / 'duplicate-row.cfg').write_bytes(zlib.compress(raw[:-1] + duplicate_key + b'\x0a\x02\x01'))

    archive = zlib.decompress((fixtures / 'original/new-item1.pkg').read_bytes())
    member = archive_members(archive)[NINJA]
    name = NINJA.encode('utf-8')
    encoded_member = struct.pack('>H', len(name)) + name + struct.pack('>I', len(member)) + member
    offset = archive.index(encoded_member)
    (results / 'missing-member.pkg').write_bytes(zlib.compress(archive[:offset] + archive[offset + len(encoded_member):]))
    (results / 'duplicate-member.pkg').write_bytes(zlib.compress(archive + encoded_member))


def verify_current_rules(results, kind, historical, additions):
    expected = historical.copy()
    reused = 0
    for key, entry in additions.items():
        if (key[0] == DETAIL) != (kind == 'detail'):
            continue
        if key in historical:
            assert historical[key] == entry, (kind, 'historical rule conflict', key)
            reused += 1
        expected[key] = entry

    actual = rule_map(read_json(results / f'current-{kind}-rules.json'), kind)
    missing = expected.keys() - actual.keys()
    extra = actual.keys() - expected.keys()
    changed = sorted(key for key in expected.keys() & actual.keys() if expected[key] != actual[key])
    assert not (missing or extra or changed), (kind, 'merged rules differ from catalogs', {
        'missing': sorted(missing), 'extra': sorted(extra), 'changed': changed,
    })
    print(f'Current {kind} rules: {len(expected) - len(historical):,} additional fields, '
          f'{reused:,} fields reused from historical rules.')
    return expected


# Approved atlas roots and official names, checked against both regional recruitment tables.
WEEKLY_EXPANSION_CARDS = {
    '11015001': '机甲鸣人', '11015421': '三代风影[秽土转生]', '11015511': '圈圈脸[忍界大战]',
    '11015811': '千乃[佐助真传]', '11016111': '卑留呼[火之意志继承者]', '11016311': '壹·叁[火之意志继承者]',
    '11016511': '神秘面具男[忍者之路]', '11016611': '宇智波斑[忍者之路]', '19004701': '蛇姬[玛瑙]',
    '11011601': '绝', '11011621': '黑绝', '11011701': '宇智波斑[木叶创立]',
    '11011711': '宇智波斑[十尾人柱力]', '11011811': '宇智波止水[和服]', '11011821': '宇智波止水[须佐能乎]',
    '11009301': '汉[五尾人柱力]', '11009311': '汉[秽土转生]', '11009321': '汉[尾兽状态]',
    '11009401': '羽高[六尾人柱力]', '11009411': '羽高[秽土转生]', '11009421': '羽高[尾兽状态]',
    '11009511': '芙[秽土转生]', '11009601': '长门[秽土转生]', '11009611': '长门[青年]',
    '11009631': '长门[冬日]', '11009721': '鬼灯幻月[泳装]', '11009801': '萨姆依',
    '11010001': '萨克', '11010111': '金角·银角[兄弟集结]', '11010121': '金角[尾兽状态]',
    '11008521': '宇智波鼬[秽土转生]', '11008531': '宇智波鼬[和服]', '11008561': '宇智波鼬[新中国风]',
    '11008581': '宇智波鼬[忍者之路]', '11006041': '宇智波带土[忍界大战]', '11006071': '宇智波带土[连接十尾]',
    '11006081': '宇智波带土[沼之矛]', '11006091': '宇智波斑[红夜之刃]', '11006101': '小南',
    '11006111': '小南[神之天使]', '11006121': '小南[和服]', '11006131': '小南[青年]',
    '11006141': '小南[泳装]', '11006161': '小南[冬日]', '11004411': '波风水门',
    '11004431': '波风水门[秽土转生]', '11002401': '猿飞日斩[三代火影]', '11002421': '猿飞日斩[秽土转生]',
    '11002621': '君麻吕[恶灵之影]', '11003211': '干柿鬼鲛[鲛肌融合]', '11003301': '千手柱间[初代火影]',
}


# Field counts and SHA-256 prefixes for sorted row ID and field name pairs.
# The two signatures per root cover skills and details, respectively. The IDs
# were checked against the 2026-12-02 card audit and regional resource ledgers.
WEEKLY_EXPANSION_COVERAGE = {
    '11008581': ((34, 'ab3c068cfcf93b45'), (18, '9eb8804ef7e8da67')),
    '11015001': ((66, '5b04a03cd855e691'), (40, '405c630ce3d30a8c')),
    '11015421': ((28, 'e27007feb096632c'), (14, 'b7a734296af21e06')),
    '11015511': ((26, 'ce66e3fd674fc918'), (14, '9b94b2956bdd367a')),
    '11015811': ((32, '268d4e8cea276c09'), (26, 'f7b8b2f3271eaef4')),
    '11016111': ((30, 'adbe506daf1a332a'), (30, 'd1d733c299ef4ce3')),
    '11016311': ((44, 'fce7801e58c297d0'), (10, 'bb5e17a12a459fb1')),
    '11016511': ((24, '7e8e139aa20f1ec5'), (28, '0535cc7bf216d360')),
    '11016611': ((30, '10e275f68414f3c9'), (14, '6091e48780608efe')),
    '19004701': ((16, '94315378bddc92c3'), (6, 'e5a901aae18738c6')),
    '11011601': ((61, 'dd6392829da5f571'), (4, 'fd022f71a5b5b31d')),
    '11011621': ((20, 'd7abb20c2185a564'), (8, '20b826e8034b1bec')),
    '11011701': ((74, '2db365201b45a77f'), (12, '2aee3e2df063f396')),
    '11011711': ((78, '4febb6b9078ce732'), (52, '2f8a711bfd3df956')),
    '11011811': ((66, '495a3f35cb7b3b73'), (12, '401f480fdf97b51e')),
    '11011821': ((72, 'fb6efe49cb1ea80f'), (34, '6ba42d11810bb3e0')),
    '11009301': ((98, '6ff44bf984487f2f'), (2, '05cde423ba7c73a3')),
    '11009311': ((76, '2c429602fcac0aec'), (12, '652e1bcae43eb547')),
    '11009321': ((18, '444cd4ef48ba1768'), (8, '4653e453bcbfd55d')),
    '11009401': ((74, '9b0b9a7883152fa0'), (18, '158018e25d4b10d6')),
    '11009411': ((84, '72a02cb9de04e4fa'), (24, '314feaadcd6d76b6')),
    '11009421': ((38, '75247ba58e1458d5'), (16, '6fa32b6b2de4fb5f')),
    '11009511': ((64, '67092477832464fa'), (20, '2c8351b8b70c8ea4')),
    '11009601': ((68, '82c660e002e829d9'), (6, 'a68f3391d8e8bb64')),
    '11009611': ((16, 'de1cd5147f706787'), (0, 'e3b0c44298fc1c14')),
    '11009631': ((64, '3e4f1bf45ef89d74'), (38, 'bcc13ab6b15e2e21')),
    '11009721': ((24, '89223a1b6cbc79b9'), (10, 'e88227f7baa72e36')),
    '11009801': ((16, '2392b83f3121bb0d'), (4, 'd6b5ac85a898f27e')),
    '11010001': ((12, '052f6a9fe43f4528'), (0, 'e3b0c44298fc1c14')),
    '11010111': ((34, '4268341142ba58ae'), (26, '2d96158d138ae733')),
    '11010121': ((18, 'f374c90035be8dd8'), (8, '33418797360fbef5')),
    '11008521': ((66, 'daa525d8a8dba2ed'), (14, '661a48b37cdca693')),
    '11008531': ((18, 'e2eaccde2d042856'), (4, 'e5fbe0aff67e2527')),
    '11008561': ((20, '60e7be3cd30924c3'), (10, 'ba7a903edc03f969')),
    '11006041': ((16, 'b8e6a954287c4fef'), (0, 'e3b0c44298fc1c14')),
    '11006071': ((20, 'c8799c8aef609f65'), (12, 'c6f389cb02f8aa28')),
    '11006081': ((24, '231825e6bc8b3be4'), (20, 'dee196581332be2f')),
    '11006091': ((20, 'f8fc1af4c469371b'), (14, 'fa70ab16296a8caf')),
    '11006101': ((24, '6b471efc05d65d2c'), (6, 'b9558bf26cd7abdf')),
    '11006111': ((56, 'aab070d65ab7b70b'), (16, '412ee1f0bb9e4dbb')),
    '11006121': ((14, 'b6329259e4902669'), (4, '4510e8ed117037f2')),
    '11006131': ((14, '56004546c20f4a7f'), (2, '69d8d597968981e3')),
    '11006141': ((14, 'ad39449a9ac14bae'), (4, '190f777662929555')),
    '11006161': ((18, '7e41e892b120fb2a'), (2, 'b22711504a214777')),
    '11004411': ((16, '6fd00d50ad281ffc'), (4, 'd6b5ac85a898f27e')),
    '11004431': ((68, '1acbe2d2f6e9e77e'), (8, '168bcf2f138a072c')),
    '11002401': ((52, '0f3f13d567740894'), (4, '39c41c905fbdbff7')),
    '11002421': ((14, 'bd73a45f73739c5b'), (2, '05cde423ba7c73a3')),
    '11002621': ((80, 'fa5422ec5b56003c'), (12, '607d339d98bdc78f')),
    '11003211': ((106, '3ef3817a8a7370b3'), (6, '8a372c4c8ed44c30')),
    '11003301': ((70, '72f09e7e832ea1e3'), (2, '69d8d597968981e3')),
}


def expansion_field_signature(rows):
    fields = sorted(
        f'{row_id}.{field}'
        for row_id, row in rows.items()
        for field, entry in row.items()
        if entry['source'].strip() and entry['translation'].strip()
    )
    digest = hashlib.sha256('\n'.join(fields).encode('utf-8')).hexdigest()[:16]
    return len(fields), digest


def verify_expansion_cards(tables, added_catalogs):
    catalogs_by_root = {}
    for filename in added_catalogs:
        catalog = read_json(filename)
        root = str(catalog['rootId'])
        assert root not in catalogs_by_root, (root, 'Two catalogs claim the same expansion root')
        catalogs_by_root[root] = catalog
    assert WEEKLY_EXPANSION_COVERAGE.keys() == WEEKLY_EXPANSION_CARDS.keys(), 'Coverage baseline roots differ from atlas roots'
    missing = WEEKLY_EXPANSION_CARDS.keys() - catalogs_by_root.keys()
    assert not missing, ('Missing atlas cards', sorted(missing))
    for root, expected in WEEKLY_EXPANSION_CARDS.items():
        for section, signature in zip(('skills', 'skillDetails'), WEEKLY_EXPANSION_COVERAGE[root]):
            actual = expansion_field_signature(catalogs_by_root[root][section]['rows'])
            assert actual == signature, (root, section, 'Weekly expansion field coverage changed', actual, signature)
        row = tables[NINJA][root]
        title = row['title'].replace('【', '[').replace('】', ']')
        assert row['name'] + title == expected, (root, row['name'], title, expected)

    # The player's Scarlet Night screenshot includes a main panel and two distinct tooltips.
    for row_id, expected in {'137': '裂伤', '148': '神威标记', '190': '破防', '515': '绯夜之刃',
                             '516': '锁链', '517': '锁链', '518': '神威·虚空转移'}.items():
        row = tables[DETAIL][row_id]
        assert row['keys'] == expected and re.search(r'[一-龥]', row['desc']), (row_id, row['keys'])
    for row_id in ('21006097', '21006091', '21006094', '21006095', '21006096'):
        assert re.search(r'[一-龥]', tables[SKILL][row_id]['desc']), (row_id, 'untranslated main description')


def verify_itachi_sample(tables, reports):
    # Fixed against the in-game comparison before the new catalog was written.
    ninja = tables[NINJA]['11008581']
    assert (ninja['name'], ninja['title']) == ('宇智波鼬', '[忍者之路]')
    for row_id, cost, limit in (('21008589', 20, 10), ('21208589', 40, 40)):
        skill = tables[SKILL][row_id]
        assert skill['name'] == '佣兵集团的默契·南·朱', row_id
        assert (skill['mp'], skill['enterCd'], skill['cd']) == (cost, 0, 2), row_id
        assert f'查克拉上限为{limit}点' in re.sub(r'<[^>]+>', '', skill['desc']), row_id

    for row_id, skill_id, keys in (
        ('635', 21008589, '新效果'), ('636', 21008584, '佣兵集团的默契·青·玉'),
        ('637', 21008585, '佣兵集团的默契·零·白'), ('638', 21008586, '佣兵集团的默契·三·北'),
        ('639', 21008588, '鸦分身之术'),
    ):
        detail = tables[DETAIL][row_id]
        assert (detail['skillId'], detail['keys']) == (skill_id, keys), row_id
    effect = tables[DETAIL]['635']['desc'].replace('[', '').replace(']', '')
    for text in ('进场冷却0回合', '奥义冷却2回合', '40查克拉', '查克拉上限为40点', '极度混乱', '打断'):
        assert text in effect, text

    skill_ids = ('21008581', '21008582', '21008583', '21008584', '21008585', '21008586', '21008587',
                 '21008588', '21008589', '21208581', '21208582', '21208583', '21208584', '21208585',
                 '21208586', '21208587', '21208589')
    expected_skips = {('NinjaInfoCFG', '11008581', field, 'missing-row') for field in ('name', 'title')}
    expected_skips.update(('SkillCFG', row_id, 'desc', 'source-mismatch') for row_id in skill_ids)
    expected_skips.update(('SkillKeyDescCFG', str(row_id), field, 'missing-row')
                          for row_id in range(635, 640) for field in ('keys', 'desc'))
    actual_skips = {tuple(review[key] for key in ('table', 'rowId', 'field', 'reason'))
                    for kind in FILES for review in reports[f'current-old-{kind}']['reviews']}
    assert expected_skips <= actual_skips, ('Itachi old-pair skips', sorted(expected_skips - actual_skips))
    print('Itachi sample: name/title, both ultimate stages, five linked details and 29 old-pair skips verified.')


def check(fixtures, results):
    manifest = read_json(fixtures / 'baseline/manifest.json')
    reports = read_json(results / 'reports.json')
    catalogs = historical_catalog_fields()
    added_catalogs = sorted(set(CATALOGS.glob('ninja-target-*.zh-CN.json')) - set(HISTORICAL_CATALOGS))
    additions = catalog_fields(added_catalogs)
    inputs = {'old': {}, 'new': {}}
    outputs = {'old': {}, 'new': {}}
    resources = {}
    historical = {}
    for kind, filename in FILES.items():
        old_override = next(entry for entry in manifest['resourceOverrides'] if entry['file'] == BASELINES[kind])
        old_product = fixtures / 'baseline' / old_override['file']
        assert hashlib.sha256(old_product.read_bytes()).hexdigest() == old_override['patchedSha256']
        baseline_members, baseline_tables = read_resource(old_product, kind)
        fields = rule_map(old_override['entries'], kind)
        assert len(fields) == (11981 if kind == 'archive' else 366), kind
        historical[kind] = fields
        for version in inputs:
            original = read_resource(fixtures / 'original' / f'{version}-{filename}', kind)
            resources[kind, version] = original
            actual = read_resource(results / f'historical-{version}-{filename}', kind)
            label = f'historical-{version}-{kind}'
            reviews = verify_conversion(original, actual, fields, reports[label], label)
            assert not reviews, (label, reviews)
            inputs[version].update(original[1])
            outputs[version].update(actual[1])
            if version == 'old':
                assert list(actual[0]) == list(baseline_members)
                assert actual[1] == baseline_tables, kind
                for name in set(actual[0]) - set(actual[1]):
                    assert actual[0][name] == baseline_members[name], name

    verify_catalog_fields(catalogs, inputs, outputs)
    verify_shared_catalogs(inputs, outputs)
    check_official_changes(inputs, outputs)

    expected = copy.deepcopy(outputs['new'][DETAIL])
    expected['595']['keys'] = CHANGED_KEYS
    assert read_resource(results / 'changed-localized.cfg', 'detail')[1][DETAIL] == expected
    changed_report = reports['changed-detail']
    assert changed_report['matched'] == 365 and changed_report['skipped'] == 1, changed_report
    assert changed_report['rewritten'] == reports['historical-new-detail']['rewritten'] - 1, changed_report
    assert changed_report['unchanged'] == reports['historical-new-detail']['unchanged'], changed_report
    assert len(changed_report['reviews']) == 1, changed_report
    review = changed_report['reviews'][0]
    assert tuple(review[key] for key in ('table', 'rowId', 'field', 'reason')) == (
        'SkillKeyDescCFG', '595', 'keys', 'source-mismatch',
    ), review

    expected = copy.deepcopy(inputs['new'][DETAIL])
    expected['88']['keys'] = '暴力'
    assert read_resource(results / 'shared-string-localized.cfg', 'detail')[1][DETAIL] == expected
    print('Both official pairs: 27 catalogs / 1,582 fields each; 12,347 migrated rules; full decoded tables and old pack match.')
    print('Preserved 1 new ninja, 5 new details, 17 changed skills, detail 634 and all unrelated members and fields.')
    print('Verified a single source-mismatch review and independent rewriting of an AMF3 string reference.')

    current_tables = {}
    for kind, filename in FILES.items():
        fields = verify_current_rules(results, kind, historical[kind], additions)
        for version in inputs:
            actual = read_resource(results / f'current-{version}-{filename}', kind)
            label = f'current-{version}-{kind}'
            reviews = verify_conversion(resources[kind, version], actual, fields, reports[label], label)
            if version == 'new':
                assert not reviews, (label, 'unexpected skips', reviews)
                current_tables.update(actual[1])
            for review in reviews:
                print(f"{label} skipped {review['table']} {review['rowId']}.{review['field']} ({review['reason']})")
    verify_expansion_cards(current_tables, added_catalogs)
    verify_itachi_sample(current_tables, reports)
    print(f'Current rules: {len(added_catalogs)} added catalogs; both complete pairs and all skip reports verified.')


if __name__ == '__main__':
    action, fixtures, results = sys.argv[1:]
    {'prepare': prepare, 'check': check}[action](Path(fixtures), Path(results))
