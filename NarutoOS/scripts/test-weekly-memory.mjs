// No official resources or network. Generate independent expected bytes before
// starting the measured process so compression setup cannot inflate its peak.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import electron from 'electron';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import metrics from '../tests/helpers/performance.cjs';

const root = fixtureDirectory('native-core-weekly-memory-');
console.log(path.relative(process.cwd(), path.join(root,'report.json')));
const meter = path.join(root,'measure');
execFileSync('/usr/bin/xcrun',['clang','tests/helpers/performance.c','-o',meter]);
const files = ['cache','worker','response'].map(name=>'src/main/weekly-localization-'+name+'.ts');
buildSync({entryPoints:files,outdir:root,bundle:true,platform:'node',target:'node12'});
const sha = body => createHash('sha256').update(body).digest('hex');
const string = text => Buffer.concat([Buffer.from([Buffer.byteLength(text)*2+1]), Buffer.from(text)]);
function member(name, data) {
  const n = Buffer.alloc(2), size = Buffer.alloc(4);
  n.writeUInt16BE(name.length); size.writeUInt32BE(data.length);
  return Buffer.concat([n,Buffer.from(name),size,data]);
}
function archive(padding, text) {
  // One dynamic AMF3 root, one sealed SkillCFG row with integer id=1.
  const skill = Buffer.concat([Buffer.from([10,11,1]),string('1'),Buffer.from([10,35]),
    string('SkillCFG'),string('id'),string('name'),Buffer.from([4,1,6]),string(text),Buffer.from([1])]);
  return Buffer.concat([member('config/skill/SkillCFG.cfg',skill),
    member('config/user/NinjaInfoCFG.cfg',Buffer.from([10,11,1,1])),member('synthetic.bin',padding)]);
}
const samples = [];
for (let i=0;i<4;i++) {
  const padding = Buffer.alloc(6*1024*1024);
  let seed=193+i;
  for(let j=0;j<padding.length;j+=4) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    padding.writeUInt32LE(seed>>>0,j);
  }
  const input = deflateSync(archive(padding,'source'));
  fs.writeFileSync(path.join(root,'input-'+i),input);
  samples.push({ input:sha(input), output:sha(archive(padding,'合成译文')) });
}
fs.writeFileSync(path.join(root,'samples.json'),JSON.stringify(samples));
const report = { head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
  bundles:files.map(file=>sha(fs.readFileSync(path.join(root,path.basename(file,'.ts')+'.js')))),runs:[] };
for (const count of [1,4]) for (let round=0;round<3;round++) {
  const pressure = metrics.pressure();
  assert(pressure.query===0 && pressure.level<4 && pressure.freePercent>15, 'memory pressure');
  const work=fs.mkdtempSync(path.join(root,'run-'));
  const result=spawnSync(electron,['tests/weekly-memory-window.cjs',work,String(count),'-ApplePersistenceIgnoreState','YES'],{
    env:{PATH:process.env.PATH,HOME:work,CFFIXED_USER_HOME:work,TMPDIR:process.env.TMPDIR,PERF_METER:meter},
    stdio:'inherit',timeout:90000 });
  assert.equal(result.status,0,'isolated weekly resource check');
  const row=JSON.parse(fs.readFileSync(path.join(work,'result.json')));
  assert.deepEqual(row.outputs,report.runs.find(r=>r.count===count)?.outputs??row.outputs);
  report.runs.push({count,round,pressure,...row});
  console.log({count,round,peakMiB:row.peakMiB,elapsedMs:row.elapsedMs});
  fs.writeFileSync(path.join(root,'report.json'),JSON.stringify(report,null,2));
}
