const targets = [
  { id: "doubao", pattern: /豆包|doubao/iu, aliases: ["豆包", "doubao"] },
  { id: "chrome", pattern: /谷歌浏览器|google\s*chrome|chrome/iu, aliases: ["chrome", "google chrome", "谷歌浏览器"] },
  { id: "edge", pattern: /edge|微软浏览器/iu, aliases: ["edge", "microsoft edge"] },
  { id: "github", pattern: /github|git\s*hub/iu, aliases: ["github"] },
  { id: "google", pattern: /谷歌搜索|google(?:\s+search)?/iu, aliases: ["google"] },
  { id: "bing", pattern: /必应|bing/iu, aliases: ["bing"] },
  { id: "baidu", pattern: /百度/iu, aliases: ["百度"] },
  { id: "notepad", pattern: /记事本|notepad/iu, aliases: ["记事本", "notepad"] },
  { id: "calculator", pattern: /计算器|calculator/iu, aliases: ["计算器", "calculator"] },
  { id: "photoshop", pattern: /photoshop|photoshop|ps软件/iu, aliases: ["photoshop"] }
];

const targetDomains = {
  doubao: ["doubao.com"],
  github: ["github.com"],
  google: ["google.com"],
  bing: ["bing.com"],
  baidu: ["baidu.com"]
};

const directAction = /(打开|启动|使用|操作|控制|点击|填写|输入|浏览|检索|搜索|询问|提问|发消息|发送消息|聊天|对话|问一问|send|ask|open|use|click|fill|type|search|operate|control)/iu;
const computerContext = /(电脑|桌面|应用|软件|程序|窗口|浏览器|chrome|edge|网页|网站|豆包|doubao|notepad|记事本|photoshop|计算器)/iu;
const messagingIntent = /(询问|提问|发消息|发送消息|聊天|对话|问一问|ask|message|chat|send)/iu;
const genericAppNames = new Set(["电脑", "软件", "程序", "应用", "浏览器", "一个应用", "一个软件", "电脑中的软件", "电脑里的软件"]);

function requestedDesktopNames(text) {
  const names = [];
  const pattern = /(?:打开|启动|运行|操作|控制|使用)\s*(?:一下|电脑中的|电脑里的|桌面上的|桌面里的)?\s*([^，,。；;！!？?\r\n]{2,100})/giu;
  for (const match of text.matchAll(pattern)) {
    let name = match[1].split(/\s+(?:然后|并且|并|之后|再|搜索|询问|提问|问|打开|使用|操作|导出|编辑|保存|制作|剪辑|处理|读取|查看|查找|生成|转换|导入|and|then|to)\s*|(?:然后|并且|并|之后|再|搜索|询问|提问|问|打开|使用|操作|导出|编辑|保存|制作|剪辑|处理|读取|查看|查找|生成|转换|导入)/iu)[0].trim();
    name = name.replace(/^(?:电脑中的|电脑里的|桌面上的|桌面里的)\s*/u, "").replace(/[的地得\s]+$/u, "").trim();
    if (name.length >= 2 && name.length <= 60 && !genericAppNames.has(name) && !/^(?:https?:\/\/|www\.)/iu.test(name)) names.push(name.toLocaleLowerCase());
  }
  return [...new Set(names)].slice(0, 8);
}

export function deriveInteractionAuthorization(userRequest) {
  const text = String(userRequest || "").slice(0, 8000);
  if (/(改造|开发|实现|增加|添加|设计|构建|支持|具备|拥有).{0,36}(?:能力|功能|系统|流程|面板)|(?:能力|功能).{0,24}(?:改造|开发|实现|增加|添加|设计|构建)/iu.test(text)) {
    return { version: 1, desktopTargets: [], desktopNames: [], browserDomains: [], messagingDomains: [] };
  }
  const requestedTargets = targets.filter(target => target.pattern.test(text)).map(target => target.id);
  const hasAction = directAction.test(text);
  const hasComputerContext = computerContext.test(text);
  const desktopNames = hasAction ? requestedDesktopNames(text) : [];
  const explicitHosts = [];
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>，,。；;]+/giu)) {
    try {
      const url = new URL(match[0].replace(/[)\]}]+$/u, ""));
      if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) explicitHosts.push(url.hostname.toLocaleLowerCase());
    } catch {}
  }
  const desktopTargets = hasAction && hasComputerContext
    ? requestedTargets.filter(id => !["github", "google", "bing", "baidu"].includes(id))
    : [];
  if (desktopNames.length && !desktopTargets.length) desktopTargets.push("desktop-name");
  const browserDomains = hasAction && (hasComputerContext || explicitHosts.length)
    ? [...new Set([...requestedTargets.flatMap(id => targetDomains[id] || []), ...explicitHosts])]
    : [];
  if (browserDomains.length && requestedTargets.includes("chrome") && /(搜索|查找|search)/iu.test(text)) browserDomains.push("google.com");
  const messagingDomains = messagingIntent.test(text) && requestedTargets.includes("doubao") ? ["doubao.com"] : [];
  return {
    version: 1,
    desktopTargets,
    desktopNames,
    browserDomains: [...new Set(browserDomains)],
    messagingDomains
  };
}

