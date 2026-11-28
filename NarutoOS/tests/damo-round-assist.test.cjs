// Focused behavior checks for the native one-round damo assistant in each region.
// The AS3 methods under test are translated mechanically; hit/reward judgment remains
// in the game's existing onHammerHit path and is not simulated as a server protocol.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const files = [
  'flash-patches/damo-yuandanji-9.39Build301/com/tencent/morefun/naruto/plugin/operatingActivity/activitys/yuanDanJi/pageView/DaMoPage.as',
  'flash-patches/damo-yuandanji-9.39Build301/com/tencent/morefun/naruto/plugin/operatingActivity/activitys/yuanDanJi/pageView/daMo/DaMoGame.as',
  'flash-patches/damo-weekend-cn-11.40Build301/com/tencent/morefun/naruto/plugin/operatingActivity/activitys/daMoTiaoZhan/pageView/DaMoPage.as',
  'flash-patches/damo-weekend-cn-11.40Build301/com/tencent/morefun/naruto/plugin/operatingActivity/activitys/daMoTiaoZhan/pageView/daMo/DaMoGame.as',
];

function method(source, name) {
  const match = new RegExp(`(?:public|private|protected) function (?:get )?${name}\\s*\\(`).exec(source);
  assert(match, `AS3 method ${name} exists`);
  const open = source.indexOf('{', match.index);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(match.index, i + 1);
  }
  throw new Error(`Unclosed AS3 method ${name}`);
}

function gameHarness(source) {
  const snippets = ['assistCompleteRound', 'isAssistActive', 'isGameOver', 'finishAssist', 'cancelAssist', 'getAssistPoint', 'runAssistFrame']
    .map(name => method(source, name))
    .map(text => text.replace(/\b(?:public|private|protected) function get /g, 'get ')
      .replace(/\b(?:public|private|protected) function /g, '')
      .replace(/for each\((\w+) in ([^)]+)\)/g, 'for ($1 of $2)'));
  const code = `
    type Boolean = boolean; type int = number; type CylinderView = any;
    class Point { constructor(x, y) { this.x = x; this.y = y; } }
    class Harness {
      _isStart = true; _isGameOver = false; _assistActive = false; _assistStartedAt = 0;
      _hitCount = 3; _progress = { isPerfect: () => true }; _hammer = { globalPoint: { x: 12 } };
      _cylinders = [{ floor: 1, topGlobal: { y: 6 }, bottomGlobal: { y: 20 } }];
      hits = []; statuses = [];
      onAssistStatus(status, hits) { this.statuses.push([status, hits]); }
      onHammerHit(point) { this.hits.push(point); this._hitCount++; }
      ${snippets.join('\n')}
    }
    Harness;
  `;
  const translated = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020 }, reportDiagnostics: true });
  assert.equal(translated.diagnostics.length, 0, translated.diagnostics.map(d => d.messageText + ' near ' + code.slice(Math.max(0, d.start - 35), d.start + 50)).join('\n'));
  return vm.runInNewContext(translated.outputText, { getTimer: () => 1000 });
}

