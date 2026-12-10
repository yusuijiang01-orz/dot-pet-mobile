# 项目进度

更新日期：2026-12-10

## 网页模型切换

左上角头像已接入账号共享的模型设置，支持 Ollama、多个 OpenAI 兼容 Chat Completions 接口、拉取可用模型、手动添加、手动选择和 Auto 顺序回退。API 密钥由 Windows DPAPI 按当前账户加密保存在服务端，读取设置只返回是否已配置。模型已调用工具或用户停止请求时，本轮不会重新派给其他模型。

接口回归覆盖默认 Ollama、首选失败切换、手动锁定、保存后保留密钥、并发编辑冲突和工具防重放。运行 `node scripts/chat-model-routing-test.mjs` 可使用临时账号和回环测试接口复测。

## 已有能力

- 手机和电脑网页聊天，账号登录与服务端共享历史。
- Ollama 模型接入、上下文显示、停止回复与天气查询。
- FreeVideo 图片/视频任务入口、生成状态和媒体展示。
- 网页搜索、GitHub 仓库搜索、项目文件工具和后台目标任务框架。
- 受控 Chrome、Windows 窗口/控件工具，以及应用查找与选择记忆。
- Electron Cloudflare Tunnel 管理面板。

## Codex 引擎接入状态

Ollama 路由由 Codex CLI 编排，底层模型是局域网 Ollama 上的 `dotpet-codex-pilot:9b`，因此 Codex 接入没有更换推理模型。用户配置的 OpenAI Chat Completions 路由目前由 `runCompatibleChat` 直接请求，并使用 Dot-pet 自己的工具循环。选择 Winclaw 时不会经过 Codex CLI。Codex 自定义 Provider 当前要求 Responses API，而现有 Winclaw 配置是 Chat Completions，需要做协议适配才能让该模型也经过 Codex。Ollama 路由的生产验收确认切换前后 12 个会话内容一致，FreeVideo 的活动状态、历史任务状态和已生成媒体文件可读取。

已用真实模型通过 Dot-pet 聊天入口读取临时项目文件、保存共享历史，并在受控 Chrome 中打开和读取本地测试网页。Codex 自带的命令执行和后台子智能体入口已关闭，操作经由 Dot-pet 工具桥执行。

Dot-pet 的 Codex 子进程使用独立运行目录。已通过本地请求检查确认，桌面 Codex 的全局 `AGENTS.md` 和旧会话里复述宿主配置的异常答复都已从新模型请求中排除。聊天记录仍可查看。

用户明确要求识别整个桌面时，Dot-pet 将截图交给已配置的 Ollama 视觉模型，并把识别结果交给 Codex。隔离验收中，真实的 `qwen3-vl:2b-instruct` 正确识别了合成截图中的随机编号。直接索要截图的路径通过了登录保护与媒体读取检查。

隔离 HTTP 回归用两个独立登录验证了历史的即时读取和服务端上下文恢复。模拟推理已验证浏览器中止、推理连接断开、已取消的回复不会写入历史，以及再次发起聊天。

Windows 隔离 UI 回归覆盖了登录、网页导航与填写、操作确认、共享聊天记录、停止按钮恢复和截图工具流程。

## 待完成

- 真实远端推理取消后的显存释放验收。
- Codex 启用时提交新 FreeVideo 生成任务的端到端验收。
- 不同 Windows 桌面布局、锁屏与多显示器截图的实机验收。
- 子智能体协作、任务暂停恢复，以及显存/内存资源调度。
- 降低本地 9B 模型的误判、工具误用和长时间思考问题。

本项目仍有实验性功能，请以实际运行和验收结果为准。
