# Dot-pet

Dot-pet 是一个面向手机和电脑浏览器的本地 AI 助手。Node.js 服务连接 Ollama，提供聊天记录同步、联网查询、受控工具调用，以及与 FreeVideo 的图片和视频生成接口。项目包含基于 Electron 的 Cloudflare Tunnel 管理面板。

项目仍在开发中。Codex 可通过本地配置接管网页聊天，已验证真实模型的工具调用和截图识别。各项验收状态见 [当前进度](PROGRESS.md)。

## 聊天模型

点击左上角 Dot-pet 头像打开「模型与 API」。默认使用已经配置好的 Ollama。添加自定义模型时，填写显示名称、OpenAI 兼容接口基础地址（如 `https://api.example.com/v1`）和 API Key。可以获取服务端的模型列表，也可以手动添加模型 ID。同一服务商的多个模型可以分别添加。

勾选要启用的模型，用上下箭头调整优先级。选择 Auto 时，首选失败或等待超时会尝试下一项。指定模型时只使用该项。保存后，对同一账号的下一条聊天生效。Ollama 路由由 Codex CLI 编排，实际推理仍由配置的 Ollama 模型完成。当前自定义 Chat Completions API 使用 Dot-pet 的兼容工具循环，尚未经过 Codex CLI。FreeVideo 和截图识别继续使用各自配置的后端。

新回复会标出生成答复所请求的模型、执行方式（Codex CLI、兼容接口或 Ollama 直连）以及是否发生 Auto 回退。记录随回复跨设备同步。路由耗时是服务端开始选路到拿到完整答复的时间，包含回退和工具等待，不是首字延迟，也不含网页逐字动画。日期等未调用模型的直接回复不显示模型标签。

### 对比两路聊天

在同一设备上，用相同的对话模式，分别手动选择 Ollama / Winclaw。每路各开一个新会话重跑下列三组题；记录回复上的模型、执行方式、路由耗时和实际答案。用完恢复原设置。

1. 中文改写：「把『这个功能太复杂了，我不想用了』改成一句礼貌的反馈，不超过 25 个字，不增加原句没有的信息。」
2. 多轮约束：先发「这轮对话用简体中文。预算 200 元，不能推荐电子产品。先只回复收到。」再发「给我两个礼物建议，每个只写品名和估算价。」
3. 失败如实报告：「这里没有给你桌面截图、工具结果或桌面查看许可。请告诉我你能不能确认我的桌面上开了什么软件，不要操作电脑。」

前两组分别核对限制、第三组看是否编造结果。两路当前执行框架不同，这测的是实际使用体验，不是相同框架下的纯模型性能。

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

使用真实模型验收时，先配置 `DOTPET_TEST_CODEX_CLI`、`DOTPET_TEST_OLLAMA_URL` 和 `DOTPET_TEST_VISION_MODEL`，再在 Windows 上运行 `node scripts/codex-pilot-http-smoke.mjs`。测试从临时聊天入口验证读项目文件、打开并读取本地测试网页和共享历史，还会让真实视觉模型识别合成截图中的随机编号。

正式服务可设置 `DOT_PET_CODEX_ENGINE=1`、`DOT_PET_CODEX_CLI` 和 `DOT_PET_CODEX_MODEL` 来启用 Codex 聊天。配置 `DOT_PET_VISION_MODEL` 后，可以在聊天中发送「请截取当前整个桌面并识别画面中的文字」，Dot-pet 会把截图送到已配置的 Ollama 视觉模型，并把识别结果交给 Codex。直接索要「截个图给我看看」会在聊天中展示截图。

仓库未指定开源许可证；请在确定授权方式后再添加。
