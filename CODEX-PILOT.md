# Codex 引擎隔离原型

日期：2026-12-10

## 已确认

- 本机官方 Codex CLI `0.174.0-alpha.17` 可通过远端 `<ollama-host>:11435` Ollama Responses 接口调用 `huihui-qwen3.5:9b-dotpet-chatml` 的独立模型别名 `dotpet-codex-pilot:9b`（仅设置 32768 上下文，复用原模型权重）。
- 隔离启动时禁用宿主 apps/plugins 并删除子进程环境中的 `CODEX_APP_TOOLS_PIPE_PATH`，避免将当前 Codex 会话的庞大插件清单注入原型。隔离环境下普通文本请求得到“连接成功”。
- `scripts/codex-pilot-mcp.mjs` 是仅供隔离验证使用的只读 MCP 工具，只能读取显式传入的临时测试文件；成功观察到 Codex 调用 `read_fixture`，获得 `project-code: CITRUS-714`，并准确回答。没有使用真实聊天记录或生产项目文件。
- 未修改全局 Codex 配置；生产 Dot-pet 仍使用原有引擎。
- 新增 `codex-pilot-adapter.mjs`，以隐藏子进程、独立目录、只读模式和隔离的插件环境调用官方 CLI；识别 JSONL 最终答复和失败事件，并处理取消。`/api/codex-pilot/chat` 为需要登录、默认关闭的实验接口，只有 `DOT_PET_CODEX_PILOT=1` 和显式 CLI 路径配置时使用，不修改已有 `/api/chat`。
- `scripts/codex-pilot-adapter-test.mjs` 验证最终答复、失败和取消时子进程终止；`scripts/codex-pilot-http-smoke.mjs` 使用临时账号及服务，通过远端 Ollama 实际验证实验 HTTP 接口返回“连接成功”。实验没有写入生产聊天记录。

## 限制与后续工作

- 从现有 Codex 会话继承全部插件时，请求约 4.7 万 token，超过远端默认 4096 和原型 32768 上下文。远端 `/v1/models` 返回格式与本机 CLI 版本也存在元数据解码错误，当前会回退默认模型元数据。
- Codex 的只读 shell 验证被现有策略拒绝；模型在被拒后多次重试并尝试其他执行方式。原型尚不适合获得任意 shell 或电脑控制能力。
- 实验接口目前只支持文字请求，尚未连接 Dot-pet 页面、会话同步、后台任务、FreeVideo、网页或桌面操作。取消仅验证子进程结束，远端推理是否及时释放仍需实测；需要设计 App Server 事件桥、权限确认和运行中任务中止机制，并验证真实任务后才可切换。
- 远端 8GB 显存机器的 32K 上下文资源占用和长期稳定性尚未测量；并行子智能体需另行管理资源。原型不代表模型回答质量达到云端 Codex。

## 2026-12-10 页面接管桥接进展

- `DOT_PET_CODEX_ENGINE=1` 分支已在 `/api/chat` 中接入候选 Codex 适配器：继续使用现有历史和回复存储，现有 FreeVideo 独立入口保持原有处理；通过每轮独立的 localhost MCP 桥接暴露当前已选择的 Dot-pet 工具。工具执行沿用原始用户授权、窗口检查和现有确认流程，顺序执行并限制调用次数。
- 截图视觉及子智能体暂未通过候选引擎开放；当前分支不代表它们可用。原有引擎仍是默认，现有生产服务尚未切换。
- `codex-tool-bridge-test.mjs` 通过了本地桥的认证、工具范围和取消检查；适配器模拟事件测试及 Node 语法检查通过。
- 临时服务真实端到端验证于首条请求超时（150 秒），没有生成可验收答复，故未进入文件工具验收；不得据此宣布网页接管成功。测试子进程已退出。后续需定位超时、验证聊天记录及停止、FreeVideo 和实际网页/桌面调用，再按用户要求切换。

## 2026-12-10 超时排查与真实工具链

- 临时服务复现发现首条普通消息连续生成大量 `reasoning` 事件，长时间不输出最终答复；结束该临时测试后，原型设置 `model_reasoning_effort="none"`。
- 使用同一官方 CLI、远端 Ollama 和临时 Dot-pet 服务重跑：`/api/codex-pilot/chat` 返回“连接成功”；`/api/chat` 随后调用 `select_project_workspace` 和 `read_project_file`，读取临时文件并返回识别码 `CITRUS-714`，端到端 smoke 通过。
- 第二次真实服务测试同时确认用户消息和最终答复以稳定消息 ID 保存到临时共享历史。测试中发现模型可能输出多个 `agent_message`；适配器现取最后一条作为正式答复，并通过模拟事件测试验证。
- 以上只证明普通问答、隔离文件读取和临时共享历史链路；当前候选引擎固定关闭思考，尚未映射页面的思考档位。生产聊天记录、停止远端推理、FreeVideo、浏览器与桌面操作、截图以及子智能体仍须验证。生产网页尚未切换。
