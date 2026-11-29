/**
 * Tracery Electron 主进程（CommonJS）
 * 架构对应（详见 docs/OBSIDIAN_ANALYSIS.md）：
 *   Obsidian = Electron 主进程 + 渲染进程；Tracery 原本是 Node 服务端 + 浏览器。
 *   打包形态把两者合一：服务端逻辑（server/server.js）作为子进程运行
 *   （Electron 以 Node 模式启动，ELECTRON_RUN_AS_NODE=1），BrowserWindow 加载本地 HTTP 服务。
 *   —— 多进程模型与 Obsidian 一致，也避开 Electron 主进程 ESM 的已知坑。
 */
const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { startServerProcess, stopServerProcess } = require('./server-process.cjs');
const { isTrustedAppUrl, isSafeLocalPath, isSafeOpenPath } = require('./ipc-guard.cjs');

// 环境自愈：某些环境（如把 Electron 当 Node 用的沙箱/CI）会预设 ELECTRON_RUN_AS_NODE，
// 这会让 Electron 退化成纯 Node（require('electron') 拿不到 API）。此时去掉它重启自己。
if (process.env.TRACERY_REEXEC !== '1' && process.env.ELECTRON_RUN_AS_NODE) {
  const env = { ...process.env, TRACERY_REEXEC: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, process.argv.slice(1), {
    env,
    detached: true,
    stdio: 'inherit',
  });
  child.unref();
  process.exit(0);
}

if (!app.requestSingleInstanceLock()) { app.quit(); return; }
const HOME = app.getPath('userData');
const PORT = Number(process.env.PORT || '9520');
fs.mkdirSync(HOME,{recursive:true});

// 打包版没有控制台：日志落盘，方便用户反馈问题时排查
const logStream = fs.createWriteStream(path.join(HOME, 'tracery.log'), { flags: 'a' });
const log = (...args) => logStream.write(`[${new Date().toISOString()}] ${args.map(String).join(' ')}\n`);
log('Tracery 启动中…');

// 首次以 Tracery 身份启动：把旧版 EVNote 用户目录里的配置拷过来。
// 为什么需要：userData 目录名跟着产品名走（EVNote → Tracery），
// 不搬的话老用户的「最近仓库 / 设置 / 当前仓库」看起来像丢了。
// 只拷贝不删除旧目录，想回退旧版本随时能用。
const LEGACY_HOME = path.join(app.getPath('appData'), 'EVNote');
if (!process.env.TRACERY_HOME && !process.env.EVNOTE_HOME
    && !fs.existsSync(path.join(HOME, 'tracery.config.json'))
    && fs.existsSync(path.join(LEGACY_HOME, 'evnote.config.json'))) {
  try {
    fs.mkdirSync(HOME, { recursive: true });
    fs.copyFileSync(path.join(LEGACY_HOME, 'evnote.config.json'), path.join(HOME, 'tracery.config.json'));
    log('已从旧版 EVNote 用户目录迁移配置文件');
  } catch (e) {
    log('配置迁移失败（不影响启动，按首次使用处理）：', e.message);
  }
}

let mainWindow = null;
let serverProc = null;
let startupWindow = null, ipcRegistered = false;
let quittingRequested = false, stoppingServer = false, startupStatus = '正在准备笔记仓库…';
app.on('second-instance',()=>{
  const win=mainWindow||startupWindow;
  if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.show();win.focus();}
});

function startServer() {
  if(!Number.isInteger(PORT)||PORT<1||PORT>65535) return Promise.reject(Error('端口必须为 1 到 65535 的整数'));
  const serverPath = path.join(__dirname, '..', 'server', 'server.js');
  const processState = startServerProcess({executable:process.execPath,entry:serverPath,port:PORT,onLog:log,onProgress:updateStartupProgress,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',   // 让 Electron 二进制以纯 Node 模式运行服务端
      TRACERY_HOME: process.env.TRACERY_HOME || process.env.EVNOTE_HOME || HOME,  // asar 只读 → 配置/仓库写用户目录（可用环境变量重定向，便于便携模式/测试；兼容旧名 EVNOTE_HOME）
      PORT: String(PORT),
    },
  });
  serverProc = processState.child;
  return processState.ready;
}

