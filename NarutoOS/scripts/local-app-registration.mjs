import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

const tool = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

function register(flag, app) {
  try {
    execFileSync(tool, [flag, app], { stdio: 'pipe' });
  } catch (error) {
    // A fresh app or an already unregistered test build has no Launch Services entry.
    if (flag === '-u' && /-10814\b/.test(String(error.stdout) + String(error.stderr))) return;
    throw error;
  }
}

export function unregisterCopy(project, app, run = register) {
  if (!app) return;
  const file = path.resolve(app);
  const relative = path.relative(project, file);
  if (!/^release\/(builds|installation-backups)\.noindex\/[^/]+\/Naruto OS\.app$/.test(relative)) return;
  if (realpathSync(file) !== file) return;
  run('-u', file);
}

export function refreshInstalled(target, run = register) {
  // A forced registration alone can leave two entries for the same replaced path.
  run('-u', target);
  run('-f', target);
}
