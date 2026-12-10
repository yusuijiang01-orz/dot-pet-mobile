"use strict";

const app = document.querySelector(".app-shell");
const conversation = document.querySelector("#conversation");
const messageList = document.querySelector("#message-list");
const welcome = document.querySelector("#welcome");
const chatForm = document.querySelector("#chat-form");
const chatInput = document.querySelector("#chat-input");
const sendButton = document.querySelector("#send-button");
const connectionStatus = document.querySelector("#connection-status");
function setConnectionStatus(text) {
  connectionStatus.textContent = text;
  connectionStatus.classList.toggle("is-connected", text === "已连接");
}
const composerStatus = document.querySelector("#composer-status");
const generationStatus = document.querySelector("#generation-status");
const generationText = document.querySelector("#generation-text");
const generationStop = document.querySelector("#generation-stop");
const mediaAttachments = document.querySelector("#media-attachments");
const chosenAttachments = { video: [null, null], image: [null, null, null] };
let attachmentMode = "";

function showAttachmentSlots(force = false) {
  const match = chatInput.value.trimStart().match(/^@(视频生成|图片生成)/);
  const mode = match ? (match[1] === "视频生成" ? "video" : "image") : "";
  if (mode === attachmentMode && !force) return;
  attachmentMode = mode;
  mediaAttachments.replaceChildren();
  mediaAttachments.hidden = !mode;
  if (!mode) return;
  const labels = mode === "video" ? ["首帧", "尾帧"] : ["素材1", "素材2", "素材3"];
  labels.forEach((label, index) => {
    const slot = document.createElement("div"); slot.className = "attachment-slot";
    const input = document.createElement("input"); input.type = "file"; input.accept = "image/jpeg,image/png,image/webp"; input.hidden = true;
    const pick = document.createElement("button"); pick.type = "button"; pick.className = "attachment-pick"; pick.setAttribute("aria-label", `选择${label}图片`);
    const current = chosenAttachments[mode][index];
    if (current) { const img = document.createElement("img"); img.src = current.preview; img.alt = label; pick.append(img); }
    else pick.textContent = label;
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "attachment-remove"; remove.textContent = "×"; remove.setAttribute("aria-label", `移除${label}`); remove.hidden = !current;
    pick.addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 8000000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) { composerStatus.textContent = "请选择不超过 8 MB 的 JPG、PNG 或 WebP 图片。"; return; }
      const old = chosenAttachments[mode][index]; if (old) URL.revokeObjectURL(old.preview);
      chosenAttachments[mode][index] = { file, preview: URL.createObjectURL(file) };
      showAttachmentSlots(true);
    });
    remove.addEventListener("click", () => {
      const old = chosenAttachments[mode][index]; if (old) URL.revokeObjectURL(old.preview);
      chosenAttachments[mode][index] = null; showAttachmentSlots(true);
    });
    slot.append(input, pick, remove); mediaAttachments.append(slot);
  });
}

function attachmentData(entry) {
  if (!entry) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取图片，请重新选择。"));
    reader.onload = () => { const data = String(reader.result || "").split(",", 2)[1]; data ? resolve({ data }) : reject(new Error("无法读取图片，请重新选择。")); };
    reader.readAsDataURL(entry.file);
  });
}

async function serializeAttachments(mode) {
  const values = await Promise.all(chosenAttachments[mode].map(attachmentData));
  return mode === "video" ? { first: values[0], last: values[1] } : { images: values.filter(Boolean) };
}

function clearAttachmentSet(mode) {
  for (const entry of chosenAttachments[mode]) if (entry) URL.revokeObjectURL(entry.preview);
  chosenAttachments[mode].fill(null);
  showAttachmentSlots(true);
}
let generationJob = null;
let generationStopping = false;
const mediaUrls = new Map();
const mediaTypes = new Map();
const mediaLoads = new Map();
const mediaRequests = new Set();
const mediaPosters = new Map();
const mediaPosterLoads = new Map();
async function loadMediaPoster(id) {
  if (mediaPosters.has(id)) return mediaPosters.get(id);
  if (!mediaPosterLoads.has(id)) {
    mediaPosterLoads.set(id, (async () => {
      const response = await apiFetch(`/api/freevideo/jobs/${id}/poster`, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) return "";
      const image = await response.blob();
      if (image.type !== "image/jpeg" || !image.size) return "";
      const url = URL.createObjectURL(image);
      mediaPosters.set(id, url);
      return url;
    })().catch(() => "").finally(() => mediaPosterLoads.delete(id)));
  }
  return mediaPosterLoads.get(id);
}
const imageViewer = document.querySelector("#image-viewer");
const imageViewerImage = document.querySelector("#image-viewer-image");
document.querySelector("#image-viewer-close").addEventListener("click", () => imageViewer.close());
imageViewer.addEventListener("click", event => { if (event.target === imageViewer) imageViewer.close(); });
imageViewer.addEventListener("close", () => { imageViewerImage.removeAttribute("src"); });

async function refreshMediaCard(card) {
  const id = card.dataset.jobId;
  if (!id || mediaRequests.has(id) || !card.isConnected || !accessToken) return;
  mediaRequests.add(id);
  try {
    const response = await apiFetch(`/api/freevideo/jobs/${id}`);
    if (!response.ok) throw new Error(await readError(response));
    const { job } = await response.json();
    if (!card.isConnected) return;
    const status = card.querySelector(".media-status");
    const type = job.kind === "image" ? "图片" : "视频";
    if (job.status === "succeeded") {
      status.textContent = `${type}已生成`;
      if (card.querySelector(".media-result")) return;
      const poster = job.kind === "generate" ? loadMediaPoster(id) : null;
      let url = mediaUrls.get(id);
      if (!url) {
        if (!mediaLoads.has(id)) mediaLoads.set(id, (async () => {
          const file = await apiFetch(`/api/freevideo/jobs/${id}/file`);
          if (!file.ok) throw new Error("文件加载失败，请稍后重试。");
          const blob = await file.blob();
          const created = URL.createObjectURL(blob);
          mediaTypes.set(id, blob.type);
          mediaUrls.set(id, created);
          return created;
        })().finally(() => mediaLoads.delete(id)));
        url = await mediaLoads.get(id);
      }
      if (!card.isConnected || card.querySelector(".media-result")) return;
      const media = document.createElement(job.kind === "image" ? "img" : "video");
      media.className = "media-result";
      media.src = url;
      if (job.kind === "image") {
        media.alt = "生成的图片，点击放大";
        media.tabIndex = 0;
        media.setAttribute("role", "button");
        const openImage = () => { imageViewerImage.src = url; imageViewer.showModal(); };
        media.addEventListener("click", openImage);
        media.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openImage(); } });
      }
      else {
        media.controls = true;
        media.playsInline = true;
        media.preload = "metadata";
        if (mediaPosters.has(id)) media.poster = mediaPosters.get(id);
        else if (poster) void poster.then(url => { if (url && media.isConnected) media.poster = url; });
      }
      const download = document.createElement("a");
      download.href = url;
      const extension = job.kind === "image" ? ({ "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" }[mediaTypes.get(id)] || "jpg") : "mp4";
      download.download = `Dot-pet-${id}.${extension}`;
      download.textContent = "下载";
      download.className = "media-download";
      media.addEventListener("error", () => {
        status.textContent = `${type}无法显示，请检查网络后重试。`;
        media.remove();
        download.remove();
        const cached = mediaUrls.get(id);
        if (cached) URL.revokeObjectURL(cached);
        mediaUrls.delete(id);
        mediaTypes.delete(id);
      }, { once: true });
      card.append(media, download);
    } else if (["failed", "cancelled", "interrupted"].includes(job.status)) {
      status.textContent = job.status === "cancelled" ? `${type}生成已停止` : `${type}生成失败：${job.error || "请稍后重试"}`;
    } else {
      const seconds = job.progress?.remaining_seconds;
      const estimate = Number.isFinite(seconds) && seconds > 0 ? ` · 预计 ${Math.max(1, Math.ceil(seconds / 60))} 分钟` : "";
      status.textContent = `${job.status === "cancelling" ? "正在停止" : "正在生成"}${type}${estimate}`;
    }
  } catch (error) {
    if (card.isConnected) card.querySelector(".media-status").textContent = error.message || "任务暂时不可用";
  } finally { mediaRequests.delete(id); }
}

function renderMediaMessage(content, kind, id) {
  content.textContent = "";
  const card = document.createElement("div");
  card.className = "media-card";
  card.dataset.jobId = id;
  card.dataset.kind = kind;
  const status = document.createElement("span");
  status.className = "media-status";
  status.textContent = kind === "image" ? "正在查询图片任务…" : "正在查询视频任务…";
  card.append(status);
  content.append(card);
  queueMicrotask(() => refreshMediaCard(card));
}
function renderScreenshotMessage(content, id) {
  content.textContent = "";
  const card = document.createElement("div"); card.className = "media-card";
  const status = document.createElement("span"); status.className = "media-status"; status.textContent = "正在加载桌面截图…";
  card.append(status); content.append(card);
  void (async () => {
    try {
      const key = `screenshot:${id}`;
      let url = mediaUrls.get(key);
      if (!url) {
        const response = await apiFetch(`/api/screenshots/${id}`);
        if (!response.ok) throw new Error("截图加载失败，请稍后重试。");
        url = URL.createObjectURL(await response.blob()); mediaUrls.set(key, url);
      }
      if (!card.isConnected) return;
      const image = document.createElement("img"); image.className = "media-result"; image.src = url; image.alt = "桌面截图，点击放大"; image.tabIndex = 0; image.setAttribute("role", "button");
      const show = () => { imageViewerImage.src = url; imageViewer.showModal(); };
      image.addEventListener("click", show);
      image.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); show(); } });
      status.textContent = "桌面截图"; card.append(image);
    } catch (error) { if (card.isConnected) status.textContent = error.message || "截图加载失败"; }
  })();
}
const contextMeter = document.querySelector("#context-meter");
const contextValue = document.querySelector("#context-value");
let contextLimit = 32768;

