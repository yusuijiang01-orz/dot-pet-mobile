import assert from "node:assert/strict";
import { canPerformInteractionWithoutApproval, deriveInteractionAuthorization } from "../interaction-authorization.mjs";

const askDoubao = deriveInteractionAuthorization("打开豆包，询问它这台电脑上如何检查天气。");
assert.deepEqual(askDoubao.desktopTargets, ["doubao"]);
assert.deepEqual(askDoubao.desktopNames, ["豆包"]);
assert.deepEqual(askDoubao.browserDomains, ["doubao.com"]);
assert.deepEqual(askDoubao.messagingDomains, ["doubao.com"]);
assert.equal(canPerformInteractionWithoutApproval("browser_set_text", { url: "https://www.doubao.com/chat", controlName: "输入消息" }, askDoubao), true);
assert.equal(canPerformInteractionWithoutApproval("browser_click", { url: "https://www.doubao.com/chat", controlName: "发送" }, askDoubao), true);
assert.equal(canPerformInteractionWithoutApproval("browser_click", { url: "https://www.doubao.com/chat", controlName: "删除全部会话" }, askDoubao), false);
assert.equal(canPerformInteractionWithoutApproval("desktop_click_control", { title: "豆包", controlName: "发送" }, askDoubao), true);
assert.equal(canPerformInteractionWithoutApproval("desktop_click_control", { title: "记事本", controlName: "发送" }, askDoubao), false);

const namedApp = deriveInteractionAuthorization("打开剪映，导出这条视频。");
assert.equal(canPerformInteractionWithoutApproval("desktop_click_control", { title: "剪映专业版", controlName: "导出" }, namedApp), true);
assert.equal(canPerformInteractionWithoutApproval("browser_click", { title: "Sign in", url: "https://www.doubao.com/login", controlName: "继续" }, askDoubao), false);

const githubSearch = deriveInteractionAuthorization("打开 Chrome 并搜索 GitHub 上的开源项目。");
assert.deepEqual(githubSearch.browserDomains, ["github.com", "google.com"]);
assert(githubSearch.browserDomains.includes("google.com"));
assert.equal(canPerformInteractionWithoutApproval("browser_click", { url: "https://github.com/search", controlName: "Repositories" }, githubSearch), true);
assert.equal(canPerformInteractionWithoutApproval("browser_set_text", { url: "https://www.doubao.com/chat", controlName: "输入消息" }, githubSearch), false);

const generalCapabilityGoal = deriveInteractionAuthorization("Dot-pet 要具备电脑操作能力，可以打开豆包并询问问题。");
assert.equal(generalCapabilityGoal.browserDomains.length, 0);
assert.equal(generalCapabilityGoal.messagingDomains.length, 0);

const noScope = deriveInteractionAuthorization("帮我调查一下这个问题。");
assert.equal(canPerformInteractionWithoutApproval("browser_click", { url: "https://example.com", controlName: "Continue" }, noScope), false);
assert.equal(canPerformInteractionWithoutApproval("desktop_press_key", { title: "豆包", key: "Enter" }, askDoubao), true);
assert.equal(canPerformInteractionWithoutApproval("desktop_press_key", { title: "豆包", key: "Ctrl+S" }, askDoubao), false);
const explicitUrl = deriveInteractionAuthorization("请用 Chrome 打开 https://example.test.local/path 并检查页面。");
assert.deepEqual(explicitUrl.browserDomains, ["example.test.local"]);

console.log(JSON.stringify({ ok: true, cases: 15, policy: "raw-request scope, named targets, high-impact confirmation" }, null, 2));
