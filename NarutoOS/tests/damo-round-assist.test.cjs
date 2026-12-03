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

function methods(source, names) {
  return names.map(name => method(source, name))
    .map(text => text.replace(/\b(?:public|private|protected) function get /g, 'get ')
      .replace(/\b(?:public|private|protected) function /g, '')
      .replace(/for each\((\w+) in ([^)]+)\)/g, 'for ($1 of $2)'));
}

function compile(code, globals = {}) {
  const translated = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020 }, reportDiagnostics: true });
  assert.equal(translated.diagnostics.length, 0, translated.diagnostics.map(d => d.messageText + ' near ' + code.slice(Math.max(0, d.start - 35), d.start + 50)).join('\n'));
  return vm.runInNewContext(translated.outputText, globals);
}

function gameHarness(source, nativeHits = false) {
  const names = ['assistCompleteRound', 'isAssistActive', 'isGameOver', 'finishAssist', 'cancelAssist', 'getAssistPoint', 'runAssistFrame'];
  if (nativeHits) names.push('onLoop', 'onHammerHit', 'onAwardResult', 'onAssistTimeout',
    'sendNextAward', 'onAwardTimeout', 'onClickStart');
  const snippets = methods(source, names);
  const code = `
    type Boolean = boolean; type int = number; type CylinderView = any;
    class Point { constructor(x, y) { this.x = x; this.y = y; } }
    class Harness {
      _isStart = true; _isGameOver = false; _assistActive = false; _assistStartedAt = 0;
      _hitCount = 3; _progress = { isPerfect: () => true };
      _cylinders = [{ floor: 1, topGlobal: { y: 6 }, bottomGlobal: { y: 20 } }];
      _pendingAwards = 0; _time = 0; _timestamp = 1000;
      _assistDeadline = { started: false, reset() {}, start() { this.started = true; }, stop() { this.started = false; } };
      _awardDeadline = { ...this._assistDeadline }; _awardReplyMissing = false;
      view = { container_cylinder: { x: 100 } }; _hammer = { globalPoint: { x: 12 }, localPoint: { x: 12 } };
      hits = []; statuses = [];
      onAssistStatus(status, hits) { this.statuses.push([status, hits]); }
      ${nativeHits ? `
      updateCylinders() {}
      updateLight() {}
      showEffect() {}
      showHitLight() {}
      moveAllTop() {}
      roundEnd() { this._isGameOver = true; }
      ` : 'onHammerHit(point) { this.hits.push(point); this._hitCount++; }'}
      ${snippets.join('\n')}
    }
    Harness;
  `;
  return compile(code, { getTimer: () => 1000, int: Math.trunc });
}

function progressHarness(gamePath) {
  const source = fs.readFileSync(path.join(root, path.dirname(gamePath), 'ProgressView.as'), 'utf8');
  const snippets = methods(source, ['render', 'moveToPerfect', 'move', 'checkEnter', 'shift', 'isPerfect', 'getScore']);
  return compile(`
    class MovePointUI { x = 0; y = 0; }
    class Point {
      constructor(x, y) { this.x = x; this.y = y; }
      static distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    }
    class Progress {
      _ui = { point0: { x: 0 }, point7: { x: 100 }, point_meddle: { x: 50, y: 65 },
        mc_perfect: { x: 50, width: 8 }, addChild() {} };
      _movePointArr = []; _speed = 160; _isStop = false;
      _enterCount = 0; _shiftCount = 0; _maxCount = 100;
      small() {}
      playEff() {}
      ${snippets.join('\n')}
    }
    Progress;
  `);
}

function gameWithAwards(gamePath) {
  const Game = gameHarness(fs.readFileSync(path.join(root, gamePath), 'utf8'), true);
  const Progress = progressHarness(gamePath);
  const game = new Game();
  game._progress = new Progress();
  game._hitCount = 0;
  game._cylinders = Array.from({length: 6}, () => ({
    floor: 1, topGlobal: {y: 6}, bottomGlobal: {y: 20}, targetX: 0, hitTest: () => true,
  }));
  game.awards = 0;
  game.applyAward = () => { game.awards++; };
  function frame(gameMilliseconds) {
    game._timestamp = 1000 - gameMilliseconds;
    game.onLoop();
  }
  return {game, frame};
}

