import assert from 'node:assert/strict';

export async function exercisePasswordConflicts(request, check, operationId, otherOperation) {
  const host = { role: 'host' };
  const account = { origin:'https://passport.narutowebgame.com', username:'synthetic-race' };
  const input = { ...account, operationId, password:'synthetic-game' };
  const lookup = async () => (await request('credentials.metadata')).records.find(r => r.username === account.username);
  const prompt = async () => ({ ...input, expected:(await request('credentials.needsSave', input, host)).expected });
  const stage = async body => (await request('credentials.stageSave', body, host)).status;
  const absent = await prompt();
  assert.equal(absent.expected.absent, true);
  for (const patch of [{username:'other'}, {operationId:otherOperation}, {origin:'https://s776-narutopt.oasgames.com'},
    {password:'other'}, {expected:{...absent.expected,expires:0}}, {expected:undefined}]) {
    assert.equal(await stage({...absent,...patch}), 'stale');
  }
  check('save proof cannot move to a different operation, site, account, value or expiry', !(await lookup()));
  await request('credentials.addManual', {...account,password:'synthetic-manual'});
  const current = await lookup();
  assert.equal(await stage(absent),'stale');
  assert.equal((await request('credentials.reveal',{id:current.id})).password,'synthetic-manual');
  const update = await prompt();
  assert.equal(update.expected.version, current.version);
  await request('credentials.edit', {...account,id:current.id,expectedVersion:current.version,password:'synthetic-newer'});
  check('newer manual creation and edit both survive older game prompts',
    await stage(update) === 'stale' && (await request('credentials.reveal',{id:current.id})).password === 'synthetic-newer');
  const beforeRemoval = await prompt();
  await request('credentials.remove',{id:current.id});
  check('deletion after a game prompt must not restore the record', await stage(beforeRemoval) === 'stale' && !(await lookup()));
  const signed = await prompt();
  assert.equal(await stage({...signed, username:'  '+account.username+' '}),'saved');
  const created = await lookup();
  check('same-value retries preserve the original version and do not prompt twice',
    await stage(signed) === 'unchanged' && (await lookup()).version === created.version &&
    !(await request('credentials.needsSave',input,host)).needed);
  await request('credentials.remove',{id:created.id});
}
