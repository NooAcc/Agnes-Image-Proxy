/** Decode existing b64_json originals into local preview Blobs under the unchanged CSP. */
export function generationResultBlob(encoded, win) {
  if (typeof encoded !== "string" || !encoded || encoded.length > Math.ceil(64 * 1024 * 1024 / 3) * 4) {
    throw new Error("生成图片内容无效或超过 64 MiB");
  }
  let raw;
  try { raw = win.atob(encoded); } catch { throw new Error("生成图片编码无效"); }
  if (!raw.length || raw.length > 64 * 1024 * 1024) throw new Error("生成图片内容无效");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  let mime = "";
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((n,i) => bytes[i] === n)) mime = "image/png";
  else if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = "image/jpeg";
  else if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) mime = "image/webp";
  if (!mime) throw new Error("生成图片不是支持的 PNG、JPEG 或 WebP");
  return new win.Blob([bytes], { type: mime });
}

/** Page state lives across section switches, but never in persistent browser storage. */
export function createGenerationController(win, helpers, onChange) {
  const A = win.Agnes;
  const references = helpers.createGenerationReferences(win, (path, options) => A.api(path, options));
  const defaults = { prompt: "", model: "", n: 1, customSize: false, tier: "1K", ratio: "1:1", dimensions: "1536x1024", followReferenceSize: false };
  const form = Object.assign({}, defaults);
  let models = [], tasks = [], selectedTaskId = null, nextTaskID = 0, error = "", disposed = false, initialized = false, initialization = null;
  function publicTask(task) {
    return {
      id: task.id, status: task.status, prompt: task.prompt, model: task.model, n: task.n,
      referenceCount: task.referenceCount, results: task.results.map((item) => ({ url: item.url, mime: item.mime })),
      selected: task.selected, error: task.error, errorStatus: task.errorStatus, durationMS: task.durationMS,
    };
  }
  function snapshot() {
    const current = tasks.find((task) => task.id === selectedTaskId) || null;
    return {
      form: Object.assign({}, form), models: models.slice(), references: references.items,
      tasks: tasks.map(publicTask), selectedTaskId, selected: current ? current.selected : 0, error, initialized,
    };
  }
  function notify() { if (!disposed) onChange(snapshot()); }
  function release(list) { list.forEach((item) => win.URL.revokeObjectURL(item.url)); }
  async function initialize() {
    if (initialized || disposed) return;
    if (initialization) return initialization;
    initialization = (async () => {
      try {
        const ready = await A.ready;
        if ((!ready && A.readyState !== "ready") || disposed) return;
        const response = await A.api("/v1/models");
        const settings = await A.api("/admin/api/settings");
        if (disposed) return;
        models = (response.data || []).map((item) => item.id).filter((id) => typeof id === "string" && id.trim());
        defaults.model = models[0] || "";
        if (!form.model) form.model = defaults.model;
        if (["1K", "2K", "3K", "4K"].includes(settings.defaultSize)) form.tier = defaults.tier = settings.defaultSize;
        initialized = true;
        error = "";
      } catch (failure) { error = failure.message || "无法读取模型和默认设置"; }
      finally { initialization = null; notify(); }
    })();
    return initialization;
  }
  async function run(task) {
    const abort = new win.AbortController();
    task.abort = abort; task.status = "running"; task.error = ""; task.errorStatus = 0;
    task.results = []; task.selected = 0; task.startedAt = Date.now(); task.durationMS = 0;
    notify();
    const incoming = [];
    try {
      const response = await A.api("/admin/api/images/generations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(task.payload), signal: abort.signal });
      if (disposed) { release(incoming); return; }
      if (!response || !Array.isArray(response.data) || !response.data.length) throw new Error("生图响应未包含图片");
      for (const item of response.data) {
        const blob = helpers.generationResultBlob(item && item.b64_json, win);
        incoming.push({ url: win.URL.createObjectURL(blob), mime: blob.type });
      }
      task.results = incoming; task.status = "done";
    } catch (failure) {
      release(incoming);
      if (disposed) return;
      if (abort.signal.aborted || (failure && failure.name === "AbortError")) {
        task.status = "canceled"; task.error = "已取消"; task.errorStatus = 0;
      } else {
        task.status = "failed"; task.error = (failure && failure.message) || "生图失败"; task.errorStatus = Number(failure && failure.status) || 0;
      }
    } finally {
      task.abort = null;
      task.durationMS = Date.now() - task.startedAt;
      if (!disposed) notify();
    }
  }
  async function submit() {
    if (disposed) throw new Error("生图控制台已关闭");
    if (!initialized) { await initialize(); if (!initialized) throw new Error("生图配置尚未就绪"); }
    let payload;
    try { payload = helpers.generationPayload(form, references.items); }
    catch (failure) { error = failure.message; notify(); throw failure; }
    error = "";
    const task = {
      id: "task-" + (++nextTaskID), status: "running", prompt: payload.prompt, model: payload.model, n: payload.n,
      referenceCount: Array.isArray(payload.images) ? payload.images.length : 0,
      results: [], selected: 0, error: "", errorStatus: 0, startedAt: 0, durationMS: 0, payload, abort: null,
    };
    tasks.unshift(task);
    selectedTaskId = task.id;
    notify();
    await run(task);
  }
  async function retry(taskId) {
    if (disposed) throw new Error("生图控制台已关闭");
    const task = tasks.find((item) => item.id === taskId);
    if (!task) throw new Error("任务不存在");
    if (task.status !== "failed" && task.status !== "canceled") return;
    release(task.results); task.results = []; task.selected = 0;
    selectedTaskId = task.id;
    await run(task);
  }
  function cancel(taskId) {
    if (disposed) return;
    const task = tasks.find((item) => item.id === taskId);
    if (task && task.status === "running" && task.abort) task.abort.abort();
  }
  function removeTask(taskId) {
    if (disposed) return;
    const index = tasks.findIndex((item) => item.id === taskId);
    if (index < 0) return;
    const task = tasks[index];
    if (task.abort) task.abort.abort();
    release(task.results);
    tasks.splice(index, 1);
    if (selectedTaskId === taskId) selectedTaskId = tasks.length ? tasks[Math.min(index, tasks.length - 1)].id : null;
    notify();
  }
  function clearFinished() {
    if (disposed) return;
    const kept = [];
    for (const task of tasks) {
      if (task.status === "running") kept.push(task);
      else release(task.results);
    }
    tasks = kept;
    if (!tasks.some((task) => task.id === selectedTaskId)) selectedTaskId = tasks.length ? tasks[0].id : null;
    notify();
  }
  function resetForm() {
    if (disposed) return;
    references.clear(); Object.assign(form, defaults); error = "";
    notify();
  }
  async function add(action) {
    if (disposed) throw new Error("生图控制台已关闭");
    error = "";
    try { const result = await action(); if (!disposed) notify(); return result; }
    catch (failure) { if (!disposed) { error = failure.message; notify(); } throw failure; }
  }
  return {
    initialize, snapshot, submit, retry, cancel, removeTask, clearFinished, resetForm,
    selectTask(taskId) {
      if (disposed || !tasks.some((task) => task.id === taskId)) return;
      selectedTaskId = taskId; notify();
    },
    setForm(patch) {
      if (disposed) return;
      Object.keys(form).forEach((key) => { if (Object.prototype.hasOwnProperty.call(patch, key)) form[key] = patch[key]; });
      notify();
    },
    addFiles(files) { return add(() => references.addFiles(files)); },
    addURL(url) { return add(() => references.addURL(url)); },
    addGalleryImage(item) { return add(() => references.addGalleryImage(item)); },
    removeReference(id) { if (!disposed) { references.remove(id); notify(); } },
    moveReference(id, delta) { if (!disposed) { references.move(id, delta); notify(); } },
    selectResult(index) {
      if (disposed) return;
      const task = tasks.find((item) => item.id === selectedTaskId);
      if (!task || !Number.isInteger(index) || index < 0 || index >= task.results.length) return;
      task.selected = index; notify();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const task of tasks) { if (task.abort) task.abort.abort(); release(task.results); task.results = []; }
      references.dispose();
    },
  };
}