function renderContextMeter() {
  if (!contextMeter || !contextValue) return;
  const items = activeSession?.messages || [];
  const encoder = new TextEncoder();
  const used = items.reduce((sum, item) => sum + encoder.encode(item.text || "").length + 16, 512) + (chatInput.value ? encoder.encode(chatInput.value).length + 16 : 0);
  const format = number => number >= 1024 ? `${(number / 1024).toFixed(number >= 10240 ? 0 : 1).replace(/\.0$/, "")}K` : `${number}`;
  contextValue.textContent = `~${format(used)} / ${format(contextLimit)}`;
  contextMeter.style.setProperty("--context-progress", `${Math.min(100, used / contextLimit * 100)}%`);
  contextMeter.setAttribute("aria-valuemax", String(contextLimit));
  contextMeter.setAttribute("aria-valuenow", String(Math.min(used, contextLimit)));
  contextMeter.setAttribute("aria-valuetext", `~${used} / ${contextLimit}`);
}
const modeTrigger = document.querySelector("#mode-trigger");
const modeTriggerLabel = document.querySelector("#mode-trigger-label");
const modeDialog = document.querySelector("#mode-dialog");
const modeSummary = document.querySelector("#mode-summary");
const effortPanel = document.querySelector("#effort-panel");
const effortSlider = document.querySelector("#effort-slider");
const effortName = document.querySelector("#effort-name");
const effortIndex = document.querySelector("#effort-index");
const effortDescription = document.querySelector("#effort-description");
const accessDialog = document.querySelector("#access-dialog");
const accessForm = document.querySelector("#access-form");
function ensureLoginInputs() {
  let username = document.querySelector("#access-username");
  const legacyInput = document.querySelector("#access-token");
  if (!username && legacyInput) {
    username = legacyInput;
    username.id = "access-username";
    username.type = "text";
    username.autocomplete = "username";
    const label = accessForm.querySelector('label[for="access-token"]');
    if (label) { label.htmlFor = username.id; label.textContent = "账号"; }
    const description = accessForm.querySelector("h2 + p");
    if (description) description.textContent = "使用你的账号密码连接 Dot-pet。";
  }
  let password = document.querySelector("#access-password");
  if (!password && username && accessForm) {
    const rememberRow = accessForm.querySelector(".remember-row");
    const label = document.createElement("label");
    label.htmlFor = "access-password";
    label.textContent = "密码";
    password = document.createElement("input");
    password.id = "access-password";
    password.type = "password";
    password.autocomplete = "current-password";
    password.required = true;
    accessForm.insertBefore(label, rememberRow);
    accessForm.insertBefore(password, rememberRow);
  }
  return [username, password];
}
const [accessUsername, accessPassword] = ensureLoginInputs();
const accessError = document.querySelector("#access-error");
const accessSubmit = document.querySelector("#access-submit");
const rememberToken = document.querySelector("#remember-token");
const historyDialog = document.querySelector("#history-dialog");
const historyList = document.querySelector("#history-list");
const agentTasksDialog = document.querySelector("#agent-task-dialog");
const desktopApprovalDialog = document.querySelector("#desktop-approval-dialog");
const desktopApprovalDetails = document.querySelector("#desktop-approval-details");
const agentTaskList = document.querySelector("#agent-task-list");
const agentTaskForm = document.querySelector("#agent-task-form");
const agentTaskInput = document.querySelector("#agent-task-input");
const agentTaskSubmit = document.querySelector("#agent-task-submit");
const agentTaskBanner = document.querySelector("#agent-task-banner");
const agentTaskBannerText = document.querySelector("#agent-task-banner-text");
let agentTasks = [];
let activeAgentTaskId = "";
let activeDesktopApprovalId = "";
let desktopApprovalPollBusy = false;
const messageTemplate = document.querySelector("#message-template");

const HISTORY_KEY = "dot-pet-mobile-sessions-v1";
const TOKEN_KEY = "dot-pet-mobile-token-v1";
const REMEMBER_KEY = "dot-pet-mobile-remember-v1";
const MODE_KEY = "dot-pet-mobile-mode-v1";
const EFFORT_LEVELS = [
  { key: "decide", label: "默认", description: "让模型使用默认思考强度。" },
  { key: "low", label: "低", description: "轻量分析，适合简单问题，通常更快。" },
  { key: "medium", label: "中", description: "兼顾响应速度与分析深度，适合多数任务。" },
  { key: "high", label: "高", description: "更仔细地分析多步问题，等待时间会增加。" },
  { key: "extra", label: "极高", description: "采用更详尽的分析指引和较高生成上限，适合复杂任务。" },
  { key: "max", label: "Max", description: "本机允许的最高思考档与生成上限；不会扩大安全上下文。" }
];
const SYSTEM_PROMPT = "你是 Dot-pet，一个友善、可靠的中文助手。始终优先用简体中文回答，只有用户明确要求时才改用其他语言。先直接回答用户最后一条消息，不要把简短问题擅自扩写成无关主题或编造上下文；如果确实无法判断，只简短询问缺少的信息。对用户的职业、经历、地点、目标等信息，只能依据用户明确提供的内容，不得自行补全。简短问候要简短回应。当前应用中，思考强度选项“默认”表示采用模型默认思考强度；低、中、高、极高和 Max 表示不同分析预算。对不确定的事实要坦诚；你不能自行访问互联网、浏览器数据、用户文件或操作电脑，不要声称已经替用户执行了这些动作。";
let modePreference = readModePreference();
let accessToken = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || "";
let sessions = loadSessions();
let activeSession = sessions.find(session => session.id === localStorage.getItem("dot-pet-mobile-active")) || sessions[0];
let historyFilter = "active";
let requestController = null;
let turnInProgress = false;
let responseFinishing = false;
let activeTurnId = null;
let activeTurnRecovery = null;
let activeRecoveryPollTimer = null;
let recoveryPollInFlight = false;
let stopRecoveryTimer = null;
const sendIconMarkup = sendButton.innerHTML;
let connected = false;
let separateOllama = false;
let syncReady = false;
let syncTimer = null;
let localSaveTimer = null;
let syncQueue = Promise.resolve();
rememberToken.checked = localStorage.getItem(REMEMBER_KEY) !== "false";
let connectionAttempt = null;
let resumeRefresh = null;

function loadSessions() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (Array.isArray(parsed)) return parsed.filter(item => item && typeof item.id === "string" && Array.isArray(item.messages));
  } catch {}
  return [];
}

function saveSessions({ sync = true, deferLocal = false } = {}) {
  const writeLocal = () => {
    localSaveTimer = null;
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(sessions.slice(0, 60)));
      if (activeSession) localStorage.setItem("dot-pet-mobile-active", activeSession.id);
    } catch {
      composerStatus.textContent = "手机存储空间不足，部分聊天记录可能无法保存。";
    }
  };
  if (deferLocal) {
    clearTimeout(localSaveTimer);
    localSaveTimer = setTimeout(writeLocal, 0);
  } else writeLocal();
  if (sync && connected && syncReady) scheduleSessionSync();
}

function mergeSessionLists(left, right) {
  const merged = new Map();
  for (const session of [...left, ...right]) {
    const old = merged.get(session.id);
    if (!old) { merged.set(session.id, { ...session, messages: [...(session.messages || [])] }); continue; }
    const next = { ...old, ...session };
    next.createdAt = Math.min(old.createdAt || Infinity, session.createdAt || Infinity);
    next.updatedAt = Math.max(old.updatedAt || old.createdAt || 0, session.updatedAt || session.createdAt || 0);
    next.clearedAt = Math.max(old.clearedAt || 0, session.clearedAt || 0);
    const oldArchiveAt = Number(old.archiveUpdatedAt) || 0;
    const nextArchiveAt = Number(session.archiveUpdatedAt) || 0;
    const archiveSource = nextArchiveAt >= oldArchiveAt ? session : old;
    next.archived = archiveSource.archived === true;
    next.archiveUpdatedAt = Math.max(oldArchiveAt, nextArchiveAt);
    const messages = new Map();
    for (const item of [...(old.messages || []), ...(session.messages || [])]) {
      const key = item.id || `${item.time}|${item.role}|${item.text}`;
      if ((item.time || 0) > next.clearedAt) {
        const previous = messages.get(key);
        messages.set(key, previous ? {
          ...previous,
          ...item,
          ...(item.durationMs == null && previous.durationMs != null ? { durationMs: previous.durationMs } : {}),
          ...(item.summary == null && previous.summary ? { summary: previous.summary } : {})
        } : item);
      }
    }
    next.messages = [...messages.values()].sort((a,b)=>a.time-b.time).slice(-300);
    merged.set(session.id, next);
  }
  return [...merged.values()].sort((a,b)=>(b.updatedAt||b.createdAt)-(a.updatedAt||a.createdAt)).slice(0,60);
}

function storeSessionsLocally() {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(sessions.slice(0,60)));
  if (activeSession) localStorage.setItem("dot-pet-mobile-active", activeSession.id);
}

