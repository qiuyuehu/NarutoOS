const { execFileSync, spawnSync } = require('child_process');
const assert = require('assert');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore','pipe','pipe'] }).trim();

function pressure() {
  const query = spawnSync('/usr/bin/memory_pressure', ['-Q'], { encoding: 'utf8' });
  const swapMiB = Number(run('/usr/sbin/sysctl', '-n', 'vm.swapusage').match(/used\s*=\s*([\d.]+)M/)[1]);
  return { level: Number(run('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level')),
    query: query.status, freePercent: Number(query.stdout.match(/(\d+)%/)[1]), swapMiB };
}

function usage(roles) {
  const ids = Object.keys(roles);
  const rows = run(process.env.PERF_METER, ...ids).split('\n').map(line => {
    const [pid,cpuSeconds,rss,bytes,peak,written] = line.split(' ').map(Number);
    return { pid,role:roles[pid],cpuSeconds,rssKiB:rss/1024,footprintMiB:bytes/1048576,
      lifetimePeakMiB:peak/1048576,written };
  });
  assert(rows.length === ids.length && rows.every(row => row.role && row.footprintMiB > 0));
  return rows;
}

function delta(start, end, ms) {
  assert.deepStrictEqual(start.map(p => p.pid), end.map(p => p.pid));
  return end.map((row, i) => ({ role: row.role, secondsPerMinute: (row.cpuSeconds - start[i].cpuSeconds) * 60000 / ms }));
}
module.exports = { pause, pressure, usage, delta };
