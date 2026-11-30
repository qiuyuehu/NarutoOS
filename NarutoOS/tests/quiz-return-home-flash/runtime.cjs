const runFlashResult = require('../fixtures/flash-result-runtime.cjs');

runFlashResult({
  name: 'quiz-return-home-flash',
  fixture: process.env.QUIZ_RETURN_HOME_SWF,
  resultCallback: 'quizReturnHomeResult',
  expectedPasses: 17,
  version: '34.0.0.384',
  timeoutMs: 20000,
});
