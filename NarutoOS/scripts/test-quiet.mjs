import { runGroup } from './launcher-report.mjs';

if (process.argv.length !== 2) throw Error('安静检查不接受参数');
await runGroup('quiet');
