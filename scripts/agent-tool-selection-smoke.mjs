import assert from "node:assert/strict";
import { selectAgentTools } from "../agent-tool-selector.mjs";

const names = prompt => new Set(selectAgentTools(prompt).map(tool => tool.function.name));

assert(names("为什么手机和电脑看不到同一条消息？").has("search_web"), "事实性 why question should expose web search");
assert(!names("你好").has("search_web"), "greeting should not expose web search");
assert(names("帮我找 GitHub 上适合本地智能体的开源项目").has("search_github"), "GitHub request should expose GitHub search");
assert(names("请在记事本按下快捷键 Ctrl+A").has("desktop_press_key"), "Notepad keyboard request should expose the desktop key tool");
assert(names("请看一下电脑屏幕上的提示").has("capture_desktop_screen"), "explicit desktop screen inspection should expose screenshot observation");
assert(names("请帮我打开电脑里的 Photoshop").has("list_installed_apps"), "opening an uncommon app should expose installed app discovery");
assert(names("请帮我打开电脑里的 Photoshop").has("open_installed_app"), "opening an uncommon app should expose installed app activation");
assert(names("请检查这个项目 D:\\App\\示例项目").has("select_project_workspace"), "an explicit local project path should expose workspace selection");
assert(!names("请检查 Dot-pet 当前项目").has("select_project_workspace"), "workspace selection should stay unavailable when no local path was supplied");
assert(names("请帮我规划一个多步骤项目并协调子智能体").has("delegate_subagent"), "delegation request should expose the subagent tool");

console.log("Agent tool selection smoke passed: question search, greeting filter, GitHub, desktop screenshot/key tools, installed app discovery, explicit workspace selection, delegation.");
