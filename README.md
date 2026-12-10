# Dot-pet

Dot-pet 是一个面向手机和电脑浏览器的本地 AI 助手。Node.js 服务连接 Ollama，提供聊天记录同步、联网查询、受控工具调用，以及与 FreeVideo 的图片和视频生成接口。项目包含基于 Electron 的 Cloudflare Tunnel 管理面板。

项目仍在开发中。当前 Codex 引擎接入处于隔离原型阶段；桌面操作、截图、子智能体及 FreeVideo 的完整协同尚未全部验收。请先阅读 [当前进度](PROGRESS.md)。

## 运行环境

- Windows 10/11，Node.js 20 或更新版本。
- 可访问的 Ollama 服务与支持工具调用的模型。
- 可选：FreeVideo、Cloudflare Tunnel 和 Electron Tunnel 管理器。

## 本地启动

在 PowerShell 中设置下列环境变量后，运行 `node server.mjs`：

```powershell
$env:DOT_PET_AUTH_CONFIG = "$env:LOCALAPPDATA\Dot-pet-mobile\auth.json"
$env:DOT_PET_INITIAL_USERNAME = "your-username"
$env:DOT_PET_INITIAL_PASSWORD = "set-your-own-password"
$env:DOT_PET_OLLAMA_URL = "http://127.0.0.1:11434"
$env:DOT_PET_MODEL = "your-ollama-model"
node server.mjs
```

首次启动会创建登录配置；之后修改环境变量不会自动更改已有账号密码。默认仅监听 `127.0.0.1:8088`。如使用另一台电脑上的 Ollama，请按实际地址配置，并限制局域网访问范围。模型文件、聊天记录、登录配置、隧道凭据和本机启动脚本不在仓库中。

Tunnel 管理器位于 `cloudflare-manager/`；在该目录运行 `npm ci` 后使用其启动脚本。生成素材功能需要单独配置 FreeVideo，本仓库不包含生成模型或 FreeVideo 本体。

## 代码结构

- `server.mjs`：HTTP 服务、登录、会话、模型调用和 FreeVideo 接口。
- `app.js`、`index.html`、`style.css`：聊天网页。
- `agent-tools.mjs`、`agent-task-store.mjs`：工具调用和后台任务。
- `browser-bridge.mjs`、`desktop-bridge.ps1`：受控浏览器和 Windows 桌面操作。
- `codex-pilot-adapter.mjs`、`codex-tool-bridge.mjs`：默认关闭的 Codex 候选引擎和工具桥。
- `cloudflare-manager/`：Electron 隧道管理面板。
- `scripts/`：隔离测试和开发诊断脚本。

## 候选引擎回归

在 Node.js 环境运行：

```bash
node scripts/codex-pilot-chat-fixture-smoke.mjs
```

测试启动仅监听回环地址的临时服务，用模拟引擎验证普通网页聊天接口、共享历史与取消；不需要模型，也不会触碰正式服务或验证远端显存。Windows 桌面截图链路可用 `node scripts/desktop-screenshot-chat-smoke.mjs` 验证；它启动隐藏的 PowerShell 测试夹具并使用合成图片，不会截取或操作真实桌面。真实模型验收使用单独的 `scripts/codex-pilot-http-smoke.mjs`。

仓库未指定开源许可证；请在确定授权方式后再添加。