async function syncSessions() {
  if (!accessToken || !syncReady) return;
  const headers = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };
  const latest = await fetch("/api/sessions", { headers: { Authorization: headers.Authorization }, cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!latest.ok) throw new Error("聊天记录同步失败。");
  const shared = await latest.json();
  const previous = JSON.stringify(sessions);
  const activeId = activeSession?.id;
  sessions = mergeSessionLists(sessions, shared.sessions || []);
  activeSession = sessions.find(session => session.id === activeId) || sessions[0];
  storeSessionsLocally();
  const recovery = activeTurnRecovery;
  if (recovery && activeTurnId === recovery.id) {
    const savedReply = shared.sessions?.find(session => session.id === recovery.sessionId)?.messages
      .some(item => item.id === recovery.assistantMessageId && item.role === "assistant");
    if (savedReply) {
      finishTurnFromSavedReply(recovery, "回复已保存；聊天记录已同步。");
    }
  }
  if (JSON.stringify(sessions) !== previous && !requestController) renderConversation();
  const saved = await fetch("/api/sessions", { method: "PUT", headers, body: JSON.stringify({ sessions }), cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!saved.ok) throw new Error("聊天记录同步失败。");
}

function scheduleSessionSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncQueue = syncQueue.then(syncSessions).catch(() => { composerStatus.textContent = "聊天记录暂未同步，联网后会自动重试。"; });
  }, 500);
}

async function flushSessionSync() {
  if (!connected || !syncReady) return false;
  clearTimeout(syncTimer);
  syncQueue = syncQueue.catch(() => {}).then(syncSessions);
  try { await syncQueue; return true; }
  catch { composerStatus.textContent = "聊天记录暂未同步；请保持页面打开并检查网络。"; return false; }
}

function readModePreference() {
  try {
    const value = JSON.parse(localStorage.getItem(MODE_KEY) || "null");
    return {
      mode: value?.mode === "thinking" ? "thinking" : "normal",
      effort: EFFORT_LEVELS.some(level => level.key === value?.effort) ? value.effort : "decide"
    };
  } catch { return { mode: "normal", effort: "decide" }; }
}

function saveModePreference() {
  try { localStorage.setItem(MODE_KEY, JSON.stringify(modePreference)); } catch {}
}

function renderModePreference() {
  const effortPosition = EFFORT_LEVELS.findIndex(level => level.key === modePreference.effort);
  const safePosition = Math.max(0, effortPosition);
  const selected = EFFORT_LEVELS[safePosition];
  modeTriggerLabel.textContent = modePreference.mode === "thinking" ? `思考 · ${selected.label}` : "普通";
  modeSummary.textContent = modePreference.mode === "thinking" ? `思考模式 · ${selected.label}` : "普通模式 · 快速回复";
  effortPanel.hidden = modePreference.mode !== "thinking";
  effortSlider.value = String(safePosition);
  effortSlider.style.setProperty("--effort-progress", `${safePosition / (EFFORT_LEVELS.length - 1) * 100}%`);
  effortName.textContent = selected.label;
  effortIndex.textContent = `${safePosition + 1} / ${EFFORT_LEVELS.length}`;
  effortDescription.textContent = selected.description;
  effortPanel.querySelectorAll(".effort-labels span").forEach((label, index) => {
    label.setAttribute("aria-current", String(index === safePosition));
  });
  modeDialog.querySelectorAll(".mode-switch button").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.mode === modePreference.mode));
  });
}

function sanitizeAssistantText(value) {
  let text = String(value || "").replace(/\r\n?/g, "\n");
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "\n").replace(/<think>[\s\S]*$/i, "");
  const internalSection = /(?:^|\n)\s*(?:[-*_]{3,}\s*\n\s*)?(?:🧠\s*)?(?:\*\*|__)?(?:thinking process(?:\s*\([^)]*\))?|reasoning process|chain of thought|internal reasoning|思考过程|内部思考|推理过程|final output generation)(?:\*\*|__)?\s*:?[^\n]*(?:\n|$)/i;
  const sectionMatch = internalSection.exec(text);
  if (sectionMatch) text = text.slice(0, sectionMatch.index);
  const controlToken = /<\|(?:im_start|im_end|endoftext|fim_suffix|fim_prefix|ghissue|meta_sep)\|>/i.exec(text);
  if (controlToken) text = text.slice(0, controlToken.index);
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

function buildRequestContext(items) {
  const budget = 20000;
  const selected = [];
  let used = 0;
  for (const item of [...items].reverse()) {
    const remaining = budget - used;
    if (remaining <= 0) break;
    const content = item.role === "assistant" ? sanitizeAssistantText(item.text) : item.text;
    if (!content.trim()) continue;
    if (content.length > remaining) {
      if (!selected.length) selected.push({ role: item.role, content: content.slice(-remaining) });
      break;
    }
    selected.push({ role: item.role, content });
    used += content.length;
  }
  return selected.reverse();
}

function createSession() {
  const now = Date.now();
  const session = { id: crypto.randomUUID(), title: "新会话", createdAt: now, updatedAt: now, archived: false, archiveUpdatedAt: 0, messages: [] };
  sessions.unshift(session);
  activeSession = session;
  saveSessions();
  renderConversation();
  renderHistory();
  chatInput.focus();
}

function formatDate(timestamp) {
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp));
}

function formatElapsed(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 1) return "不足1秒";
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}分${seconds % 60}秒` : `${seconds}秒`;
}

function addAnswerDetails(article, options) {
  if (!Number.isFinite(options.durationMs) || options.durationMs < 0) return;
  const meta = article.querySelector(".message-meta");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-duration";
  button.textContent = `用时 ${formatElapsed(options.durationMs)} ›`;
  button.setAttribute("aria-expanded", "false");
  button.title = "展开查看思路摘要";
  const summary = document.createElement("div");
  summary.className = "message-reasoning";
  summary.hidden = true;
  const note = document.createElement("span");
  note.className = "message-reasoning-note";
  note.textContent = "思路摘要";
  const summaryText = document.createElement("span");
  summary.append(note, summaryText);
  let loading = false;
  let loaded = Boolean(options.summary);
  button.addEventListener("click", async () => {
    const expanded = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(expanded));
    button.textContent = `用时 ${formatElapsed(options.durationMs)} ${expanded ? "⌄" : "›"}`;
    summary.hidden = !expanded;
    if (!expanded || loaded || loading) return;
    if (options.summary) { summaryText.textContent = options.summary; loaded = true; return; }
    loading = true;
    summaryText.textContent = "正在整理答复摘要…";
    try {
      const response = await apiFetch("/api/message-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: options.question || "", answer: options.answer || article.querySelector(".message-content")?.textContent || "" }),
        signal: AbortSignal.timeout(180000)
      });
      if (!response.ok) throw new Error(await readError(response));
      const result = await response.json();
      const text = typeof result.summary === "string" && result.summary.trim() ? result.summary.trim() : "暂时无法整理这条答复的摘要。";
      summaryText.textContent = text;
      loaded = true;
      const session = sessions.find(item => item.id === options.sessionId);
      const message = session?.messages.find(item => item.id === options.messageId);
      if (message) { message.summary = text; saveSessions(); void flushSessionSync(); }
    } catch (error) {
      summaryText.textContent = error.name === "TimeoutError" ? "整理摘要超时，请稍后重试。" : error.message || "暂时无法整理摘要。";
    } finally { loading = false; }
  });
  meta.append(button);
  meta.after(summary);
}

function addSearchSources(article, webSearch) {
  if (!webSearch || typeof webSearch.query !== "string" || !Array.isArray(webSearch.results) || !webSearch.results.length) return;
  const meta = article.querySelector(".message-meta");
  const section = document.createElement("section");
  section.className = "websearch-sources";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "websearch-trigger";
  button.setAttribute("aria-expanded", "false");
  const results = webSearch.results.slice(0, 17);
  const queries = Array.isArray(webSearch.queries) && webSearch.queries.length ? webSearch.queries.slice(0, 3) : [webSearch.query];
  const updateLabel = expanded => {
    button.textContent = webSearch.type === "weather"
      ? `天气数据来源 ${results.length} 个 ${expanded ? "⌄" : "›"}`
      : `搜索 ${queries.length} 个关键词，参考 ${results.length} 篇资料 ${expanded ? "⌄" : "›"}`;
  };
  updateLabel(false);
  const panel = document.createElement("div");
  panel.className = "websearch-panel";
  panel.hidden = true;
  const query = document.createElement("p");
  query.className = "websearch-query";
  query.textContent = webSearch.type === "weather"
    ? `地点：“${queries.join("，").slice(0, 240)}”`
    : queries.map(item => `“${item.slice(0, 240)}”`).join("、");
  const list = document.createElement("ol");
  list.className = "websearch-results";
  for (const result of results) {
    let url;
    try { url = new URL(result.url); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = result.title || url.hostname;
    item.append(link);
    if (result.snippet) {
      const snippet = document.createElement("p");
      snippet.className = "websearch-snippet";
      snippet.textContent = result.snippet;
      item.append(snippet);
    }
    list.append(item);
  }
  panel.append(query, list);
  button.addEventListener("click", () => {
    const expanded = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", String(expanded));
    panel.hidden = !expanded;
    updateLabel(expanded);
  });
  section.append(button, panel);
  meta.after(section);
}

function appendInlineMarkdown(parent, text, sources = []) {
  const tokenPattern = /(\*\*[\s\S]+?\*\*|`[^`]+`|\*[^*]+\*|\[(\d{1,2})\])/g;
  let offset = 0;
  for (const match of text.matchAll(tokenPattern)) {
    if (match.index > offset) parent.append(document.createTextNode(text.slice(offset, match.index)));
    const token = match[0];
    if (match[2]) {
      const source = sources[Number(match[2]) - 1];
      if (source?.url) {
        const link = document.createElement("a");
        link.className = "citation-link";
        link.href = source.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = token;
        link.title = source.title || source.url;
        parent.append(link);
      } else parent.append(document.createTextNode(token));
      offset = match.index + token.length;
      continue;
    }
    const tag = token.startsWith("**") ? "strong" : token.startsWith("`") ? "code" : "em";
    const element = document.createElement(tag);
    element.textContent = token.slice(tag === "strong" ? 2 : 1, tag === "strong" ? -2 : -1);
    parent.append(element);
    offset = match.index + token.length;
  }
  if (offset < text.length) parent.append(document.createTextNode(text.slice(offset)));
}

