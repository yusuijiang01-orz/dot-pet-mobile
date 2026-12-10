import { agentTools } from "./agent-tools.mjs";
import { deriveInteractionAuthorization, normalizeInteractionAuthorization } from "./interaction-authorization.mjs";

export function selectAgentTools(userText, persistedAuthorization = null) {
  const text = String(userText || "");
  const authorization = persistedAuthorization ? normalizeInteractionAuthorization(persistedAuthorization) : deriveInteractionAuthorization(text);
  const hasWindowsPath = /[A-Za-z]:[\\/][^\r\n"'<>|?*]+/u.test(text);
  const names = new Set();
  const complex = text.length > 100 || /(目标|计划|规划|多步骤|后台|复杂任务|协同|执行并|完成这个|帮我做|实现|项目)/iu.test(text);
  const factualQuestion = /[?？]|(?:是什么|为什么|怎么(?:做|办|回事)|如何|哪些|哪个|谁|何时|何地|多少|能否|是否)/u.test(text);
  if (complex || factualQuestion || /(搜索|联网|上网|网页|最新|新闻|资料|查一下|查询)/iu.test(text)) names.add("search_web");
  if (complex || /(github|开源|仓库|repo|源码)/iu.test(text)) names.add("search_github");
  if (complex || /(项目|代码|文件|程序|软件|bug|报错|修复|排查|读取|检查)/iu.test(text)) { names.add("list_project_files"); names.add("read_project_file"); }
  if (/(修改|改造|改代码|改文件|修复|修好|新增|添加|实现|更新|写入|重构|fix|change|implement|modify|write|refactor)/iu.test(text)) { names.add("apply_project_patch"); names.add("create_project_file"); }
  if (/(打开|启动|运行|访问|浏览器|豆包|chrome|edge|网页)/iu.test(text)) { names.add("open_app"); names.add("open_url"); names.add("list_installed_apps"); names.add("open_installed_app"); }
  const browserIntent = /(浏览器|chrome|当前网页|网页标签|网页页面|网页内容)/iu.test(text);
  const appChatIntent = /(豆包|doubao)/iu.test(text) && /(询问|提问|发消息|发送消息|聊天|对话)/iu.test(text);
  if (browserIntent || appChatIntent) { names.add("browser_navigate"); names.add("browser_observe"); }
  if (/(点击|单击|按下|选择|询问|提问|发送|提交)/iu.test(text) && (browserIntent || appChatIntent || /(网页|页面|链接|按钮|豆包|doubao)/iu.test(text))) { names.add("browser_observe"); names.add("browser_click"); }
  if (/(填写|输入|键入|写入|询问|提问|发消息|发送消息|聊天|对话)/iu.test(text) && (browserIntent || appChatIntent || /(网页|页面|豆包|doubao)/iu.test(text))) { names.add("browser_observe"); names.add("browser_set_text"); }
  if (/(桌面|屏幕|窗口|正在打开|当前打开|运行中的软件|有哪些应用|哪些窗口|查看.*窗口|检查.*桌面|电脑.*(?:打开|运行)|哪些.{0,6}(?:软件|程序)|(?:软件|程序).{0,6}(?:打开|运行))/iu.test(text)) { names.add("list_desktop_windows"); names.add("inspect_desktop_window"); names.add("capture_desktop_screen"); }
  if (/(点击|单击|按下|按键|快捷键|回车|Enter|Tab|方向键|选择|填写|输入|键入|提交|发送|确认|询问|问一问|聊天|问)/iu.test(text) && /(窗口|桌面|屏幕|浏览器|豆包|记事本|计算器|应用|页面|网页|电脑|软件|chrome|edge)/iu.test(text)) { names.add("list_desktop_windows"); names.add("inspect_desktop_window"); names.add("capture_desktop_screen"); names.add("desktop_click_control"); names.add("desktop_set_text"); names.add("desktop_press_key"); }
  if (authorization.desktopNames.length || authorization.desktopTargets.length) {
    names.add("list_desktop_windows"); names.add("inspect_desktop_window");
    names.add("desktop_click_control"); names.add("desktop_set_text"); names.add("desktop_press_key");
  }
  if (authorization.browserDomains.length) {
    names.add("browser_navigate"); names.add("browser_observe");
    if (/(点击|单击|按下|选择|询问|提问|发送|提交|搜索|查找)/iu.test(text)) names.add("browser_click");
    if (/(填写|输入|键入|写入|询问|提问|发消息|发送消息|聊天|对话|搜索|查找)/iu.test(text)) names.add("browser_set_text");
  }
  if (complex && /(协同|协作|子智能体|分工|多.?agent|多智能体)/iu.test(text)) names.add("delegate_subagent");
  if (hasWindowsPath) names.add("select_project_workspace");
  if (complex || /(技能|skill|复用|工作流)/iu.test(text)) { names.add("list_skills"); names.add("read_skill"); names.add("create_skill"); }
  if (complex) names.add("start_agent_task");
  return agentTools.filter(tool => names.has(tool.function.name));
}
