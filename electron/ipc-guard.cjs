/**
 * Electron 主进程导航与 IPC 边界守卫
 * 仅允许来自本机应用源的调用，拒绝 UNC 路径与高危可执行文件直开。
 */
const path = require('node:path');

const BLOCKED_OPEN_EXTS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.msp', '.ps1', '.psm1',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.scr', '.pif',
  '.hta', '.lnk', '.reg', '.cpl', '.msc', '.jar', '.inf', '.sh',
  '.command', '.appref-ms',
]);

/** 仅信任当前应用本机 HTTP 源 */
function isTrustedAppUrl(rawUrl, port) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') return false;
    return Number(parsed.port || 80) === Number(port);
  } catch {
    return false;
  }
}

/** 本地绝对路径校验：拒绝空字节、相对路径与 UNC 网络路径 */
function isSafeLocalPath(target) {
  if (typeof target !== 'string' || !target || target.includes('\0')) return false;
  if (/^(?:\\\\|\/\/)/.test(target)) return false;
  return path.isAbsolute(target);
}

/** shell.openPath 允许打开目录与非可执行文档，拒绝高危可执行/脚本扩展名 */
function isSafeOpenPath(target) {
  if (!isSafeLocalPath(target)) return false;
  const ext = path.extname(target).toLowerCase();
  if (ext && BLOCKED_OPEN_EXTS.has(ext)) return false;
  return true;
}

module.exports = { isTrustedAppUrl, isSafeLocalPath, isSafeOpenPath, BLOCKED_OPEN_EXTS };