for (const [region, gamePath] of [['BR', files[1]], ['CN', files[3]]]) {
  test(`${region} positions the current marker on the first assisted frame without pulling a passed marker back`, () => {
    const Progress = progressHarness(gamePath);
    for (const [start, expected] of [[null, 46], [20, 46], [51, 51], [58, 59.6]]) {
      const progress = new Progress();
      if (start !== null) progress._movePointArr.push({x: start});
      progress.render(0, 10, 10, true);
      assert.equal(progress._movePointArr[0].x, expected);
      assert.equal(progress.isPerfect(), start !== 58);
    }
    const progress = new Progress();
    progress._movePointArr.push({x: 58});
    progress.render(0, 1000, 1000, true);
    assert.equal(progress._movePointArr.length, 0);
    progress.render(0, 1000, 2000, true);
    assert.equal(progress.getScore(), 100, 'new markers reach the valid window even when a frame spans it');
    progress.shift();
    progress.render(0, 10, 2010, false);
    assert.equal(progress._movePointArr[0].x, 1.6, 'manual rendering resumes with native movement');
  });

  test(`${region} waits for each native award and settles exactly one round with uneven game time`, () => {
    const {game, frame} = gameWithAwards(gamePath);
    game.assistCompleteRound();
    assert.equal(game._assistDeadline.started, true);
    for (let hit = 1; hit <= 6; hit++) {
      frame(hit % 2 ? 16 : 2000);
      assert.equal(game.awards, hit);
      assert.equal(game._isGameOver, false, 'the round waits for the final award');
      frame(5000);
      game.onHammerHit({x: 12, y: 13});
      assert.equal(game.awards, hit, 'frames and manual stage hits cannot overlap a pending award');
      game.onAwardResult(true);
    }
    frame(16);
    assert.equal(game._isGameOver, true);
    assert.equal(game.awards, 6);
    assert.equal(game.statuses.at(-1)[0], 'round-complete');
    assert.equal(game._assistDeadline.started, false);
  });

  test(`${region} preserves consecutive manual hits and drains their awards before an assisted hit`, () => {
    const {game, frame} = gameWithAwards(gamePath);
    for (let hit = 0; hit < 2; hit++) {
      frame(312);
      game.onHammerHit({x: 12, y: 13});
    }
    assert.equal(game._hitCount, 2, 'manual hits still take effect immediately');
    assert.equal(game.awards, 1, 'manual hits also share the native response listener');
    game.assistCompleteRound();
    frame(16);
    assert.equal(game.awards, 1);
    game.onAwardResult(true);
    frame(16);
    assert.equal(game.awards, 2, 'the queued manual reward goes first');
    assert.equal(game._hitCount, 2);
    game.onAwardResult(true);
    frame(16);
    assert.equal(game.awards, 3, 'the next assisted hit starts after both manual rewards');
    assert.equal(game._hitCount, 3);
  });

  test(`${region} stops on cancellation, a rejected award or scheduler timeout without repeating a hit`, () => {
    for (const stop of [
      game => { game.cancelAssist(); game.onAwardResult(true); },
      game => game.onAwardResult(false),
      game => { game.onAssistTimeout(); game.onAwardResult(true); },
      game => game.onAwardTimeout(),
    ]) {
      const {game, frame} = gameWithAwards(gamePath);
      game.assistCompleteRound();
      frame(16);
      stop(game);
      frame(16);
      assert.equal(game.awards, 1);
      assert.equal(game.isAssistActive, false);
      assert.equal(game._assistDeadline.started, false);
    }
  });

  test(`${region} leaves a stalled final award without attributing its late reply to another round`, () => {
    const {game, frame} = gameWithAwards(gamePath);
    game._hitCount = 5;
    game.assistCompleteRound();
    frame(16);
    let starts = 0;
    game.applyStart = () => { starts++; };
    game.onClickStart();
    assert.equal(starts, 0, 'a pending award prevents a premature new round');
    game.onAwardTimeout();
    assert.equal(game._isGameOver, true);
    game.onClickStart();
    assert.equal(starts, 0);
    game.onAwardResult(true);
    game.onClickStart();
    assert.equal(starts, 1, 'a late reply drains the outstanding award before another game can start');
    assert.equal(game.awards, 1);
  });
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
    assert.match(award, /this\.onAwardS2C,null,false,2\)/,
      'protocol errors reach the same callback as successful awards');
    assert.match(method(source, 'onAwardS2C'), /response\.error != 0[\s\S]*this\.game\.onAwardResult\(false\)/);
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
    assert.match(method(source, 'onHammerHit'), /this\.(applyAward|sendNextAward)\(\)/,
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
