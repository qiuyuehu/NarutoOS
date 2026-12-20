import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import electron from 'electron';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import metrics from '../tests/helpers/performance.cjs';

const base=fixtureDirectory('native-core-network-');
const file=path.join(base,'report.json'), meter=path.join(base,'measure');
console.log(path.relative(process.cwd(),file));
execFileSync('/usr/bin/xcrun',['clang','tests/helpers/performance.c','-o',meter]);
const outfile=path.join(base,'main.cjs');
buildSync({entryPoints:['tests/network-memory-window.cjs'],outfile,bundle:true,platform:'node',target:'node12',external:['electron']});
const report={head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),initial:metrics.pressure(),runs:[]};
for(const small of [0,1,1,0,0,1]){
  const p=metrics.pressure();
  assert(p.query===0 && p.level<4 && p.freePercent>15 && p.swapMiB<report.initial.swapMiB+512,'memory pressure');
  const root=fs.mkdtempSync(path.join(base,'run-'));
  const result=spawnSync(electron,[outfile,'-ApplePersistenceIgnoreState','YES'],{timeout:120000,stdio:'inherit',
    env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,PERF_METER:meter,HOME:root,CFFIXED_USER_HOME:root,SMALL:String(small)}});
  assert.equal(result.status,0);
  const run=JSON.parse(fs.readFileSync(path.join(root,'run.json')));
  console.log(small,run.peak.total,run.resident.total,run.resident.groups.Renderer.footprintMiB,run.elapsed);
  report.runs.push({...run,pressure:p});
  fs.writeFileSync(file,JSON.stringify(report,null,2));
}
