// Load the real bundled module. Supply platform services only at the process boundary.
function loadHostModule(name, substitutes = {}, globals = {}) {
  const filename = require('node:path').resolve('src/prototype/host/' + name + '.ts');
  const bundle = require('esbuild').buildSync({
    entryPoints: [filename], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['electron'],
  });
  const mod = { exports: {} };
  const load = require('node:vm').compileFunction(bundle.outputFiles[0].text, ['module', 'exports', 'require', ...Object.keys(globals)]);
  load(mod, mod.exports, id => Object.hasOwn(substitutes, id) ? substitutes[id] : require(id), ...Object.values(globals));
  return mod.exports;
}

function loadTaskQueueModule() {
  return loadHostModule('task-queue');
}

function loadTaskQueue() {
  return loadTaskQueueModule().TaskQueue;
}

function attachTaskQueue(ctx, TaskQueue) {
  const taskQueue = new TaskQueue({
    get games() { return ctx.games; },
    get sessions() { return ctx.sessions ?? { acquireSlot: () => ({ release() {} }) }; },
    get login() { return ctx.login; },
    get loginPages() { return ctx.loginPages; },
    get navigation() { return ctx.navigation; },
    isShuttingDown: () => ctx.shutting,
    get fixture() { return ctx.fixture; },
    core: (...args) => ctx.core(...args),
    report: (...args) => ctx.report?.(...args),
    clearNotice: (...args) => ctx.clearNotice?.(...args),
    paint: () => ctx.paint?.(),
    persist: () => ctx.persist?.(),
    poll: () => ctx.poll?.(),
    shutdown: () => ctx.shutdown?.(),
    focusExisting: id => ctx.focusExisting?.(id),
    hostEvent: (...args) => ctx.hostEvent?.(...args),
  });
  // Seed existing fixture states without exposing production setters.
  for (const field of ['tasks', 'queue', 'recoveryQueue', 'executing', 'executingRecovery', 'recoveryAwait', 'executionIdle']) {
    if (field in ctx) taskQueue[field] = ctx[field];
  }
  if (ctx.executeNext) taskQueue.executeNext = () => ctx.executeNext();
  ctx.taskQueue = taskQueue;
  return taskQueue;
}

module.exports = { loadHostModule, attachTaskQueue, loadTaskQueue, loadTaskQueueModule };
