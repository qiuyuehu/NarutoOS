(async () => {
  const $ = id => document.getElementById(id);
  const row = () => document.querySelector('#game-cache-list [data-profile-id="br-1"]');
  const size = () => row()?.querySelector('.cache-row-size')?.textContent;
  const clear = () => row()?.querySelector('[data-cache-action="clear"]');
  const until = async (predicate, label) => {
    for (let i = 0; i < 140; ++i) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(label);
  };
  try {
    await until(() => !!window.naruto, 'Launcher bridge is unavailable');
    await until(() => !!window.__cacheNativeClick, 'Native toolbar click did not run');
    if (window.__cacheNativeClick !== 'ok') throw new Error(window.__cacheNativeClick);
    await until(() => size()?.endsWith(' MiB') && clear() && !clear().disabled, 'Seeded cache was not displayed');
    const measured = size();
    clear().click();
    await until(() => !$('dialog-backdrop').hidden, 'Cache confirmation did not open');
    if (!$('dialog-description').textContent.includes('重新下载部分资源')) throw new Error('Missing redownload notice');
    $('dialog-cancel').click();
    await until(() => $('dialog-backdrop').hidden, 'Cache confirmation did not close after cancellation');
    if (size() !== measured) throw new Error('Cancellation changed the cache size');
    clear().click();
    await until(() => !$('dialog-backdrop').hidden, 'Cache confirmation did not reopen');
    $('dialog-save').click();
    await until(() => size() === '0.0 MiB' && clear()?.disabled && $('dialog-backdrop').hidden, 'Cache row did not refresh after clear');
    window.__uiTestOutcome = {ok: true, nativeToolbarClick: true, before: measured, after: size()};
  } catch (error) {
    window.__uiTestOutcome = {ok: false, error: String(error)};
  }
})();
