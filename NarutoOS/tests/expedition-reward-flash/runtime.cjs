const runFlashResult = require('../fixtures/flash-result-runtime.cjs');

runFlashResult({
  name: 'expedition-reward-flash',
  fixture: process.env.EXPEDITION_REWARD_SWF,
  resultCallback: 'expeditionRewardResult',
  expectedPasses: 9,
  timeoutMs: 20000,
});