test('both regions keep one native current-round button outside the locked game container', () => {
  for (const pagePath of [files[0], files[2]]) {
    const source = fs.readFileSync(path.join(root, pagePath), 'utf8');
    assert.match(source, /import naruto\.component\.controls\.ButtonNormalBlue;/);
    assert.match(source, /native\.label = "完成本轮";/);
    assert.match(method(source, 'initUI'), /this\.createAssistButton\(\)/,
      'the button is installed when this page initializes');
    assert.match(method(source, 'createAssistButton'), /this\.m_baseView\.addChild\(this\.assistButton\)/);
    assert.match(method(source, 'show'), /updateAssistButton/);
    assert.match(method(source, 'hide'), /updateAssistButton/);
    assert.doesNotMatch(source, /完美敲击一次|assistOnePerfectHit|createAssistControls/);
    assert.match(method(source, 'onAssistClick'), /stopImmediatePropagation\(\)/);
    assert.match(method(source, 'onAssistClick'), /game\.assistCompleteRound\(\)/);
    assert.doesNotMatch(method(source, 'onAssistClick'), /applyStart|game\.start\(\)/);
  }
  const cn = fs.readFileSync(path.join(root, files[2]), 'utf8');
  assert.match(method(cn, 'setMouseEnable'), /this\.view\.parent\.mouseChildren = param1/,
    'CN retains mouseChildren=false while running');
  assert.match(cn, /this\.assistButton\.mouseEnabled = this\.assistButton\.visible/,
    'the visible hit target absorbs repeats instead of passing them to HammerView on stage');
  const br = fs.readFileSync(path.join(root, files[0]), 'utf8');
  assert.match(method(br, 'setMouseEnable'), /this\.view\.parent\.mouseChildren = param1/,
    'BR restores its original parent lock while the external button remains usable');
  for (const pagePath of [files[0], files[2]]) {
    const source = fs.readFileSync(path.join(root, pagePath), 'utf8');
    const query = method(source, 'applyQuery');
    const start = method(source, pagePath === files[0] ? 'startGame' : 'applyStart');
    const award = method(source, 'applyAward');
    assert.match(query, /this\.onQueryS2C/);
    assert.match(start, /this\.onStartS2C/);
    assert.match(award, /this\.onAwardS2C/);
    assert.doesNotMatch(query + start + award, /function\(param1:ProtoDharmaHitRsp\)/,
      'protocol requests retain their original stable callback references');
    if (pagePath === files[2]) assert.match(method(source, 'onReturn'), /\+\+this\._generation/);
    assert.match(method(source, 'onStartS2C'), /_startGeneration != this\._generation/);
  }
  const cnView = fs.readFileSync(path.join(root, 'flash-patches/damo-weekend-cn-11.40Build301/com/tencent/morefun/naruto/plugin/operatingActivity/activitys/daMoTiaoZhan/DaMoTiaoZhanView.as'), 'utf8');
  assert.match(method(cnView, 'onClickBack'), /_curPage\.onReturn\(\)/);
});

for (const gamePath of [files[1], files[3]]) {
  test(`${gamePath.includes('damo-weekend-cn') ? 'CN' : 'BR'} resumes and completes only the current round through normal hits`, () => {
    const source = fs.readFileSync(path.join(root, gamePath), 'utf8');
    const Game = gameHarness(source);
    const game = new Game();
    assert.equal(game.assistCompleteRound(), true);
    assert.equal(game.assistCompleteRound(), false, 'a second request cannot start another assistant run');
    assert.equal(game._hitCount, 3, 'starting the assistant preserves in-progress round state');
    game._progress.isPerfect = () => false;
    game.runAssistFrame();
    assert.equal(game.hits.length, 0, 'wait for the normal hit window');
    game._progress.isPerfect = () => true;
    for (let i = 0; i < 3; i++) game.runAssistFrame();
    assert.equal(game._hitCount, 6);
    assert.equal(game.hits.length, 3);
    assert.equal(JSON.stringify(game.hits.map(p => [p.x, p.y])), JSON.stringify([[12, 13], [12, 13], [12, 13]]));
    assert.equal(game.isAssistActive, false);
    assert.equal(game.statuses.at(-1)[0], 'round-complete');
    game.runAssistFrame();
    assert.equal(game.hits.length, 3, 'after round completion no hit or next round is started');
    assert.match(method(source, 'stop'), /this\.cancelFrist\(\)/,
      'leaving during the first-entry guide clears the stale callback');
    assert.match(method(source, 'onHammerHit'), /this\.applyAward\(\)/,
      'reward requests remain on the original successful-hit path');
    assert.match(method(source, 'roundEnd'), /this\._round \+ 1 > this\._roundMax/);
    assert.match(source, /private var _roundMax:int = 1/);
  });

  test(`${gamePath.includes('damo-weekend-cn') ? 'CN' : 'BR'} cancellation clears only assistant state`, () => {
    const source = fs.readFileSync(path.join(root, gamePath), 'utf8');
    const Game = gameHarness(source);
    const game = new Game();
    game._isStart = false;
    assert.equal(game.assistCompleteRound(), false, 'a player must start the game');
    game._isStart = true;
    game._isGameOver = true;
    assert.equal(game.assistCompleteRound(), false, 'a finished game cannot restart via assist');
    game._isGameOver = false;
    assert.equal(game.assistCompleteRound(), true);
    game.cancelAssist();
    assert.equal(game.isAssistActive, false);
    assert.equal(game._isStart, true, 'cancel does not end the manually started game');
    assert.equal(game._hitCount, 3, 'cancel does not reset the current round');
    assert.equal(game.statuses.at(-1)[0], 'cancelled');
  });
}
