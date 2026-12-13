import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

function replaceOnce(text, before, after) {
  const at = text.indexOf(before);
  assert.ok(at >= 0 && at === text.lastIndexOf(before), '测验试点找不到唯一替换点 ' + before);
  return text.slice(0, at) + after + text.slice(at + before.length);
}

const runners = ['CnQuizRun.as', 'BrQuizRun.as'];

function shareReader(files) {
  const implementations = runners.map(name => {
    const methods = files.get(name).match(/^        private static function readRemaining\(text:TextField\):int\n[^]*?^        }\n\n/gm);
    assert.equal(methods?.length, 1, name + ' 的题数读取方法已变化');
    return methods[0];
  });
  assert.equal(implementations[0], implementations[1], '两服读取方法不同，停止共享试验');
  const method = implementations[0];
  for (const name of runners) {
    const run = replaceOnce(files.get(name), method, '');
    files.set(name, replaceOnce(run, '= readRemaining(', '= QuizBox.readRemaining('));
  }
  const box = replaceOnce(files.get('QuizBox.as'), '    import flash.display.Stage;',
    '    import flash.display.Stage;\n    import flash.text.TextField;');
  const marker = '        public static function readQuestionNumber(';
  files.set('QuizBox.as', replaceOnce(box, marker, method.replace('private static', 'public static') + marker));
}

function observeExpiry(files) {
  // Keep the real one-shot timers and key lookup. Only the BR network deadline runs faster.
  files.set('QuizWait.as', replaceOnce(files.get('QuizWait.as'), 'new Timer(ms, 1)',
    'new Timer(ms == 900000 ? 1500 : ms, 1)'));
  for (const name of runners) {
    const marker = '            if (remaining < 0)';
    files.set(name, replaceOnce(files.get(name), marker,
      '            view.observedRemaining = remaining;\n            view.observedTimeout = questionTimeout;\n' + marker));
  }
}

export function prepareQuizSources(production, artifacts, candidate, probe) {
  if (!candidate && !probe) return production;
  const directory = 'narutoos/daily';
  const source = path.join(production, directory);
  const files = new Map();
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    assert.ok(entry.isFile() && /\.(as|asinc|png)$/.test(entry.name), '未预期的日常源码项 ' + entry.name);
    files.set(entry.name, fs.readFileSync(path.join(source, entry.name), entry.name.endsWith('.as') ? 'utf8' : null));
  }
  if (candidate) shareReader(files);
  if (probe) observeExpiry(files);
  // Probe trees cannot be mistaken for the candidate input to a HUD build.
  const output = path.join(artifacts, probe ? 'expiry-probe' : 'src');
  fs.mkdirSync(path.join(output, directory), { recursive: true });
  for (const [name, data] of files) fs.writeFileSync(path.join(output, directory, name), data, { flag: 'wx' });
  return output;
}