function renderAssistantMarkdown(container, text, webSearch = null) {
  text = sanitizeAssistantText(text);
  const sources = Array.isArray(webSearch?.results) ? webSearch.results : [];
  container.replaceChildren();
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length;) {
    if (!lines[index].trim()) { index += 1; continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(lines[index]);
    const listItem = /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(lines[index]);
    if (heading) {
      const element = document.createElement(`h${heading[1].length}`);
      appendInlineMarkdown(element, heading[2], sources);
      container.append(element);
      index += 1;
      continue;
    }
    if (listItem) {
      const ordered = /^\s*\d+[.)]\s+/.test(lines[index]);
      const list = document.createElement(ordered ? "ol" : "ul");
      while (index < lines.length && /^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(lines[index])) {
        const item = document.createElement("li");
        appendInlineMarkdown(item, lines[index].replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, ""), sources);
        list.append(item);
        index += 1;
      }
      container.append(list);
      continue;
    }
    const paragraph = document.createElement("p");
    while (index < lines.length && lines[index].trim() && !/^#{1,6}\s+/.test(lines[index]) && !/^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(lines[index])) {
      if (paragraph.childNodes.length) paragraph.append(document.createElement("br"));
      appendInlineMarkdown(paragraph, lines[index], sources);
      index += 1;
    }
    container.append(paragraph);
  }
}

function addMessage(role, text, options = {}) {
  const fragment = messageTemplate.content.cloneNode(true);
  const article = fragment.querySelector(".message");
  const avatar = fragment.querySelector(".message-avatar");
  const name = fragment.querySelector(".message-meta strong");
  const time = fragment.querySelector(".message-meta time");
  const content = fragment.querySelector(".message-content");
  const footerTime = fragment.querySelector(".message-footer-time");
  article.classList.add(`message--${role}`);
  if (options.pending) article.classList.add("message--pending");
  if (options.error) article.classList.add("message--error");
  if (role === "pet") {
    const image = document.createElement("img");
    image.src = "/assets/dot-pet.png";
    image.alt = "";
    avatar.append(image);
    name.textContent = "Dot-pet";
  } else {
    avatar.textContent = "我";
    name.textContent = "你";
  }
  const formattedTime = options.time ? formatDate(options.time) : "";
  time.textContent = "";
  if (formattedTime) {
    footerTime.textContent = formattedTime;
    footerTime.hidden = false;
  }
  if (options.pending) {
    const indicator = document.createElement("span");
    indicator.className = "thinking-indicator";
    indicator.setAttribute("role", "status");
    const label = document.createElement("span");
    label.className = "thinking-label";
    label.textContent = "正在思考";
    const dots = document.createElement("span");
    dots.className = "thinking-dots";
    dots.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 3; index += 1) dots.append(document.createElement("i"));
    indicator.append(label, dots);
    const phase = document.createElement("span");
    phase.className = "thinking-phase";
    phase.textContent = options.phase || "正在连接本机模型…";
    content.classList.add("message-content--thinking");
    content.append(indicator, phase);
  } else {
    const media = role === "pet" && /^\[\[freevideo:(generate|image):(j[0-9a-f]{12})\]\]$/.exec(text);
    const screenshot = role === "pet" && /^\[\[screenshot:(s[0-9a-f]{24})\]\]$/.exec(text);
    if (media) renderMediaMessage(content, media[1], media[2]);
    else if (screenshot) renderScreenshotMessage(content, screenshot[1]);
    else if (role === "pet") renderAssistantMarkdown(content, text, options.webSearch);
    else content.textContent = text;
  }
  messageList.append(fragment);
  const articleNode = messageList.lastElementChild;
  if (role === "pet") {
    addAnswerDetails(articleNode, { ...options, answer: options.answer || text });
    addSearchSources(articleNode, options.webSearch);
  }
  scrollToLatest();
  return articleNode;
}

function scrollToLatest() {
  requestAnimationFrame(() => { conversation.scrollTop = conversation.scrollHeight; });
}

function renderConversation() {
  messageList.replaceChildren();
  const messages = activeSession?.messages || [];
  welcome.hidden = messages.length > 0;
  for (let index = 0; index < messages.length; index += 1) {
    const item = messages[index];
    if (item.role === "user") addMessage("user", item.text, { time: item.time });
    else {
      let question = "";
      for (let previous = index - 1; previous >= 0; previous -= 1) {
        if (messages[previous].role === "user") { question = messages[previous].text; break; }
      }
      addMessage("pet", item.text, { time: item.time, durationMs: item.durationMs, summary: item.summary, webSearch: item.webSearch, question, sessionId: activeSession?.id, messageId: item.id });
    }
  }
  saveSessions();
  renderHistory();
  renderContextMeter();
}

function pushMessage(role, text, id = crypto.randomUUID(), extras = {}) {
  const existing = activeSession.messages.find(message => message.id === id);
  const item = existing || { id, role, text, time: Date.now() };
  item.text = text;
  Object.assign(item, extras);
  activeSession.updatedAt = item.time;
  if (!existing) activeSession.messages.push(item);
  if (activeSession.messages.length > 300) activeSession.messages.splice(0, activeSession.messages.length - 300);
  if (role === "user" && activeSession.title === "新会话") {
    activeSession.title = text.trim().replace(/\s+/g, " ").slice(0, 32) || "新会话";
  }
  if (!activeSession.createdAt) activeSession.createdAt = item.time;
  saveSessions({ sync: role !== "user", deferLocal: role === "user" });
  if (historyDialog.open) renderHistory();
  renderContextMeter();
  return item;
}

function renderHistory() {
  historyList.replaceChildren();
  const activeCount = sessions.filter(session => session.archived !== true).length;
  const archivedCount = sessions.length - activeCount;
  const activeTab = document.querySelector("#history-filter-active");
  const archivedTab = document.querySelector("#history-filter-archived");
  activeTab.textContent = `聊天 ${activeCount}`;
  archivedTab.textContent = `已归档 ${archivedCount}`;
  activeTab.setAttribute("aria-pressed", String(historyFilter === "active"));
  archivedTab.setAttribute("aria-pressed", String(historyFilter === "archived"));
  const visibleSessions = sessions.filter(session => (session.archived === true) === (historyFilter === "archived"));
  if (!visibleSessions.length) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = historyFilter === "archived" ? "没有已归档的聊天。" : "还没有聊天记录。";
    historyList.append(empty);
    return;
  }
  for (const session of visibleSessions) {
    const row = document.createElement("div");
    row.className = "history-row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-item";
    button.setAttribute("aria-current", String(session.id === activeSession?.id));
    const copy = document.createElement("div");
    copy.className = "history-item-copy";
    const title = document.createElement("strong");
    title.textContent = session.title || "新会话";
    const preview = document.createElement("span");
    preview.textContent = session.messages.at(-1)?.text || "暂无消息";
    const time = document.createElement("span");
    time.textContent = formatDate(session.messages.at(-1)?.time || session.createdAt);
    copy.append(title, preview, time);
    button.append(copy);
    button.addEventListener("click", () => {
      activeSession = session;
      historyDialog.close();
      renderConversation();
    });
    const archive = document.createElement("button");
    archive.type = "button";
    archive.className = "history-action";
    archive.textContent = session.archived === true ? "恢复" : "归档";
    archive.setAttribute("aria-label", `${session.archived === true ? "恢复" : "归档"}会话：${session.title || "新会话"}`);
    archive.addEventListener("click", () => {
      session.archived = session.archived !== true;
      session.archiveUpdatedAt = Date.now();
      saveSessions();
      renderHistory();
      void flushSessionSync();
    });
    row.append(button, archive);
    historyList.append(row);
  }
}

