module.exports = async ({ call, wait, pass, assert, setFlashSpeed }) => {
  await call('reset', 'direct');
  await call('entry');
  await call('select');
  await call('execute');
  await call('openWanted', 'ready');
  const started = await call('closeWanted');
  await wait(1000);
  const atOne = await call('state');
  await setFlashSpeed(10);
  await wait(3000);
  const atTen = await call('state');
  assert.ok(atTen.gameTime - atOne.gameTime > 20000,
    `Flash did not accelerate under SIGXCPU: ${JSON.stringify({atOne, atTen})}`);
  await setFlashSpeed(1);
  await wait(3000);
  const backAtOne = await call('state');
  const returnedRateDelta = backAtOne.gameTime - atTen.gameTime;
  assert.ok(returnedRateDelta > 1000 && returnedRateDelta < 12000,
    `Flash did not return to 1x under SIGUSR2: ${JSON.stringify({atTen, backAtOne})}`);
  assert.equal(started.nativeStarts, 1);
  pass('SIGXCPU and SIGUSR2 switch only this Flash process between 10x and 1x');
  return {};
};
