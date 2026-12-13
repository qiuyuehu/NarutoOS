const runFlashResult = require('../fixtures/flash-result-runtime.cjs');

runFlashResult({
  name: 'quiz-window-flash',
  fixture: process.env.QUIZ_WINDOW_SWF,
  resultCallback: 'quizWindowResult',
  expectedPasses: process.env.QUIZ_EXPIRY_PROBE === 'true' ? 14 : 38,
  timeoutMs: 55000,
  version: '34.0.0.384',
});
