// A close during a poll must wait for a round that can actually report it.
// Share one queued round without making callers wait for later timer ticks.
export function coalescePoll(run: () => Promise<void>) {
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let stopped = false;
  const runOnce = () => stopped ? undefined : run();
  const advance = () => {
    running = queued;
    queued = undefined;
  };
  function poll() {
    if (stopped) return Promise.resolve();
    if (!running) {
      running = Promise.resolve().then(runOnce);
      running.then(advance, advance);
      return running;
    }
    if (!queued) {
      queued = running.then(runOnce, runOnce);
      queued.then(advance, advance);
    }
    return queued;
  }
  poll.stop = () => {
    stopped = true;
    return running ?? Promise.resolve();
  };
  return poll;
}