const agentTaskStatusLabels = { queued: "排队中", running: "执行中", cancelling: "正在取消", paused: "已暂停", completed: "已完成", cancelled: "已取消", failed: "未通过验收" };
const subagentStatusLabels = { running: "执行中", stopping: "正在停止", completed: "已完成", failed: "失败", stopped: "已停止", interrupted: "服务重启时中断" };
const subagentRoleLabels = { researcher: "研究", reviewer: "审阅", planner: "规划", implementer: "实现" };
function renderAgentTaskList() {
  agentTaskList.replaceChildren();
  if (!agentTasks.length) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = "还没有后台目标任务。提交一个多步骤目标后，Dot-pet 会先列计划，再逐步执行和验收。";
    agentTaskList.append(empty);
    return;
  }
  for (const task of agentTasks) {
    const card = document.createElement("article");
    card.className = "agent-task-card";
    const header = document.createElement("div");
    header.className = "agent-task-card-header";
    const title = document.createElement("strong");
    title.textContent = task.title || task.goal.slice(0, 70) || "后台目标";
    const status = document.createElement("span");
    status.className = "agent-task-status";
    status.dataset.status = task.status;
    status.textContent = agentTaskStatusLabels[task.status] || task.status;
    header.append(title, status);
    const goal = document.createElement("p");
    goal.className = "agent-task-goal";
    goal.textContent = task.goal;
    card.append(header, goal);
    if (task.workspaceRoot) {
      const workspace = document.createElement("p");
      workspace.className = "agent-task-goal";
      workspace.textContent = `项目目录：${task.workspaceRoot}`;
      card.append(workspace);
    }
    if (task.steps?.length) {
      const list = document.createElement("div");
      list.className = "agent-task-step-list";
      task.steps.forEach((step, index) => {
        const row = document.createElement("div");
        row.className = "agent-task-step";
        row.dataset.status = step.status || "pending";
        const heading = document.createElement("strong");
        heading.textContent = `${index + 1}. ${step.title} · ${step.status === "completed" ? "通过" : step.status === "running" ? "进行中" : step.status === "failed" ? "未通过" : "待执行"}`;
        row.append(heading);
        if (step.acceptance) { const acceptance = document.createElement("p"); acceptance.textContent = `验收：${step.acceptance}`; row.append(acceptance); }
        if (step.uncertainToolCalls?.length) {
          const warning = document.createElement("p");
          warning.className = "agent-task-recovery-warning";
          warning.textContent = `上次中断时这些操作已开始但结果未保存：${step.uncertainToolCalls.map(item => item.name).join("、")}。Dot-pet 会先阻止原样重放，并重新检查状态。`;
          row.append(warning);
        }
        if (step.result || step.acceptanceReason) {
          const details = document.createElement("details");
          const summary = document.createElement("summary"); summary.textContent = "执行结果与验收依据";
          const result = document.createElement("p"); result.textContent = step.result || "暂无结果";
          const reason = document.createElement("p"); reason.textContent = step.acceptanceReason || "";
          details.append(summary, result, reason); row.append(details);
        }
        list.append(row);
      });
      card.append(list);
    }
    if (task.subagents?.length) {
      const subagentSection = document.createElement("div");
      subagentSection.className = "agent-task-subagents";
      const subagentHeading = document.createElement("strong");
      subagentHeading.textContent = "协作子任务";
      subagentSection.append(subagentHeading);
      for (const subagent of task.subagents.slice(-8)) {
        const row = document.createElement("div");
        row.className = "agent-task-subagent";
        row.dataset.status = subagent.status || "running";
        const label = document.createElement("span");
        label.textContent = `${subagentRoleLabels[subagent.role] || "协作"} · ${subagentStatusLabels[subagent.status] || subagent.status || "等待中"}`;
        const goalText = document.createElement("p");
        goalText.textContent = subagent.goal || "";
        row.append(label, goalText);
        if (subagent.summary) { const result = document.createElement("p"); result.textContent = subagent.summary; row.append(result); }
        if (subagent.evidence?.length) {
          const evidence = document.createElement("details");
          const summary = document.createElement("summary"); summary.textContent = "子任务工具证据";
          evidence.append(summary);
          for (const item of subagent.evidence.slice(0, 8)) {
            const line = document.createElement("p"); line.textContent = `${item.tool || "工具"}：${item.summary || ""}`; evidence.append(line);
          }
          row.append(evidence);
        }
        if (subagent.status === "running" && task.status === "running") {
          const stop = document.createElement("button");
          stop.type = "button";
          stop.textContent = "停止此子任务";
          stop.addEventListener("click", () => void stopAgentSubtask(task.id, subagent.id));
          row.append(stop);
        }
        subagentSection.append(row);
      }
      card.append(subagentSection);
    }
    if (task.summary) { const summary = document.createElement("p"); summary.className = "agent-task-goal"; summary.textContent = task.summary; card.append(summary); }
    const events = (task.events || []).slice(-4);
    if (events.length) {
      const eventList = document.createElement("div"); eventList.className = "agent-task-events";
      for (const event of events) { const line = document.createElement("span"); line.textContent = `${new Date(event.time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} · ${event.message}`; eventList.append(line); }
      card.append(eventList);
    }
    const actions = document.createElement("div"); actions.className = "agent-task-actions";
    if (["running", "queued"].includes(task.status)) {
      const stop = document.createElement("button"); stop.type = "button"; stop.textContent = "暂停";
      stop.addEventListener("click", () => void updateAgentTask(task.id, "stop")); actions.append(stop);
    }
    if (["paused", "failed"].includes(task.status)) {
      const resume = document.createElement("button"); resume.type = "button"; resume.textContent = "继续";
      resume.addEventListener("click", () => void updateAgentTask(task.id, "resume")); actions.append(resume);
    }
    if (["queued", "running", "paused", "failed"].includes(task.status)) {
      const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "取消任务";
      cancel.addEventListener("click", () => void updateAgentTask(task.id, "cancel")); actions.append(cancel);
    }
    card.append(actions);
    agentTaskList.append(card);
  }
}

async function refreshAgentTasks() {
  if (!accessToken || document.visibilityState !== "visible") return;
  try {
    const response = await apiFetch("/api/agent/tasks", { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const data = await response.json();
    agentTasks = Array.isArray(data.tasks) ? data.tasks : [];
    if (agentTasksDialog.open) renderAgentTaskList();
    const active = agentTasks.find(task => ["queued", "running"].includes(task.status));
    activeAgentTaskId = active?.id || "";
    agentTaskBanner.hidden = !active;
    if (active) {
      const currentStep = active.steps?.find(step => step.status === "running") || active.steps?.find(step => step.status === "pending");
      agentTaskBannerText.textContent = `${agentTaskStatusLabels[active.status]} · ${active.title || active.goal}${currentStep ? ` · ${currentStep.title}` : ""}`;
    }
  } catch {}
}

async function updateAgentTask(id, action) {
  try {
    const response = await apiFetch(`/api/agent/tasks/${id}/${action}`, { method: "POST" });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      composerStatus.textContent = data.error || "任务状态更新失败。";
    }
  } catch { composerStatus.textContent = "任务服务暂时无法连接。"; }
  await refreshAgentTasks();
}

async function stopAgentSubtask(taskId, subagentId) {
  try {
    const response = await apiFetch(`/api/agent/tasks/${taskId}/subagents/${subagentId}/cancel`, { method: "POST" });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "子任务停止失败，请刷新后重试。");
    const data = await response.json();
    agentTasks = agentTasks.map(task => task.id === taskId ? data.task : task);
    renderAgentTaskList();
  } catch (error) {
    composerStatus.textContent = error.message || "子任务停止失败，请刷新后重试。";
    void refreshAgentTasks();
  }
}

