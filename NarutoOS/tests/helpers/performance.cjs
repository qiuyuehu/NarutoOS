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

// Process footprint is not a measure of texture bytes. Group the toolbar with
// renderers and keep raw PID samples so shared plugins are counted only once.
function groups(rows) {
  const result = {};
  for (const row of rows) {
    const label = row.role === 'Pepper Plugin' ? 'Plugin' :
      /^(game\d+|toolbar|Tab|Renderer)$/.test(row.role) ? 'Renderer' :
      ['Host','GPU'].includes(row.role) ? row.role : 'Other';
    const group = result[label] ||= { count:0, footprintMiB:0, cpuSeconds:0 };
    group.count++;
    group.footprintMiB += row.footprintMiB;
    group.cpuSeconds += row.cpuSeconds;
  }
  return result;
}

function breakdown(sample) {
  const first=groups(sample.start), last=groups(sample.end);
  const points=(sample.samples.length ? sample.samples.map(s=>s.processes) : [sample.end]).map(groups);
  for(const [key,group] of Object.entries(last)){
    group.secondsPerMinute=(group.cpuSeconds-first[key].cpuSeconds)*60000/sample.elapsed;
    const values=points.map(p=>p[key].footprintMiB).sort((a,b)=>a-b);
    group.medianMiB=(values[Math.floor((values.length-1)/2)]+values[Math.floor(values.length/2)])/2;
  }
  return last;
}
module.exports.groups=groups;
module.exports.breakdown=breakdown;