function updateStartupProgress(data) {
  if (data.phase !== 'working') startupStatus = data.message + (Number.isInteger(data.total) ? `（${data.completed}/${data.total}）` : '');
  if (startupWindow && !startupWindow.isDestroyed() && !startupWindow.webContents.isLoading()) {
    startupWindow.webContents.executeJavaScript(`document.getElementById('startup-status')?.replaceChildren(document.createTextNode(${JSON.stringify(startupStatus)}))`).catch(() => {});
  }
}
function showStartupProgress() {
  startupWindow = new BrowserWindow({width:480,height:230,title:'Tracery 正在启动',resizable:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const html='<!doctype html><meta charset="utf-8"><title>Tracery 正在启动</title><style>:root{color-scheme:light dark}html,body{margin:0;height:100%;box-sizing:border-box}body{font:14px "Segoe UI","Microsoft YaHei",sans-serif;padding:20px 24px;line-height:1.5;overflow:hidden}h3{margin:0 0 14px;font-size:18px}p{margin:0 0 12px}small{display:block;opacity:.65;font-size:12px}</style><h3>正在打开 Tracery</h3><p id="startup-status">正在准备笔记仓库…</p><small>首次打开或索引恢复可能需要一些时间。关闭此窗口可取消启动。</small>';
  startupWindow.webContents.once('did-stop-loading', () => updateStartupProgress({phase:'working'}));
  startupWindow.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(error=>{if(!win.isDestroyed())log(error.message);});
  const win = startupWindow;
  win.on('closed',()=>{if(startupWindow===win)startupWindow=null;});
}

function showStartupError(error) {
  log('启动失败：',error.message);
  const previous = startupWindow;
  startupWindow=new BrowserWindow({width:620,height:330,title:'Tracery 启动失败',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  previous?.destroy();
  const escape=text=>String(text).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const html=`<!doctype html><meta charset="utf-8"><title>Tracery 启动失败</title><main style="font:16px system-ui;padding:30px;line-height:1.7"><h2>暂时无法启动 Tracery</h2><p id="startup-error">${escape(error.message)}</p><p>关闭此窗口，处理问题后再重新启动。笔记仍保留在原仓库。</p></main>`;
  startupWindow.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(reason=>log(reason.message));
  const win = startupWindow;
  win.on('closed',()=>{if(startupWindow===win)startupWindow=null;});
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 760,
    minHeight: 480,
    frame: false,               // 无边框，用应用内自定义标题栏（仿 Obsidian）
    titleBarStyle: 'hidden',
    backgroundColor: '#1e1e1e',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      plugins: true,            // 启用 Chromium 内置 PDF 阅读器（应用内看 PDF 用）
    },
    show: false,
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(`http://localhost:${PORT}`);

  // 系统关闭、标题栏关闭和应用退出都先等待渲染进程确认落盘。
  let closePending = false;
  mainWindow.on('close', (event) => {
    const win = mainWindow;
    if (win.traceryCloseApproved) return;
    event.preventDefault();
    if (closePending) return;
    closePending = true;
    let timer;
    Promise.race([
      win.webContents.executeJavaScript('window.__tracery?.prepareClose ? window.__tracery.prepareClose() : true'),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('等待保存超时')), 35000); }),
    ]).then(ok => {
      if (ok && !win.isDestroyed()) { win.traceryCloseApproved = true; win.close(); }
    }).catch(error => {
      if (!win.isDestroyed()) dialog.showMessageBox(win, { type: 'warning', title: '尚未退出', message: '未能确认笔记保存完成，窗口保持打开。', detail: `${error.message}。请重试保存，或先复制、导出未保存的文字。` });
    }).finally(() => { clearTimeout(timer); closePending = false; });
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  // 外链交给系统浏览器，不在应用内开新窗，也禁止主窗口顶层导航离开本机应用源
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isTrustedAppUrl(url, PORT)) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });

  if(ipcRegistered)return;
  ipcRegistered=true;
  const fromTrustedFrame = (event) => isTrustedAppUrl(event?.senderFrame?.url, PORT);

  ipcMain.on('tracery:win-minimize', (e) => { if (fromTrustedFrame(e) && mainWindow) mainWindow.minimize(); });
  ipcMain.on('tracery:win-maximize', (e) => {
    if (!fromTrustedFrame(e) || !mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on('tracery:win-close', (e) => { if (fromTrustedFrame(e) && mainWindow) mainWindow.close(); });

  // 附件右键菜单用：在资源管理器中定位 / 用系统默认应用打开（校验本机应用源与安全本地路径）
  ipcMain.on('tracery:reveal', (e, p) => {
    if (!fromTrustedFrame(e) || !isSafeLocalPath(p)) return;
    const resolved = path.resolve(p);
    if (fs.existsSync(resolved)) shell.showItemInFolder(resolved);
  });
  ipcMain.on('tracery:open-path', (e, p) => {
    if (!fromTrustedFrame(e) || !isSafeOpenPath(p)) return;
    const resolved = path.resolve(p);
    if (fs.existsSync(resolved)) shell.openPath(resolved);
  });

  // 导出 PDF：写入临时 HTML 文件（突破 data: URL 2MB 上限）→ 禁用脚本的隐藏窗口渲染 → printToPDF
  ipcMain.handle('tracery:export-pdf', async (e, { html, name } = {}) => {
    if (!fromTrustedFrame(e) || typeof html !== 'string') return null;
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '导出 PDF',
      defaultPath: name || 'note.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return null;
    const tmpHtml = path.join(os.tmpdir(), `tracery-export-${crypto.randomUUID()}.html`);
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    try {
      fs.writeFileSync(tmpHtml, html, { encoding: 'utf8', mode: 0o600 });
      await win.loadFile(tmpHtml);
      await new Promise((r) => setTimeout(r, 400));   // 等字体/图片就位
      const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
      fs.writeFileSync(filePath, pdf);
      return filePath;
    } finally {
      win.destroy();
      fs.rmSync(tmpHtml, { force: true });
    }
  });

  // 原生「选择仓库文件夹」对话框
  ipcMain.handle('tracery:pick-vault', async (event, purpose) => {
    if (!fromTrustedFrame(event)) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: purpose === 'parent' ? '选择新仓库的存放目录' : '选择仓库文件夹',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: purpose === 'parent' ? '选择此文件夹' : '打开仓库',
    });
    if (res.canceled || !res.filePaths?.length) return null;
    return res.filePaths[0];
  });
  ipcMain.handle('tracery:pick-backup-directory', async (event, purpose) => {
    if (!fromTrustedFrame(event)) return null;
    const labels = { destination: '选择备份存放文件夹', source: '选择完整备份文件夹', restore: '选择恢复仓库存放文件夹' };
    if (!Object.hasOwn(labels, purpose)) return null;
    const result = await dialog.showOpenDialog(mainWindow, { title: labels[purpose], properties: ['openDirectory', 'createDirectory'], buttonLabel: '选择此文件夹' });
    return result.canceled ? null : result.filePaths[0] || null;
  });
}

app.whenReady().then(async () => {
  showStartupProgress();
  try { await startServer(); if(!quittingRequested && !mainWindow) { createWindow(); startupWindow?.destroy(); } }
  catch(error){if(!quittingRequested)showStartupError(error);}

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      if(serverProc&&serverProc.exitCode===null)createWindow();
      else showStartupError(Error('仓库服务未运行，请关闭后重新启动'));
    }
  });
});

// 退出时确保服务端子进程一起退（否则端口被占）
app.on('before-quit', event => {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.traceryCloseApproved) {
    event.preventDefault(); mainWindow.close(); return;
  }
  if (serverProc && !serverProc.killed) {
    event.preventDefault();
    quittingRequested = true;
    if (stoppingServer) return;
    stoppingServer = true;
    stopServerProcess(serverProc).then(result => {
      log(result.graceful ? '仓库服务已正常退出' : '仓库服务收尾失败或超时，已结束子进程');
      serverProc = null;
      app.quit();
    });
  }
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
