const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const files = {
  activity940: 'activity-assist-9.40Build300/OperatingActivityPlugin.original.swf',
  activity943: 'damo-weekly-verify/9.43.swf',
  hudBR: 'HudPlugin-PT_NarutoAlpha9.43Build300.swf',
  hudCN: 'r2-cn-native/HudPlugin.swf',
};

// A normal checkout never probes captured data. Opting in makes missing evidence fatal.
module.exports = function sample(name, keys, run) {
  const required = process.env.NARUTO_REQUIRE_SAMPLES === '1';
  const inputs = keys.map(key => files[key]);
  test('sample: ' + name, {
    skip: !required && '需 pnpm test:samples 和本机原件 ' + inputs.join(', '),
  }, t => {
    const base = process.env.NARUTO_SAMPLE_ROOT || path.resolve(__dirname, '../../.test-artifacts');
    const paths = inputs.map(file => path.join(base, file));
    const missing = paths.filter(file => !fs.existsSync(file));
    if (missing.length) throw Error('缺少必需原件，未执行兼容验证 ' + missing.join(', '));
    return run(t, ...paths);
  });
};
