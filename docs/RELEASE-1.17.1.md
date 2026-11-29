# Tracery v1.17.1

本次更新修复桌面端安全边界、服务端流式读取与输入校验、回收站容错，以及 HTML / PDF 导出缺陷（包含 v1.17.0 的同步安全加固、解析统一与科技感界面微动效增强）。

- 桌面端导航与 IPC 安全加固：`electron/main.cjs` 拦截非本机应用源的顶层 `will-navigate` 跳转，新增 `electron/ipc-guard.cjs` 对全部主进程 IPC 校验来源帧，并拒绝 UNC 路径与高危可执行文件直开。
- 服务端稳定性与校验：`server/server.js` 封装安全流式文件输出（捕获读流错误并在连接关闭时及时释放句柄）、畸形 URL 编码返回 `400`、`PUT /api/note` 校验 `content` 类型、`POST /api/asset` 的 `overwrite` 限制只能覆写同类型受支持附件。
- 回收站单条坏元数据容错：`server/trash-store.js` 在列表过滤时跳过非法路径条目，避免单条损坏记录影响整个回收站读写。
- 修复 HTML / PDF 导出：`public/js/app.js` 修复 `DocumentFragment.innerHTML` 导出为空的问题，补齐相对图片、双链图片与笔记嵌入解析，并内联主题变量与 KaTeX 样式；桌面端 PDF 导出改为经临时文件在禁用脚本的隐藏窗口中渲染，解除 `data:` URL 2MB 上限。

下载 `Tracery-1.17.1-win32-x64.zip`，解压完整文件夹并运行其中的 `Tracery.exe`，保留随包 DLL、`resources` 和许可文件。Windows x64 包自带运行时，无需安装 Node 或 Electron。`SHA256SUMS.txt` 可用于校验下载文件。

关闭旧程序后再运行新包。笔记与附件继续保存在原仓库，本机草稿、分组和工作区仍属于当前设备；手机访问仍需同网且电脑保持运行。
