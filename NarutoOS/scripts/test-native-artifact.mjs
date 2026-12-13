// Compile only the production resolver. Synthetic libraries are read, never loaded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import { beginNativeBuild, currentGameSpeed, stageGameSpeed } from './game-speed-artifact.mjs';

const root = fixtureDirectory('native-artifact-');
const native = path.join(root, 'dist/prototype/native');
const main = path.join(root, 'main.swift');
const binary = path.join(root, 'resolver');
const source = path.resolve(import.meta.dirname, '../src/prototype/native/GameSpeedArtifact.swift');
const read = project => execFileSync(binary, [project], { encoding: 'utf8' }).trim();
try {
  fs.writeFileSync(main, 'print(currentSpeedLibrary(project: CommandLine.arguments[1]) ?? "disabled")');
  fs.mkdirSync(path.join(root, 'assets/game-speed'), { recursive: true });
  fs.writeFileSync(path.join(root, 'assets/game-speed/libgame-speed.dylib'), 'stale');
  for (const intel of [false, true]) {
    execFileSync('/usr/bin/xcrun', ['swiftc', ...(intel ? ['-D', 'NARUTO_INTEL_TEST'] : []),
      '-module-cache-path', path.join(root, 'cache'), source, main, '-o', binary]);
    assert.equal(read(root), 'disabled');
    const finish = beginNativeBuild(native, intel);
    assert.equal(read(root), 'disabled');
    finish(file => fs.writeFileSync(file, 'current'));
    const current = currentGameSpeed(native, intel);
    assert.equal(read(root), current.source);
    const staged = path.join(root, intel ? 'intel' : 'normal');
    const destination = path.join(staged, 'dist/prototype/native');
    stageGameSpeed(native, destination, intel, current.record.id, file => fs.appendFileSync(file, ' synthetic signature'));
    assert.equal(read(staged), currentGameSpeed(destination, intel).source);
    fs.appendFileSync(current.source, 'damage');
    assert.equal(read(root), 'disabled');
    if (!intel) {
      beginNativeBuild(native, false)(() => { throw Error('模拟编译失败'); });
      assert.equal(read(root), 'disabled');
    }
  }
  console.log('原生变速组件开发与装配取件检查通过');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