export function normalizeInteractionAuthorization(value) {
  if (!value || value.version !== 1) return deriveInteractionAuthorization("");
  const ids = new Set([...targets.map(target => target.id), "desktop-name"]);
  const cleanIds = items => Array.isArray(items) ? [...new Set(items.filter(item => typeof item === "string" && ids.has(item)))].slice(0, 8) : [];
  const cleanDomains = items => Array.isArray(items)
    ? [...new Set(items.filter(item => typeof item === "string" && item.length <= 253
      && /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/iu.test(item)
      && item.split(".").every(label => label.length > 0 && label.length <= 63 && !label.startsWith("-") && !label.endsWith("-"))
    ).map(item => item.toLocaleLowerCase()))].slice(0, 8)
    : [];
  const cleanNames = Array.isArray(value.desktopNames) ? [...new Set(value.desktopNames.filter(item => typeof item === "string" && item.trim().length >= 2 && item.trim().length <= 60).map(item => item.trim().toLocaleLowerCase()))].slice(0, 8) : [];
  return {
    version: 1,
    desktopTargets: cleanIds(value.desktopTargets),
    desktopNames: cleanNames,
    browserDomains: cleanDomains(value.browserDomains),
    messagingDomains: cleanDomains(value.messagingDomains)
  };
}

function desktopTargetMatches(details, authorization) {
  const visibleTarget = `${details.title || ""} ${details.controlName || ""} ${details.automationId || ""}`.toLocaleLowerCase();
  return authorization.desktopTargets.some(id => {
    const target = targets.find(item => item.id === id);
    return target?.aliases.some(alias => visibleTarget.includes(alias.toLocaleLowerCase()));
  }) || authorization.desktopNames.some(name => visibleTarget.includes(name));
}

function browserDomainMatches(details, authorization) {
  let hostname = "";
  try { hostname = new URL(details.url).hostname.toLocaleLowerCase(); } catch {}
  return authorization.browserDomains.some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
}

function browserLinkIsInScope(details, authorization) {
  if (!details.href) return true;
  try {
    const url = new URL(details.href, details.url);
    return ["http:", "https:"].includes(url.protocol) && authorization.browserDomains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch { return false; }
}

function isHighImpactControl(details) {
  return /(删除|移除|清空|格式化|重置|付款|支付|购买|下单|订阅|转账|发送|提交|发布|保存并|确认订单|delete|remove|clear all|format|factory reset|pay|purchase|buy|subscribe|transfer|send|submit|publish|post|confirm order)/iu.test(`${details.controlName || ""} ${details.automationId || ""}`);
}

function isExplicitDoubaoSend(details, authorization, isDesktop) {
  if (!authorization.messagingDomains.includes("doubao.com")) return false;
  const allowedTarget = isDesktop ? desktopTargetMatches(details, authorization) : browserDomainMatches(details, authorization);
  return allowedTarget && /(发送|提交|send|submit|enter)/iu.test(String(details.controlName || details.key || ""));
}

export function canPerformInteractionWithoutApproval(action, details = {}, rawAuthorization = null) {
  const authorization = normalizeInteractionAuthorization(rawAuthorization);
  const isDesktop = ["desktop_click_control", "desktop_set_text", "desktop_press_key"].includes(action);
  const isBrowser = ["browser_click", "browser_set_text"].includes(action);
  if (isDesktop && !desktopTargetMatches(details, authorization)) return false;
  if (isBrowser && !browserDomainMatches(details, authorization)) return false;
  if (isBrowser && /(login|log-in|sign.?in|auth|password|captcha|验证码|登录|身份验证|security|安全确认)/iu.test(`${details.title || ""} ${details.url || ""} ${details.controlName || ""}`)) return false;
  if (action === "browser_click" && (!browserLinkIsInScope(details, authorization) || details.controlType === "submit" || String(details.formMethod || "").toLocaleLowerCase() === "post")) return isExplicitDoubaoSend(details, authorization, false);

  if (action === "desktop_press_key" || action === "browser_click" || action === "desktop_click_control") {
    if (isHighImpactControl(details)) return isExplicitDoubaoSend(details, authorization, isDesktop);
    if (action === "desktop_press_key" && ["Enter", "Ctrl+S"].includes(details.key)) {
      return isExplicitDoubaoSend(details, authorization, true);
    }
  }
  return isDesktop || isBrowser;
}
