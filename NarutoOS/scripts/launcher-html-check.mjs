import fs from 'node:fs';
import path from 'node:path';

export const launcherFiles = [
  'index.html', 'bridge.js', 'app.js', 'style.css', 'lobby.css', 'center.css',
  'book.css', 'roster.css', 'zhiyan-avatar.png', 'honey.png',
];

const bridge = '<script src="bridge.js"></script>';
const app = '<script src="app.js"></script>';
const autoClose = '<div class="row"><label id="center-auto-label" data-i18n="settings.autoClose">游戏启动后关闭启动中心</label><button id="center-auto-close" class="switch" role="switch" aria-labelledby="center-auto-label" aria-checked="true"><span></span></button></div>';

export const requiredLauncherMarkers = [
  'id="lobby"', 'id="profile-deck"', 'id="open-game"', 'id="settings-panel"',
  'id="book-chapters"', 'id="dialog-mark"', 'id="game-cache"', 'id="game-cache-panel"', 'data-settings-page="cache"', 'data-settings-content="cache"',
  'id="profiles-all"', 'id="profiles-clear"', 'id="settings-region"', 'id="day"', 'id="moonrise"', 'id="dusk"',
  'id="about-github"', 'id="about-check-update"', 'id="about-version"',
  'id="selection-summary"', 'id="runtime-summary"', 'id="center-auto-close"', 'id="center-auto-label"',
  'href="style.css"', 'href="lobby.css"', 'href="center.css"', 'href="book.css"', 'href="roster.css"', 'id="press-cap"', 'id="naruto-type"', 'id="theme-toggle"',
  'src="data:image/png;base64,', bridge, app,
];

const insertionSlot = '<!--center-auto-close-->';
function withoutComments(html, preserveSlot = false) {
  return html.replace(/<!--[\s\S]*?(?:-->|$)/g, comment =>
    preserveSlot && comment === insertionSlot ? comment : ' ');
}

function requireOnce(html, marker, step) {
  const count = html.split(marker).length - 1;
  if (count !== 1) throw Error('启动页' + step + ' ' + marker + ' 应出现 1 次，实际 ' + count + ' 次');
}

export function transformLauncherHtml(source, artwork) {
  source = withoutComments(source, true);
  const transforms = [
    ['样式', '</head>', '<link rel="stylesheet" href="center.css"></head>'],
    ['Bridge', app, bridge + app],
    ['状态栏', '<div class="lobby-status-area">', '<div id="selection-summary"></div><div id="runtime-summary"></div><div class="lobby-status-area">'],
    ['自动关闭', insertionSlot, autoClose],
    ['立绘', 'src="zhiyan.png"', 'src="' + artwork + '"'],
  ];
  for (const [name, marker] of transforms) requireOnce(source, marker, '变换 ' + name);
  for (const [, marker, replacement] of transforms) source = source.replace(marker, () => replacement);
  validateLauncherHtml(source);
  return source;
}

export function validateLauncherHtml(html) {
  if (typeof html !== 'string' || html.length === 0) throw new Error('launcher HTML is empty');
  if (html.includes('line truncated to 2000 chars')) throw new Error('launcher HTML contains a truncated-content marker');
  html = withoutComments(html);
  if (!html.includes('<html') || !html.includes('</html>')) throw new Error('launcher HTML is not a complete document');
  for (const marker of requiredLauncherMarkers) requireOnce(html, marker, '输出');
  if (html.indexOf(bridge) > html.indexOf(app)) throw Error('启动页必须先加载 Bridge 再加载 app.js');
  if (!/src="data:image\/png;base64,[A-Za-z0-9+/]+=*"/.test(html)) throw Error('启动页立绘缺失或被截断');
  return true;
}

export function validateLauncherFiles(directory) {
  for (const name of launcherFiles) {
    const info = fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false });
    if (!info?.isFile() || !info.size) throw Error('启动页资源缺失或为空 ' + name);
  }
  return validateLauncherHtml(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'));
}