async function refreshDesktopApprovals() {
  if (!accessToken || document.visibilityState !== "visible" || desktopApprovalPollBusy) return;
  desktopApprovalPollBusy = true;
  try {
    const response = await apiFetch("/api/agent/approvals", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const data = await response.json();
    const approval = Array.isArray(data.approvals) ? data.approvals[0] : null;
    if (!approval) {
      activeDesktopApprovalId = "";
      if (desktopApprovalDialog.open) desktopApprovalDialog.close();
      return;
    }
    if (desktopApprovalDialog.open && activeDesktopApprovalId === approval.id) return;
    if (desktopApprovalDialog.open) desktopApprovalDialog.close();
    activeDesktopApprovalId = approval.id;
    const detail = approval.details || {};
    desktopApprovalDetails.replaceChildren();
    const actionLabel = detail.action === "desktop_click_control" ? "点击控件" : detail.action === "desktop_press_key" ? "发送按键" : detail.action === "browser_click" ? "点击网页链接或按钮" : detail.action === "browser_set_text" ? "填写网页输入框" : "向输入框填写文字";
    const selector = detail.controlName ? `控件名称：${detail.controlName}` : `Automation ID：${detail.automationId || "（缺失）"}`;
    const browserAction = detail.action === "browser_click" || detail.action === "browser_set_text";
    const rows = [["动作", actionLabel], [browserAction ? "网页" : "窗口", browserAction ? `${detail.title || "（未知）"}\n${detail.url || ""}` : detail.title || "（未知）"], ["目标", detail.action === "desktop_press_key" ? "目标窗口前台焦点" : selector]];
    if (detail.action === "desktop_press_key") rows.push(["按键", String(detail.key || "（无效）")]);
    if (["desktop_set_text", "browser_set_text"].includes(detail.action)) rows.push(["写入内容", String(detail.text || "")]);
    for (const [labelText, valueText] of rows) {
      const label = document.createElement("dt"); label.textContent = labelText;
      const value = document.createElement("dd"); value.textContent = valueText;
      desktopApprovalDetails.append(label, value);
    }
    desktopApprovalDialog.showModal();
  } catch {} finally { desktopApprovalPollBusy = false; }
}

async function decideDesktopApproval(approved) {
  const id = activeDesktopApprovalId;
  if (!id) return;
  const buttons = desktopApprovalDialog.querySelectorAll("button");
  buttons.forEach(button => { button.disabled = true; });
  try {
    const response = await apiFetch(`/api/agent/approvals/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approved }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "确认状态已变化。");
    activeDesktopApprovalId = "";
    desktopApprovalDialog.close();
    await refreshDesktopApprovals();
  } catch (error) { composerStatus.textContent = error.message || "桌面操作确认失败。"; }
  finally { buttons.forEach(button => { button.disabled = false; }); }
}

document.querySelector("#desktop-approval-allow").addEventListener("click", () => void decideDesktopApproval(true));
document.querySelector("#desktop-approval-deny").addEventListener("click", () => void decideDesktopApproval(false));

document.querySelector("#agent-tasks-open").addEventListener("click", () => {
  agentTasksDialog.showModal();
  void refreshAgentTasks();
});
document.querySelector("#agent-task-close").addEventListener("click", () => agentTasksDialog.close());
document.querySelector("#agent-task-banner-open").addEventListener("click", () => {
  agentTasksDialog.showModal(); void refreshAgentTasks();
});
document.querySelector("#agent-task-banner-stop").addEventListener("click", () => {
  if (activeAgentTaskId) void updateAgentTask(activeAgentTaskId, "stop");
});
agentTaskForm.addEventListener("submit", async event => {
  event.preventDefault();
  const goal = agentTaskInput.value.trim();
  if (!goal || !accessToken) return;
  agentTaskSubmit.disabled = true;
  agentTaskSubmit.textContent = "正在排队…";
  try {
    const response = await apiFetch("/api/agent/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ goal }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "任务创建失败。");
    agentTaskInput.value = "";
    await refreshAgentTasks();
  } catch (error) { composerStatus.textContent = error.message || "任务创建失败。"; }
  finally { agentTaskSubmit.disabled = false; agentTaskSubmit.textContent = "规划并开始"; }
});

function readToken() { return accessToken; }

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const token = readToken();
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...options, headers, cache: "no-store" });
  if (response.status === 401 && token && token === accessToken) invalidateLogin();
  return response;
}

function invalidateLogin() {
  accessToken = "";
  connected = false;
  syncReady = false;
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  if (!accessDialog.open) accessDialog.showModal();
}

async function connect(token) {
  const response = await fetch("/api/status", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(12000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || "登录已失效，请重新输入账号密码。"), { status: response.status });
  if (accessToken !== token) throw new Error("登录状态已改变。");
  if (Number.isFinite(result.contextLimit) && result.contextLimit > 0) contextLimit = result.contextLimit;
  separateOllama = result.separateOllama === true;
  accessToken = token;
  syncReady = false;
  try {
    const sharedResponse = await fetch("/api/sessions", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!sharedResponse.ok) throw Object.assign(new Error("无法读取共享聊天记录。"), { status: sharedResponse.status });
    const shared = await sharedResponse.json();
    sessions = mergeSessionLists(loadSessions(), shared.sessions || []);
    activeSession = sessions.find(session => session.id === (activeSession?.id || localStorage.getItem("dot-pet-mobile-active"))) || sessions[0];
    if (!activeSession) { activeSession = { id: crypto.randomUUID(), title: "新会话", createdAt: Date.now(), updatedAt: Date.now(), messages: [] }; sessions.unshift(activeSession); }
    storeSessionsLocally();
    syncReady = true;
    await syncSessions();
    if (accessToken !== token) throw new Error("登录状态已改变。");
    renderConversation();
  } catch (error) {
    syncReady = false;
    throw error;
  }
  connected = true;
  refreshGenerationStatus();
  if (rememberToken.checked) {
    localStorage.setItem(TOKEN_KEY, token);
    sessionStorage.removeItem(TOKEN_KEY);
  } else {
    sessionStorage.setItem(TOKEN_KEY, token);
    localStorage.removeItem(TOKEN_KEY);
  }
  accessDialog.close();
  setConnectionStatus(result.customConfigured || result.modelAvailable ? "已连接" : "服务已连接 · 模型暂不可用");
  composerStatus.textContent = result.customConfigured ? "聊天使用头像中设置的模型。" : result.modelAvailable ? "消息由你的本机 Ollama 处理；聊天记录会同步到已登录设备。" : "请确认 Ollama 已启动，并已安装聊天模型。";
  chatInput.focus();
}

async function refreshGenerationStatus() {
  if (!connected || !accessToken) return;
  try {
    const response = await apiFetch("/api/freevideo/activity", { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(await readError(response));
    const { job, modelRestore } = await response.json();
    generationJob = job;
    if (job?.status === "cancelling") generationStopping = true;
    if (!job) generationStopping = false;
    generationStatus.hidden = !job && !modelRestore;
    generationStop.hidden = !job;
    if (!job) {
      if (modelRestore) generationText.textContent = modelRestore.error || "正在恢复聊天模型，请稍候…";
      return;
    }
    const seconds = job.progress?.remaining_seconds;
    const estimate = Number.isFinite(seconds) && seconds > 0 ? `预计还需 ${Math.max(1, Math.ceil(seconds / 60))} 分钟` : "剩余时间计算中";
    const type = job.kind === "image" ? "图片" : "视频";
    const phase = job.status === "cancelling" ? `正在停止${type}生成` : job.status === "running" ? `正在生成${type}` : `${type}等待中`;
    generationText.textContent = `${phase}${job.label ? ` · ${job.label}` : ""} · ${estimate}；${separateOllama ? "可以继续聊天" : "暂时无法聊天"}`;
    generationStop.disabled = generationStopping;
    generationStop.textContent = generationStopping ? "正在停止…" : "停止生成";
  } catch (error) {
    if (!accessToken) { generationStatus.hidden = true; return; }
    generationStatus.hidden = false;
    generationText.textContent = error.name === "TimeoutError" ? "查询生成状态超时，正在重试。" : error.message === "Fetch is aborted" ? "FreeVideo 状态查询中断，正在重试。" : error.message || "无法确认生成状态，请检查 FreeVideo。";
    generationStop.disabled = true;
  }
}

generationStop.addEventListener("click", async () => {
  if (!generationJob || generationStopping) return;
  generationStopping = true;
  generationStop.disabled = true;
  generationStop.textContent = "正在停止…";
  try {
    const response = await apiFetch("/api/freevideo/activity", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: generationJob.id }) });
    if (!response.ok) throw new Error(await readError(response));
    await refreshGenerationStatus();
  } catch (error) {
    generationStopping = false;
    generationStop.disabled = false;
    generationText.textContent = error.message || "停止失败，请重试。";
  }
});

async function ensureConnection() {
  if (connected && accessToken) return true;
  if (connectionAttempt) return connectionAttempt;
  const token = accessToken;
  if (!token) {
    if (!accessDialog.open) accessDialog.showModal();
    return false;
  }
  connectionAttempt = (async () => {
    try { await connect(token); return true; }
    catch (error) {
      if (accessToken !== token) return Boolean(connected && accessToken);
      connected = false;
      if (error.status === 401 && accessToken === token) invalidateLogin();
      else { setConnectionStatus("连接暂时中断，正在等待恢复"); composerStatus.textContent = "网络恢复后会自动重新连接。"; }
      return false;
    } finally { connectionAttempt = null; }
  })();
  return connectionAttempt;
}

async function refreshOnResume() {
  if (document.visibilityState !== "visible" || resumeRefresh || !accessToken) return;
  resumeRefresh = (async () => {
    try {
      if (!connected && !await ensureConnection()) return;
      const activity = refreshGenerationStatus();
      const cards = [...document.querySelectorAll(".media-card")].map(refreshMediaCard);
      const status = await apiFetch("/api/status", { signal: AbortSignal.timeout(12000) });
      if (!status.ok) throw new Error("连接暂时中断。");
      const state = await status.json();
      separateOllama = state.separateOllama === true;
      setConnectionStatus(state.customConfigured || state.modelAvailable ? "已连接" : "服务已连接 · 模型暂不可用");
      syncQueue = syncQueue.catch(() => {}).then(syncSessions);
      await Promise.allSettled([syncQueue, activity, ...cards]);
    } catch {
      if (accessToken) { connected = false; setConnectionStatus("连接暂时中断，正在等待恢复"); }
    } finally { resumeRefresh = null; }
  })();
  return resumeRefresh;
}

async function readError(response) {
  try {
    const result = await response.json();
    return result.error || `本地接口返回错误（HTTP ${response.status}）。`;
  } catch { return `本地接口返回错误（HTTP ${response.status}）。`; }
}

function markResponseFinishing() {
  if (responseFinishing) return;
  responseFinishing = true;
  // Ollama has finished even if the server is still saving the shared turn.
  // Stop must no longer look available during that persistence tail.
  requestController = null;
  sendButton.disabled = true;
  sendButton.dataset.busy = "false";
  sendButton.setAttribute("aria-label", "正在完成回复");
  sendButton.title = "正在保存聊天记录";
  sendButton.innerHTML = sendIconMarkup;
  composerStatus.textContent = "回答已生成，正在保存聊天记录…";
}

async function reconcileActiveTurnFromServer() {
  const recovery = activeTurnRecovery;
  if (!recovery || activeTurnId !== recovery.id || !accessToken || recoveryPollInFlight) return;
  recoveryPollInFlight = true;
  try {
    const response = await fetch("/api/sessions", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return;
    const shared = await response.json();
    const savedReply = shared.sessions?.find(session => session.id === recovery.sessionId)?.messages
      .some(item => item.id === recovery.assistantMessageId && item.role === "assistant");
    if (!savedReply || activeTurnRecovery !== recovery || activeTurnId !== recovery.id) return;
    sessions = mergeSessionLists(sessions, shared.sessions || []);
    activeSession = sessions.find(session => session.id === recovery.sessionId) || activeSession;
    storeSessionsLocally();
    finishTurnFromSavedReply(recovery);
  } catch {
    // Keep the stream alive; the normal completion event remains authoritative.
  } finally {
    recoveryPollInFlight = false;
  }
}

function startActiveTurnRecoveryPolling() {
  if (activeRecoveryPollTimer !== null) return;
  activeRecoveryPollTimer = window.setInterval(() => {
    if (!turnInProgress || !activeTurnRecovery) {
      window.clearInterval(activeRecoveryPollTimer);
      activeRecoveryPollTimer = null;
      return;
    }
    void reconcileActiveTurnFromServer();
  }, 1200);
}

async function streamReply(messages, contentNode, article, preference, turn, turnId) {
  const startedAt = performance.now();
  const controller = requestController || new AbortController();
  requestController = controller;
  const timeout = window.setTimeout(() => controller.abort("timeout"), 300000);
  let animationTimer = null;
  let visibleReply = "";
  let reply = "";
  let webSearch = null;
  const animate = () => {
    if (animationTimer !== null || visibleReply.length >= reply.length) return;
    animationTimer = window.setInterval(() => {
      const remaining = reply.length - visibleReply.length;
      if (remaining <= 0) { window.clearInterval(animationTimer); animationTimer = null; return; }
      const end = Math.min(reply.length, visibleReply.length + Math.max(1, Math.ceil(remaining / 25)));
      // Do not split a surrogate pair when revealing emoji.
      const safeEnd = end < reply.length && /[\uD800-\uDBFF]/.test(reply[end - 1]) ? end + 1 : end;
      visibleReply = reply.slice(0, safeEnd);
      contentNode.classList.remove("message-content--thinking");
      contentNode.textContent = visibleReply;
      scrollToLatest();
    }, 25);
  };
  try {
    const response = await apiFetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, ...preference, turn }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(await readError(response));
    const phaseNode = contentNode.querySelector(".thinking-phase");
    if (phaseNode) phaseNode.textContent = "模型已响应，正在生成回答…";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let doneReason = "";
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = pending.split("\n");
      pending = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const part = JSON.parse(line);
        if (part.error) throw new Error(part.error);
        if (part.agentEvent && phaseNode) phaseNode.textContent = part.agentEvent;
        if (part.webSearch) webSearch = part.webSearch;
        if (part.message?.content) {
          reply += part.message.content;
          startActiveTurnRecoveryPolling();
          animate();
        }
        if (part.done) {
          doneReason = part.done_reason || "";
          markResponseFinishing();
        }
      }
      if (done) break;
    }
    if (pending.trim()) {
      const part = JSON.parse(pending);
      if (part.agentEvent && phaseNode) phaseNode.textContent = part.agentEvent;
      if (part.webSearch) webSearch = part.webSearch;
      if (part.message?.content) { reply += part.message.content; startActiveTurnRecoveryPolling(); }
      if (part.done) {
        doneReason = part.done_reason || "";
        markResponseFinishing();
      }
    }
    if (!reply.trim()) throw new Error("模型没有返回文字，请稍后重试。");
    // A few proxies or interrupted streams can omit the final `done` record
    // even though the response body ended cleanly with a complete answer.
    // Once the stream has ended, there is nothing left for Stop to cancel.
    markResponseFinishing();
    if (doneReason === "length") reply += "\n\n（回答达到模型长度上限；可以让 Dot-pet 接着回答。）";
    // Some servers finish the HTTP stream only after persisting the shared turn.
    // The stop action was already removed when its final `done` event arrived.
    animate();
    while (visibleReply.length < reply.length) await new Promise(resolve => window.setTimeout(resolve, 25));
    contentNode.classList.remove("message-content--thinking");
    renderAssistantMarkdown(contentNode, reply, webSearch);
    article.classList.remove("message--pending");
    const durationMs = Math.round(performance.now() - startedAt);
    const saved = pushMessage("assistant", reply, turn.assistantMessageId, { durationMs, ...(webSearch ? { webSearch } : {}) });
    addAnswerDetails(article, { durationMs, question: turn.userMessage.text, answer: reply, sessionId: turn.sessionId, messageId: saved.id });
    addSearchSources(article, webSearch);
    // At this point the HTTP body has ended and the complete answer is saved
    // locally. Release the composer here instead of waiting for the outer
    // request cleanup; mobile browsers can delay that continuation when the
    // page is backgrounded, leaving the visible button stuck on Stop.
    if (activeTurnId === turnId) {
      responseFinishing = false;
      setTurnInProgress(false);
      if (activeRecoveryPollTimer !== null) window.clearInterval(activeRecoveryPollTimer);
      activeRecoveryPollTimer = null;
    }
    // Cross-device sync is deliberately independent from the send button.
    void flushSessionSync();
    setConnectionStatus("已连接");
  } finally {
    if (animationTimer !== null) window.clearInterval(animationTimer);
    window.clearTimeout(timeout);
    if (activeTurnId === turnId) renderConversation();
  }
}

function setTurnInProgress(value) {
  turnInProgress = value;
  chatInput.disabled = false;
  sendButton.disabled = false;
  sendButton.dataset.busy = String(value);
  sendButton.setAttribute("aria-label", value ? "停止生成" : "发送消息");
  sendButton.title = value ? "停止当前回复" : "发送消息";
  sendButton.innerHTML = value
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>'
    : sendIconMarkup;
}

function finishTurnFromSavedReply(recovery, statusText = "回复已完成；可以继续发送消息。") {
  if (!recovery || activeTurnId !== recovery.id) return false;
  if (activeTurnRecovery?.controller && !activeTurnRecovery.controller.signal.aborted) {
    activeTurnRecovery.controller.abort("server-completed");
  }
  recovery.pendingArticle?.remove();
  if (requestController === recovery.controller) requestController = null;
  activeTurnId = null;
  activeTurnRecovery = null;
  responseFinishing = false;
  if (activeRecoveryPollTimer !== null) window.clearInterval(activeRecoveryPollTimer);
  activeRecoveryPollTimer = null;
  if (stopRecoveryTimer !== null) window.clearTimeout(stopRecoveryTimer);
  stopRecoveryTimer = null;
  setTurnInProgress(false);
  composerStatus.textContent = statusText;
  renderConversation();
  return true;
}

function recoverFinishedTurnAfterResume() {
  // Backgrounded mobile browsers can pause the stream callback after the
  // server has persisted the final message. Reconcile by this turn's stable
  // assistant ID; a missing pending bubble by itself is not proof of success.
  if (!turnInProgress || !activeTurnRecovery || !activeSession) return;
  const recovery = activeTurnRecovery;
  if (recovery.sessionId !== activeSession.id) return;
  const savedReply = activeSession.messages.some(item => item.id === recovery.assistantMessageId && item.role === "assistant");
  if (savedReply) finishTurnFromSavedReply(recovery);
}

window.addEventListener("pageshow", recoverFinishedTurnAfterResume);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") recoverFinishedTurnAfterResume();
});

function stopCurrentTurn() {
  if (!turnInProgress || responseFinishing) return;
  const stoppedTurn = activeTurnRecovery;
  if (requestController && !requestController.signal.aborted) requestController.abort("user");
  if (stopRecoveryTimer !== null) window.clearTimeout(stopRecoveryTimer);
  stopRecoveryTimer = null;
  // Release the UI immediately. Waiting for an abort event or a timer here
  // leaves mobile users staring at Stop when the tab is background-throttled.
  // The stream's local controller is already aborted, and its catch/finally
  // paths are guarded by the turn ID so a later turn cannot be cleared by it.
  stoppedTurn?.pendingArticle?.remove();
  if (activeRecoveryPollTimer !== null) window.clearInterval(activeRecoveryPollTimer);
  activeRecoveryPollTimer = null;
  activeTurnId = null;
  activeTurnRecovery = null;
  responseFinishing = false;
  requestController = null;
  setTurnInProgress(false);
  setConnectionStatus("已停止当前回复");
  composerStatus.textContent = "已停止；可以继续输入或发送新消息。";
  void syncSessions().catch(() => {});
}

async function waitForTurnOrStop(promise, signal) {
  if (signal.aborted) throw new DOMException("请求已停止", "AbortError");
  let onAbort;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        onAbort = () => reject(new DOMException("请求已停止", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
      })
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function sendMessage(text) {
  if (!text.trim() || turnInProgress) return;
  responseFinishing = false;
  const turnId = crypto.randomUUID();
  activeTurnId = turnId;
  activeTurnRecovery = null;
  const userText = text.trim();
  const mediaCommand = /^@(视频生成|图片生成)\s*([\s\S]*)$/.exec(userText);
  requestController = new AbortController();
  const turnController = requestController;
  setTurnInProgress(true);
  chatInput.value = "";
  resizeInput();
  const restoreDraft = () => {
    if (!chatInput.value) chatInput.value = userText;
    resizeInput();
    if (activeTurnId === turnId) {
      activeTurnId = null;
      activeTurnRecovery = null;
      requestController = null;
      setTurnInProgress(false);
    }
  };
  // Let the cleared composer paint, but do not let a backgrounded mobile tab
  // hold the turn open forever when requestAnimationFrame is throttled.
  const paintComposer = new Promise(resolve => {
    let frames = 0;
    let settled = false;
    let fallback;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallback);
      resolve();
    };
    fallback = window.setTimeout(finish, 120);
    const paintFrame = () => {
      if (++frames >= 2) finish();
      else requestAnimationFrame(paintFrame);
    };
    requestAnimationFrame(paintFrame);
  });
  try { await waitForTurnOrStop(paintComposer, turnController.signal); }
  catch {
    composerStatus.textContent = "已停止；可以继续输入或发送新消息。";
    restoreDraft();
    return;
  }
  if (mediaCommand && !mediaCommand[2].trim()) {
    composerStatus.textContent = "请在指令后描述想要生成的内容。";
    restoreDraft();
    return;
  }
  const userItem = pushMessage("user", userText);
  welcome.hidden = true;
  addMessage("user", userText, { time: userItem.time });
  if (mediaCommand) mediaAttachments.classList.add("is-busy");
  // The chat endpoint persists the user message before calling Ollama. Cross
  // device synchronization can wait until the reply is saved.
  const sessionForTurn = sessions.find(session => session.messages.some(item => item.id === userItem.id)) || activeSession;
  const simpleGreeting = /^(你好|您好|嗨|哈喽|hello|hi)[!！。,.，、?？\s]*$/i.test(userText);
  const context = simpleGreeting
    ? [{ role: "user", content: userText }]
    : buildRequestContext(sessionForTurn.messages.slice(-16));
  const requestPreference = { mode: modePreference.mode, effort: modePreference.effort };
  const turn = {
    sessionId: sessionForTurn.id,
    title: sessionForTurn.title,
    createdAt: sessionForTurn.createdAt,
    userMessage: userItem,
    assistantMessageId: crypto.randomUUID()
  };
  const pendingArticle = addMessage("pet", "", { pending: true, phase: "正在连接本机模型…" });
  activeTurnRecovery = { id: turnId, controller: turnController, sessionId: turn.sessionId, assistantMessageId: turn.assistantMessageId, pendingArticle };
  const contentNode = pendingArticle.querySelector(".message-content");
  setConnectionStatus("Dot-pet 正在思考……");
  composerStatus.textContent = `${requestPreference.mode === "thinking" ? `思考模式 · ${EFFORT_LEVELS.find(level => level.key === requestPreference.effort).label}` : "普通模式"} · 回复会逐字显示。`;
  try {
    if (!await waitForTurnOrStop(ensureConnection(), turnController.signal)) throw new Error("连接暂时中断，请检查网络后重试。");
    if (requestController?.signal.aborted) throw new DOMException("请求已停止", "AbortError");
    // A normal chat on the separate Ollama machine has no GPU conflict with
    // FreeVideo, so do not wait for a FreeVideo status round trip.
    if (!separateOllama || mediaCommand) await refreshGenerationStatus();
    if (generationJob && (!separateOllama || mediaCommand)) throw new Error("FreeVideo 正在生成，请等待完成或停止任务后再发送。");
    if (mediaCommand) {
      const phase = contentNode.querySelector(".thinking-phase");
      if (phase) phase.textContent = "正在整理提示词并准备生成…";
      const mode = mediaCommand[1] === "视频生成" ? "video" : "image";
      const attachments = await serializeAttachments(mode);
      const result = await apiFetch("/api/freevideo/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turn, messages: context, attachments }), signal: turnController.signal });
      if (!result.ok) throw new Error(await readError(result));
      const { message } = await result.json();
      clearAttachmentSet(mode);
      const target = sessions.find(session => session.id === turn.sessionId);
      if (target && !target.messages.some(item => item.id === message.id)) { target.messages.push(message); target.updatedAt = message.time; }
      saveSessions();
      pendingArticle.remove();
      requestController = null;
      renderConversation();
      refreshGenerationStatus();
      setConnectionStatus("已连接");
      composerStatus.textContent = "任务已提交，可关闭网页，稍后回来查看。";
    } else {
      await streamReply(context, contentNode, pendingArticle, requestPreference, turn, turnId);
      composerStatus.textContent = "聊天记录已同步到已登录设备。";
    }
  } catch (error) {
    const stoppedByUser = turnController.signal.reason === "user";
    void flushSessionSync();
    if (turnController.signal.reason === "server-completed") return;
    pendingArticle.remove();
    if (stoppedByUser) {
      setConnectionStatus("已停止当前回复");
      composerStatus.textContent = "已停止；可以继续输入或发送新消息。";
      return;
    }
    if (mediaCommand && !chatInput.value) { chatInput.value = userText; resizeInput(); }
    const reason = error.name === "AbortError" || error.message === "timeout"
      ? "模型等待超时了，请确认本机 Ollama 正在运行后重试。"
      : error.message || "连接本机模型失败，请稍后重试。";
    addMessage("pet", reason, { error: true });
    setConnectionStatus(mediaCommand ? "生成任务未提交" : error.name === "AbortError" ? "模型响应超时" : "本机模型连接异常");
    composerStatus.textContent = mediaCommand ? "请查看消息中的原因，然后重试。" : "请检查手机与电脑网络、Ollama 状态和 Tunnel 连接。";
  } finally {
    if (activeTurnId === turnId) {
      if (stopRecoveryTimer !== null) window.clearTimeout(stopRecoveryTimer);
      stopRecoveryTimer = null;
      activeTurnId = null;
      activeTurnRecovery = null;
      if (requestController === turnController) requestController = null;
      responseFinishing = false;
      if (activeRecoveryPollTimer !== null) window.clearInterval(activeRecoveryPollTimer);
      activeRecoveryPollTimer = null;
      mediaAttachments.classList.remove("is-busy");
      setTurnInProgress(false);
      chatInput.focus();
    }
  }
}

function resizeInput() {
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(chatInput.scrollHeight, 160)}px`;
  renderContextMeter();
}

chatForm.addEventListener("submit", event => {
  event.preventDefault();
  if (turnInProgress) { stopCurrentTurn(); return; }
  sendMessage(chatInput.value);
});
chatInput.addEventListener("input", () => { resizeInput(); showAttachmentSlots(); });
chatInput.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!turnInProgress) chatForm.requestSubmit();
  }
});
modeTrigger.addEventListener("click", () => {
  renderModePreference();
  modeDialog.showModal();
  modeTrigger.setAttribute("aria-expanded", "true");
});
document.querySelector("#mode-close").addEventListener("click", () => modeDialog.close());
modeDialog.addEventListener("close", () => modeTrigger.setAttribute("aria-expanded", "false"));
modeDialog.addEventListener("click", event => { if (event.target === modeDialog) modeDialog.close(); });
modeDialog.querySelectorAll(".mode-switch button").forEach(button => {
  button.addEventListener("click", () => {
    modePreference.mode = button.dataset.mode;
    saveModePreference();
    renderModePreference();
  });
});
effortSlider.addEventListener("input", () => {
  modePreference.effort = EFFORT_LEVELS[Number(effortSlider.value)].key;
  saveModePreference();
  renderModePreference();
});
document.querySelector("#new-chat").addEventListener("click", () => {
  if (requestController) return;
  createSession();
});
document.querySelector("#history-open").addEventListener("click", () => {
  historyFilter = "active";
  renderHistory();
  historyDialog.showModal();
});
document.querySelector("#history-filter-active").addEventListener("click", () => { historyFilter = "active"; renderHistory(); });
document.querySelector("#history-filter-archived").addEventListener("click", () => { historyFilter = "archived"; renderHistory(); });
document.querySelector("#history-close").addEventListener("click", () => historyDialog.close());
document.querySelector("#clear-chat").addEventListener("click", () => {
  if (!activeSession?.messages.length || requestController) return;
  activeSession.messages = [];
  activeSession.title = "新会话";
  activeSession.clearedAt = Date.now();
  activeSession.updatedAt = activeSession.clearedAt;
  renderConversation();
});
document.querySelector("#lock-app").addEventListener("click", () => {
  const previousToken = accessToken;
  if (previousToken) fetch("/api/logout", { method: "POST", headers: { Authorization: `Bearer ${previousToken}` }, keepalive: true }).catch(() => {});
  accessToken = "";
  connected = false;
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
accessUsername.value = "";
accessPassword.value = "";
  if (!accessDialog.open) accessDialog.showModal();
});
accessForm.addEventListener("submit", async event => {
  event.preventDefault();
  accessError.hidden = true;
  accessSubmit.disabled = true;
accessSubmit.textContent = "登录中…";
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: accessUsername.value.trim(), password: accessPassword.value, remember: rememberToken.checked }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "登录失败，请重试。");
    localStorage.setItem(REMEMBER_KEY, rememberToken.checked ? "true" : "false");
    accessToken = result.token;
    if (rememberToken.checked) { localStorage.setItem(TOKEN_KEY, result.token); sessionStorage.removeItem(TOKEN_KEY); }
    else { sessionStorage.setItem(TOKEN_KEY, result.token); localStorage.removeItem(TOKEN_KEY); }
    await connect(result.token);
    accessPassword.value = "";
  } catch (error) {
    accessError.textContent = error.message;
    accessError.hidden = false;
  } finally {
    accessSubmit.disabled = false;
    accessSubmit.textContent = "登录";
  }
});
accessDialog.addEventListener("cancel", event => {
  if (!accessToken) event.preventDefault();
});

if (!activeSession) {
  activeSession = { id: crypto.randomUUID(), title: "新会话", createdAt: Date.now(), archived: false, archiveUpdatedAt: 0, messages: [] };
  sessions.unshift(activeSession);
  saveSessions();
}
renderConversation();
renderModePreference();
ensureConnection();
void refreshAgentTasks();
void refreshDesktopApprovals();
window.setInterval(() => { void refreshDesktopApprovals(); }, 2000);
window.setInterval(() => {
  if (document.visibilityState !== "visible") return;
  void refreshAgentTasks();
  if (!connected || !syncReady) { if (accessToken) refreshOnResume(); return; }
  syncQueue = syncQueue.then(syncSessions).catch(() => {});
  refreshGenerationStatus();
  document.querySelectorAll(".media-card").forEach(refreshMediaCard);
}, 5000);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { refreshOnResume(); void refreshAgentTasks(); void refreshDesktopApprovals(); } });
window.addEventListener("pageshow", () => { refreshOnResume(); void refreshAgentTasks(); void refreshDesktopApprovals(); });
window.addEventListener("online", refreshOnResume);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js?v=43", { updateViaCache: "none" }).catch(() => {});
