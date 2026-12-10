(() => {
  const byId = id => document.getElementById(id);
  const dialog = byId("model-settings");
  const list = byId("model-list");
  const select = byId("model-selection");
  const fields = byId("model-settings-fields");
  const status = byId("model-settings-status");
  const save = byId("model-save");
  let revision, loadId = 0;
  function rows() { return [...list.children]; }
  function refresh() {
    const selected = select.value;
    select.replaceChildren(new Option("Auto · 按优先级", "auto"));
    for (const [i, row] of rows().entries()) {
      const name = row.querySelector('[data-field="name"]')?.value || (row.dataset.id === "ollama" ? "Ollama" : "新模型");
      row.querySelector(".model-name").textContent = name;
      row.querySelector('[data-action="up"]').disabled = i === 0;
      row.querySelector('[data-action="down"]').disabled = i === list.children.length - 1;
      if (row.querySelector(".model-enabled").checked) select.add(new Option(name, row.dataset.id));
    }
    select.value = [...select.options].some(o => o.value === selected) ? selected : "auto";
  }
  function add(model, editing = false) {
    const row = byId("model-row-template").content.firstElementChild.cloneNode(true);
    row.dataset.id = model.id;
    row.querySelector(".model-enabled").checked = model.enabled;
    const detail = row.querySelector("details");
    if (model.id === "ollama") {
      detail.remove();
      row.querySelector(".model-id").textContent = model.model;
    } else {
      row.querySelector(".model-id").textContent = "OpenAI 兼容 · Chat Completions";
      row.dataset.hasKey = String(model.hasKey === true);
      for (const key of ["name", "baseUrl", "model"]) row.querySelector('[data-field="' + key + '"]').value = model[key] || "";
      row.querySelector('[data-field="key"]').placeholder = model.hasKey ? "已保存，留空保留" : "按服务商要求填写";
      row.querySelector(".clear-key").hidden = !model.hasKey;
      detail.open = editing;
    }
    list.append(row);
    return row;
  }
  function lock(busy) { fields.disabled = busy; save.disabled = busy; }
  byId("model-settings-open").addEventListener("click", async () => {
    if (!readToken()) { if (!accessDialog.open) accessDialog.showModal(); return; }
    const request = ++loadId;
    lock(true); status.textContent = "正在读取模型设置…";
    dialog.showModal();
    try {
      const res = await apiFetch("/api/chat-models", { signal: AbortSignal.timeout(12000) });
      const state = await res.json();
      if (request !== loadId) return;
      if (!res.ok) throw new Error(state.error);
      revision = state.revision;
      state.models.forEach(model => add(model));
      refresh(); select.value = state.selection; status.textContent = ""; lock(false);
    } catch (err) { if (request === loadId) status.textContent = err.message || "读取失败。"; }
  });
  byId("model-settings-close").onclick = () => dialog.close();
  dialog.addEventListener("close", () => { loadId++; list.replaceChildren(); select.replaceChildren(); });
  byId("model-add").onclick = () => {
    const row = add({ id: crypto.randomUUID(), enabled: true }, true);
    refresh();
    row.querySelector('[data-field="name"]').focus();
  };
  list.addEventListener("input", event => { if (event.target.matches('.model-enabled, [data-field="name"]')) refresh(); });
  list.addEventListener("change", event => {
    if (event.target.matches("[data-discovered-model]") && event.target.value) {
      event.target.closest(".model-row").querySelector('[data-field="model"]').value = event.target.value;
    }
  });
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const row = button.closest(".model-row");
    if (button.dataset.action === "discover") {
      const address = row.querySelector('[data-field="baseUrl"]').value.trim();
      const key = row.querySelector('[data-field="key"]').value.trim();
      const picker = row.querySelector("[data-discovered-model]");
      button.disabled = true; button.textContent = "正在获取…";
      apiFetch("/api/chat-models/discover", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profileId: row.dataset.id, baseUrl: address, ...(key ? { key } : {}) }), signal: AbortSignal.timeout(15000) })
        .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error); picker.replaceChildren(new Option("选择模型…", ""), ...result.models.map(model => new Option(model, model))); status.textContent = "已获取 " + result.models.length + " 个模型。"; })
        .catch(error => { status.textContent = error.message || "获取模型列表失败。"; })
        .finally(() => { button.disabled = false; button.textContent = "获取模型列表"; });
      return;
    }
    if (button.dataset.action === "remove") row.remove();
    if (button.dataset.action === "up" && row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
    if (button.dataset.action === "down" && row.nextElementSibling) list.insertBefore(row.nextElementSibling, row);
    refresh();
  });
  fields.addEventListener("invalid", event => { const details = event.target.closest("details"); if (details) details.open = true; }, true);
  byId("model-settings-form").onsubmit = async event => {
    event.preventDefault();
    const models = rows().map(row => {
      const m = { id: row.dataset.id, enabled: row.querySelector(".model-enabled").checked };
      for (const input of row.querySelectorAll("[data-field]")) {
        if (input.type === "checkbox") m[input.dataset.field] = input.checked;
        else if (input.value.trim()) m[input.dataset.field] = input.value.trim();
      }
      return m;
    });
    const request = loadId;
    lock(true); status.textContent = "正在保存…";
    try {
      const res = await apiFetch("/api/chat-models", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision, selection: select.value, models }), signal: AbortSignal.timeout(15000) });
      const data = await res.json();
      if (request !== loadId) return;
      if (!res.ok) throw new Error(data.error);
      dialog.close();
      composerStatus.textContent = "模型设置已保存，下条消息生效。";
    } catch (err) {
      if (request === loadId) { status.textContent = err.message || "保存失败。"; lock(false); }
    }
  };
})();
