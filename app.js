(() => {
  'use strict';

  // ==========================================================
  // Constants and application state
  // ==========================================================
  const $ = id => document.getElementById(id);
  const DB_NAME = 'daily-snap-meta';
  const STORE = 'handles';
  const HANDLE_KEY = 'directory';
  const DEFAULT_TOPICS = ['Study', 'Debug', 'Develop'];
  // Only the Topic with this name (case-insensitive) makes Snaps checkable Todo items.
  const TODO_TOPIC = 'Todo';

  let records = [];
  let topics = [...DEFAULT_TOPICS];
  let tags = [];

  // File System Access handles and the last raw JSON we read/wrote.
  let directoryHandle = null;
  let settingsHandle = null;
  let snapsHandle = null;
  let linkedSnapshots = null;

  // UI state
  let selectedDate = localDate();
  // Day explicitly picked in the calendar; narrows History results while filters are active.
  let pickedDate = null;
  // Sunday (YYYY-MM-DD) of the week picked via the calendar's Week column.
  let pickedWeek = null;
  let calendarMonth = new Date();
  let editingId = null;
  let editTags = [];
  let statsType = 'topic';

  const dateFmt = new Intl.DateTimeFormat('zh-TW', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long'
  });

  // ==========================================================
  // Small utilities
  // ==========================================================
  function localDate(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function timeText(date = new Date()) {
    return [date.getHours(), date.getMinutes(), date.getSeconds()]
      .map(part => String(part).padStart(2, '0'))
      .join(':');
  }

  function nowTime() {
    return timeText();
  }

  function isTodoTopic(topic) {
    return typeof topic === 'string' && topic.toLocaleLowerCase() === TODO_TOPIC.toLocaleLowerCase();
  }

  function isTodoRecord(record) {
    return isTodoTopic(record.topic);
  }

  function generateId(prefix = 'snap') {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove('show'), 3000);
  }

  // True only after settings.json and snaps.json were loaded successfully.
  function isLinked() {
    return Boolean(directoryHandle && settingsHandle && snapsHandle && linkedSnapshots);
  }

  function setStatus(ok, message, showReconnect = !ok) {
    $('statusDot').classList.toggle('ok', ok);
    $('statusText').textContent = message;
    $('connectionDetail').textContent = message;
    $('sidebarReconnect').hidden = !showReconnect;
  }

  // ==========================================================
  // IndexedDB: remember the chosen directory handle
  // ==========================================================
  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function saveHandle(handle) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(handle, HANDLE_KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getHandle() {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const request = database.transaction(STORE).objectStore(STORE).get(HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  // ==========================================================
  // Data validation and normalization
  // ==========================================================
  function validateSettings(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 3) {
      throw Error('settings.json 格式錯誤：版本必須為 3');
    }
    if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      throw Error('settings.json 缺少 settings 物件');
    }

    for (const key of ['topics', 'tags']) {
      const list = data.settings[key];
      if (!Array.isArray(list) || !list.every(item => typeof item === 'string' && item.trim())) {
        throw Error(`settings.json：settings.${key} 必須是字串陣列`);
      }
    }

    for (const [list, label] of [[data.settings.topics, 'Topic'], [data.settings.tags, 'Tag']]) {
      const seen = new Set();
      for (const item of list) {
        const lowered = item.toLocaleLowerCase();
        if (seen.has(lowered)) throw Error(`settings.json：${label} 不可重複`);
        seen.add(lowered);
      }
    }

    // Legacy field: only the "Todo" Topic may be Todo type, so todoTopics may only contain it.
    const todoList = data.settings.todoTopics;
    if (todoList !== undefined) {
      if (!Array.isArray(todoList)
          || !todoList.every(item => typeof item === 'string' && isTodoTopic(item) && data.settings.topics.includes(item))
          || new Set(todoList).size !== todoList.length) {
        throw Error(`settings.json：只有名為「${TODO_TOPIC}」的 Topic 可以是 Todo 類型，settings.todoTopics 不可包含其他項目`);
      }
    }
    return true;
  }

  // True when "YYYY-MM-DD" does not describe a real calendar date (e.g. 2026-02-30).
  function isInvalidCalendarDate(dateText) {
    const [year, month, day] = dateText.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() !== year
      || parsed.getUTCMonth() !== month - 1
      || parsed.getUTCDate() !== day;
  }

  function isInvalidTimestamp(value) {
    return typeof value !== 'string' || Number.isNaN(Date.parse(value));
  }

  function validateSnaps(data, settings) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 3) {
      throw Error('snaps.json 格式錯誤：版本必須為 3');
    }
    if (!Array.isArray(data.records) || !Array.isArray(data.todos)) {
      throw Error('snaps.json 必須包含 records 與 todos 陣列');
    }

    const topicSet = new Set(settings.topics);
    const tagSet = new Set(settings.tags);
    const ids = new Set();

    for (let i = 0; i < data.records.length; i++) {
      const record = data.records[i];
      const path = `records[${i}]`;

      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw Error(`${path} 必須是物件`);
      }
      if (typeof record.id !== 'string' || !record.id.trim() || ids.has(record.id)) {
        throw Error(`${path}.id 無效或重複`);
      }
      ids.add(record.id);

      if (typeof record.date !== 'string'
          || !/^\d{4}-\d{2}-\d{2}$/.test(record.date)
          || isInvalidCalendarDate(record.date)) {
        throw Error(`${path}.date 無效`);
      }
      if (typeof record.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(record.time)) {
        throw Error(`${path}.time 無效`);
      }
      if (typeof record.content !== 'string') {
        throw Error(`${path}.content 必須是字串`);
      }
      if (record.topic !== null && record.topic !== undefined && !topicSet.has(record.topic)) {
        throw Error(`${path}.topic 不存在於 settings.json`);
      }
      if (!Array.isArray(record.tags)
          || !record.tags.every(tag => typeof tag === 'string' && tagSet.has(tag))
          || new Set(record.tags).size !== record.tags.length) {
        throw Error(`${path}.tags 包含無效或重複 Tag`);
      }
      for (const key of ['createdAt', 'updatedAt']) {
        if (record[key] !== undefined && isInvalidTimestamp(record[key])) {
          throw Error(`${path}.${key} 無效`);
        }
      }
      if (record.completedAt !== null && record.completedAt !== undefined && isInvalidTimestamp(record.completedAt)) {
        throw Error(`${path}.completedAt 無效`);
      }
    }

    for (let i = 0; i < data.todos.length; i++) {
      const todo = data.todos[i];
      const path = `todos[${i}]`;

      if (!todo || typeof todo !== 'object' || Array.isArray(todo)) {
        throw Error(`${path} 必須是物件`);
      }
      if (typeof todo.id !== 'string' || !todo.id.trim() || ids.has(todo.id)) {
        throw Error(`${path}.id 無效或重複`);
      }
      ids.add(todo.id);

      if (typeof todo.content !== 'string' || !todo.content.trim()) {
        throw Error(`${path}.content 不可為空`);
      }
      if (!Array.isArray(todo.tags)
          || !todo.tags.every(tag => typeof tag === 'string' && tagSet.has(tag))
          || new Set(todo.tags).size !== todo.tags.length) {
        throw Error(`${path}.tags 包含無效或重複 Tag`);
      }
      if (!['pending', 'completed'].includes(todo.status)) {
        throw Error(`${path}.status 無效`);
      }
      for (const key of ['createdAt', 'updatedAt']) {
        if (isInvalidTimestamp(todo[key])) throw Error(`${path}.${key} 無效`);
      }
      if (todo.completedAt !== null && todo.completedAt !== undefined && isInvalidTimestamp(todo.completedAt)) {
        throw Error(`${path}.completedAt 無效`);
      }
      if (todo.status === 'completed' && !todo.completedAt) {
        throw Error(`${path}.completedAt 缺少完成時間`);
      }
      if (todo.status === 'pending' && todo.completedAt) {
        throw Error(`${path}.pending 不應保留 completedAt`);
      }
    }
    return true;
  }

  function normalizeSettings(data) {
    validateSettings(data);
    return {
      topics: [...data.settings.topics],
      tags: [...data.settings.tags]
    };
  }

  function normalizeSnaps(data, settings) {
    validateSnaps(data, settings);
    const now = new Date().toISOString();
    return {
      records: data.records.map(record => ({
        ...record,
        topic: record.topic ?? null,
        tags: [...record.tags],
        createdAt: record.createdAt || now,
        updatedAt: record.updatedAt || record.createdAt || now,
        completedAt: record.completedAt || null
      })),
      todos: data.todos.map(todo => ({
        ...todo,
        tags: [...todo.tags],
        completedAt: todo.completedAt || null
      }))
    };
  }

  // ==========================================================
  // JSON payloads and state cloning
  // ==========================================================
  function settingsPayload(state = { topics, tags }) {
    return {
      version: 3,
      settings: { topics: state.topics, tags: state.tags }
    };
  }

  // Todos live in Snap records now; snaps.json keeps an empty `todos` array for format v3 compatibility.
  function snapsPayload(state = { records }) {
    return { version: 3, records: state.records, todos: [] };
  }

  function backupPayload(state = { records, topics, tags }) {
    return {
      version: 3,
      settings: { topics: state.topics, tags: state.tags },
      records: state.records,
      todos: []
    };
  }

  function cloneState() {
    return {
      records: records.map(record => ({ ...record, tags: [...(record.tags || [])] })),
      topics: [...topics],
      tags: [...tags]
    };
  }

  function applyState(next) {
    records = next.records;
    topics = next.topics;
    tags = next.tags;
    render();
  }

  // Convert legacy standalone todos into Snap records under the Todo Topic.
  function migrateLegacyTodos(state, legacyTodos) {
    const next = {
      records: state.records,
      topics: [...state.topics],
      tags: [...state.tags]
    };
    if (!legacyTodos.length) return next;

    let topicName = next.topics.find(isTodoTopic);
    if (!topicName) {
      topicName = TODO_TOPIC;
      next.topics.push(topicName);
    }

    next.records = [
      ...state.records,
      ...legacyTodos.map(todo => {
        const created = new Date(todo.createdAt);
        return {
          id: todo.id,
          date: localDate(created),
          time: timeText(created),
          content: todo.content,
          topic: topicName,
          tags: [...todo.tags],
          createdAt: todo.createdAt,
          updatedAt: todo.updatedAt,
          completedAt: todo.status === 'completed' ? (todo.completedAt || todo.updatedAt) : null
        };
      })
    ];
    return next;
  }

  // ==========================================================
  // File access: read, write, link a data folder
  // ==========================================================
  async function readFileSnapshot(fileHandle, label) {
    const file = await fileHandle.getFile();
    const raw = await file.text();
    if (!raw.trim()) {
      throw Error(`${label} 是空白檔案，為避免誤判為空資料，已停止載入`);
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw Error(`${label} JSON 解析失敗，檔案未載入且不會被修改`);
    }
    return { raw, parsed, lastModified: file.lastModified, size: file.size };
  }

  async function writeFile(fileHandle, content) {
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(content);
      await writable.close();
    } catch (error) {
      try {
        await writable.abort();
      } catch {}
      throw error;
    }
  }

  // Create settings.json and snaps.json; remove both again if writing fails.
  async function createV3Files(handle, settingsRaw, snapsRaw) {
    const settingsFile = await handle.getFileHandle('settings.json', { create: true });
    const snapsFile = await handle.getFileHandle('snaps.json', { create: true });
    try {
      await writeFile(settingsFile, settingsRaw);
      await writeFile(snapsFile, snapsRaw);
    } catch (error) {
      try {
        await handle.removeEntry('settings.json');
      } catch {}
      try {
        await handle.removeEntry('snaps.json');
      } catch {}
      throw Error('建立 v3 檔案失敗，已嘗試移除本次建立的檔案。' + error.message);
    }
    return { settingsFile, snapsFile };
  }

  async function getOptionalFileHandle(handle, name) {
    try {
      return await handle.getFileHandle(name);
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      return null;
    }
  }

  async function activateDirectory(handle) {
    let permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted') {
      permission = await handle.requestPermission({ mode: 'readwrite' });
    }
    if (permission !== 'granted') {
      throw Error('未取得資料夾讀寫權限，沒有載入或修改資料');
    }

    let settingsFile = await getOptionalFileHandle(handle, 'settings.json');
    let snapsFile = await getOptionalFileHandle(handle, 'snaps.json');

    if (!settingsFile && !snapsFile) {
      const legacyFile = await getOptionalFileHandle(handle, 'daily-snap.json');

      if (legacyFile) {
        // v2 -> v3 migration; the original daily-snap.json is left untouched.
        const legacySnapshot = await readFileSnapshot(legacyFile, 'daily-snap.json');
        const legacy = legacySnapshot.parsed;
        if (!legacy || legacy.version !== 2 || !legacy.settings || !Array.isArray(legacy.records)) {
          throw Error('找到 daily-snap.json，但不是可匯入的 v2 格式；原檔未修改');
        }

        const settingsJson = {
          version: 3,
          settings: { topics: legacy.settings.topics, tags: legacy.settings.tags }
        };
        const snapsJson = { version: 3, records: legacy.records, todos: [] };
        validateSettings(settingsJson);
        validateSnaps(snapsJson, settingsJson.settings);

        if (!confirm(`找到舊版 daily-snap.json（${legacy.records.length} 筆 Snap）。是否建立 settings.json 與 snaps.json？原始 daily-snap.json 會保留不變。`)) {
          throw Error('已取消 v2 資料轉換');
        }
        ({ settingsFile, snapsFile } = await createV3Files(
          handle,
          JSON.stringify(settingsJson, null, 2),
          JSON.stringify(snapsJson, null, 2)
        ));
      } else {
        if (!confirm('此資料夾沒有 settings.json 或 snaps.json。是否建立新的 Daily Snap 資料？')) {
          throw Error('已取消建立資料');
        }
        ({ settingsFile, snapsFile } = await createV3Files(
          handle,
          JSON.stringify(settingsPayload({ topics: [...DEFAULT_TOPICS], tags: [] }), null, 2),
          JSON.stringify({ version: 3, records: [], todos: [] }, null, 2)
        ));
      }
    } else if (!settingsFile || !snapsFile) {
      throw Error(`資料完整性錯誤：${!settingsFile ? '缺少 settings.json' : '缺少 snaps.json'}。不會自動建立缺失檔案，也不允許寫入。`);
    }

    const settingsSnapshot = await readFileSnapshot(settingsFile, 'settings.json');
    const snapsSnapshot = await readFileSnapshot(snapsFile, 'snaps.json');
    const settingsData = normalizeSettings(settingsSnapshot.parsed);
    const snapsData = normalizeSnaps(snapsSnapshot.parsed, settingsData);

    // Legacy standalone todos are folded into Snap records (one-time migration).
    const hasLegacyTodos = snapsData.todos.length > 0;
    if (hasLegacyTodos && !confirm(`找到 ${snapsData.todos.length} 筆舊版獨立 Todo。是否轉成 Topic「${TODO_TOPIC}」的 Snap 並寫回 settings.json 與 snaps.json？`)) {
      throw Error('已取消 Todo 資料轉換');
    }
    const loaded = migrateLegacyTodos(
      { records: snapsData.records, topics: settingsData.topics, tags: settingsData.tags },
      snapsData.todos
    );

    await saveHandle(handle);
    directoryHandle = handle;
    settingsHandle = settingsFile;
    snapsHandle = snapsFile;
    linkedSnapshots = { settings: settingsSnapshot, snaps: snapsSnapshot };

    if (hasLegacyTodos) {
      try {
        await writeState(loaded);
      } catch (error) {
        directoryHandle = null;
        settingsHandle = null;
        snapsHandle = null;
        linkedSnapshots = null;
        throw error;
      }
    }

    topics = loaded.topics;
    tags = loaded.tags;
    records = loaded.records;
    setStatus(true, '已連結資料夾：' + handle.name, false);
    render();
    showToast(hasLegacyTodos ? '已將舊 Todo 轉成 Snap' : 'Daily Snap v3.0 資料夾已載入');
  }

  async function writeState(next) {
    if (!directoryHandle || !settingsHandle || !snapsHandle || !linkedSnapshots) {
      throw Error('尚未成功載入 Daily Snap 資料夾，禁止寫入。請重新連結資料夾。');
    }

    const settingsJson = settingsPayload(next);
    const snapsJson = snapsPayload(next);
    validateSettings(settingsJson);
    validateSnaps(snapsJson, settingsJson.settings);

    const permission = await directoryHandle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted') {
      setStatus(false, '資料夾權限已失效，請重新授權');
      throw Error('資料夾權限已失效，請重新授權');
    }

    // Refuse to overwrite if the files changed outside this app.
    const currentSettings = await readFileSnapshot(settingsHandle, 'settings.json');
    const currentSnaps = await readFileSnapshot(snapsHandle, 'snaps.json');
    if (currentSettings.raw !== linkedSnapshots.settings.raw || currentSnaps.raw !== linkedSnapshots.snaps.raw) {
      setStatus(false, 'JSON 已被外部修改，請重新連結並載入最新內容');
      throw Error('settings.json 或 snaps.json 在連結後已被外部修改。為避免覆蓋資料，已停止寫入。');
    }

    const settingsRaw = JSON.stringify(settingsJson, null, 2);
    const snapsRaw = JSON.stringify(snapsJson, null, 2);
    try {
      await writeFile(settingsHandle, settingsRaw);
      try {
        await writeFile(snapsHandle, snapsRaw);
      } catch (error) {
        // Roll settings.json back so both files stay consistent.
        try {
          await writeFile(settingsHandle, currentSettings.raw);
        } catch (rollbackError) {
          setStatus(false, '寫入失敗且 settings.json 回復失敗，請立即檢查資料');
          throw Error('snaps.json 寫入失敗，且 settings.json 回復失敗：' + rollbackError.message);
        }
        throw error;
      }
    } catch (error) {
      throw Error('資料寫入失敗：' + error.message);
    }

    linkedSnapshots = { settings: { raw: settingsRaw }, snaps: { raw: snapsRaw } };
    setStatus(true, '已連結資料夾：' + directoryHandle.name, false);
  }

  async function commitState(next) {
    await writeState(next);
    applyState(next);
  }

  async function chooseFile() {
    if (!('showDirectoryPicker' in window)) {
      showToast('此瀏覽器不支援資料夾存取，請使用最新版 Chrome 或 Edge');
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await activateDirectory(handle);
    } catch (error) {
      if (error.name !== 'AbortError') showToast('資料夾連線失敗：' + error.message);
    }
  }

  async function reconnect() {
    try {
      let handle = await getHandle();
      if (!handle) {
        if (!('showDirectoryPicker' in window)) {
          throw Error('此瀏覽器不支援資料夾存取，請使用最新版 Chrome 或 Edge');
        }
        handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      }
      await activateDirectory(handle);
    } catch (error) {
      if (error.name === 'AbortError') return;
      directoryHandle = null;
      settingsHandle = null;
      snapsHandle = null;
      linkedSnapshots = null;
      renderManageLists();
      setStatus(false, '資料夾連線失敗：' + error.message);
      showToast(error.message);
    }
  }

  // ==========================================================
  // Tag pickers (multi-select dropdowns)
  // ==========================================================
  function selectedNewTags() {
    return [...$('newTagMenu').querySelectorAll('input:checked')].map(input => input.value);
  }

  function addTagMenu(prefix, selected = []) {
    const menu = $(prefix + 'TagMenu');
    menu.innerHTML = tags.length
      ? tags.map(tag => `<label class="tag-option"><input type="checkbox" value="${escapeHtml(tag)}" ${selected.includes(tag) ? 'checked' : ''}><span>${escapeHtml(tag)}</span></label>`).join('')
      : '<div class="muted" style="padding:10px">尚未建立 Tag，請至 Settings 新增。</div>';
    menu.querySelectorAll('input').forEach(input => {
      input.addEventListener('change', () => updateTagSummary(prefix));
    });
  }

  function updateTagSummary(prefix) {
    const chosen = [...$(prefix + 'TagMenu').querySelectorAll('input:checked')].map(input => input.value);
    const summary = $(prefix + 'TagSummary');
    summary.classList.toggle('placeholder', !chosen.length);
    summary.textContent = chosen.length ? chosen.join('、') : '選擇 Tags（可複選）';
  }

  function renderHistoryTagMenu() {
    const menu = $('historyTagMenu');
    const chosen = historySelectedTags();
    menu.innerHTML = tags.length
      ? tags.map(tag => `<label class="tag-option"><input type="checkbox" value="${escapeHtml(tag)}" ${chosen.includes(tag) ? 'checked' : ''}><span>${escapeHtml(tag)}</span></label>`).join('')
      : '<div class="muted" style="padding:10px">尚未建立 Tag。</div>';
    menu.querySelectorAll('input').forEach(input => {
      input.addEventListener('change', () => {
        updateHistoryTagSummary();
        refreshHistory();
      });
    });
    updateHistoryTagSummary();
  }

  function historySelectedTags() {
    return [...$('historyTagMenu').querySelectorAll('input:checked')].map(input => input.value);
  }

  function updateHistoryTagSummary() {
    const chosen = historySelectedTags();
    const summary = $('historyTagSummary');
    summary.classList.toggle('placeholder', !chosen.length);
    summary.textContent = chosen.length ? chosen.join('、') : '所有 Tags';
  }

  // The History tag menu is moved to <body> while open so the scrollable
  // filter row cannot clip it; closing puts it back into its picker.
  function closeHistoryTagMenu() {
    const menu = $('historyTagMenu');
    const picker = $('historyTagPicker');
    menu.classList.remove('open');
    menu.removeAttribute('data-portal');
    menu.style.position = '';
    menu.style.left = '';
    menu.style.top = '';
    menu.style.width = '';
    menu.style.right = '';
    menu.style.zIndex = '';
    menu.style.maxHeight = '';
    if (menu.parentElement !== picker) picker.appendChild(menu);
  }

  function openHistoryTagMenu() {
    const trigger = $('historyTagTrigger');
    const menu = $('historyTagMenu');
    const rect = trigger.getBoundingClientRect();
    document.body.appendChild(menu);
    menu.dataset.portal = 'true';
    menu.style.position = 'fixed';
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)) + 'px';
    menu.style.top = Math.min(rect.bottom + 6, window.innerHeight - 260) + 'px';
    menu.style.width = Math.max(rect.width, 220) + 'px';
    menu.style.right = 'auto';
    menu.style.zIndex = '10000';
    menu.style.maxHeight = Math.max(120, window.innerHeight - rect.bottom - 16) + 'px';
    menu.classList.add('open');
  }

  function setupTagPicker(prefix) {
    $(prefix + 'TagTrigger').onclick = event => {
      event.stopPropagation();
      $(prefix + 'TagMenu').classList.toggle('open');
    };
    $(prefix + 'TagMenu').onclick = event => event.stopPropagation();
  }

  // ==========================================================
  // Dashboard Todo block (Snaps whose Topic is a Todo-type Topic)
  // ==========================================================
  const todoFolded = { pending: false, completed: true };

  function applyTodoFold() {
    const parts = [
      ['pending', $('todoPendingToggle'), $('todoBlockPending')],
      ['completed', $('todoBlockCompletedHead'), $('todoBlockCompleted')]
    ];
    for (const [key, toggle, list] of parts) {
      toggle.setAttribute('aria-expanded', String(!todoFolded[key]));
      toggle.classList.toggle('folded', todoFolded[key]);
      list.hidden = todoFolded[key];
    }
  }

  function renderTodoBlock() {
    const items = records.filter(isTodoRecord);
    const pending = sorted(items.filter(record => !record.completedAt));
    const completed = items
      .filter(record => record.completedAt)
      .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));

    $('todoBlockCount').textContent = String(pending.length);

    if (!topics.some(isTodoTopic)) {
      $('todoBlockPending').innerHTML = `<div class="todo-empty">尚未建立 Todo Topic。請至 Settings 的 Topic Management 新增名為「${TODO_TOPIC}」的 Topic。</div>`;
      $('todoBlockCompletedHead').hidden = true;
      $('todoBlockCompleted').innerHTML = '';
      applyTodoFold();
      return;
    }

    $('todoBlockPending').innerHTML = pending.length
      ? pending.map(todoBlockItemHtml).join('')
      : '<div class="todo-empty">沒有未完成的 Todo。選擇 Todo Topic 新增 Snap 即可加入。</div>';

    $('todoBlockCompletedHead').hidden = !completed.length;
    $('todoBlockCompletedCount').textContent = completed.length;
    $('todoBlockCompleted').innerHTML = completed.map(todoBlockItemHtml).join('');
    applyTodoFold();
  }

  function todoBlockItemHtml(record) {
    const done = Boolean(record.completedAt);
    const topicHtml = `<span class="chip">${escapeHtml(record.topic)}</span>`;
    const tagsHtml = (record.tags || []).map(tag => `<span class="chip tag">${escapeHtml(tag)}</span>`).join('');
    const createdText = `${(record.date || '').replaceAll('-', '/')} ${(record.time || '').slice(0, 5)}`;
    const completedHtml = done
      ? `<span>完成：${escapeHtml(localDate(new Date(record.completedAt)).replaceAll('-', '/'))}</span>`
      : '';

    return `<article class="todo-item${done ? ' completed' : ''}">`
      + `<input type="checkbox" data-snap-done="${escapeHtml(record.id)}" ${done ? 'checked' : ''} aria-label="${done ? '恢復為未完成' : '標記完成'}">`
      + '<div class="todo-main">'
      + `<div class="todo-content">${renderRichContent(record.content)}</div>`
      + '<div class="todo-meta">'
      + `<span>建立：${escapeHtml(createdText)}</span>`
      + completedHtml
      + `<span class="todo-tags">${topicHtml}${tagsHtml}</span>`
      + '</div>'
      + '</div>'
      + '<div class="todo-actions">'
      + `<button class="icon-btn" data-edit="${escapeHtml(record.id)}" title="編輯" aria-label="編輯">✎</button>`
      + `<button class="icon-btn" data-delete="${escapeHtml(record.id)}" title="刪除" aria-label="刪除">×</button>`
      + '</div>'
      + '</article>';
  }

  async function toggleSnapDone(recordId, done) {
    const next = cloneState();
    const record = next.records.find(item => item.id === recordId);
    if (!record || !isTodoTopic(record.topic)) {
      render();
      return;
    }

    const stamp = new Date().toISOString();
    record.completedAt = done ? stamp : null;
    record.updatedAt = stamp;

    try {
      await commitState(next);
    } catch (error) {
      showToast('狀態更新失敗：' + error.message);
      render(); // restore the checkbox to the persisted state
    }
  }

  // Clicking anywhere closes open tag menus.
  document.addEventListener('click', () => {
    document.querySelectorAll('.tag-menu.open').forEach(menu => menu.classList.remove('open'));
    closeHistoryTagMenu();
  });

  function refreshSelectors() {
    const options = topics
      .map(topic => `<option value="${escapeHtml(topic)}">${escapeHtml(topic)}</option>`)
      .join('');

    ['newTopic', 'editTopic'].forEach(selectId => {
      const select = $(selectId);
      const previousValue = select.value;
      select.innerHTML = '<option value="">不分類</option>' + options;
      if (topics.includes(previousValue)) select.value = previousValue;
    });

    const topicFilter = $('topicFilter');
    const previousFilter = topicFilter.value;
    topicFilter.innerHTML = '<option value="">所有 Topic</option>' + options;
    if (topics.includes(previousFilter)) topicFilter.value = previousFilter;

    renderHistoryTagMenu();
    addTagMenu('new');
    addTagMenu('edit', editTags);
    updateTagSummary('new');
    updateTagSummary('edit');
  }

  // ==========================================================
  // HTML escaping and rich-text handling
  // ==========================================================
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[char]));
  }

  // Rich Snap content is stored with this prefix; older plain-text content has none.
  const RICH_PREFIX = '<!--daily-snap-rich-v1-->';
  const RICH_TAGS = new Set(['B', 'STRONG', 'U', 'I', 'EM', 'S', 'DEL', 'STRIKE', 'BR', 'DIV', 'P']);

  // Keep only whitelisted formatting tags; everything else is flattened to escaped text.
  function sanitizeRichHtml(input) {
    const doc = new DOMParser().parseFromString(String(input || ''), 'text/html');

    function clean(node) {
      let out = '';
      for (const child of [...node.childNodes]) {
        if (child.nodeType === Node.TEXT_NODE) {
          out += escapeHtml(child.nodeValue || '');
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;

        const tag = child.tagName;
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH'].includes(tag)) continue;

        const inner = clean(child);
        if (RICH_TAGS.has(tag)) {
          if (tag === 'BR') out += '<br>';
          else out += `<${tag.toLowerCase()}>${inner}</${tag.toLowerCase()}>`;
        } else {
          out += inner;
        }
      }
      return out;
    }

    return clean(doc.body);
  }

  function editorHtml(editorId) {
    return RICH_PREFIX + sanitizeRichHtml($(editorId).innerHTML);
  }

  function plainTextContent(content) {
    const raw = String(content || '');
    const safe = raw.startsWith(RICH_PREFIX) ? sanitizeRichHtml(raw.slice(RICH_PREFIX.length)) : raw;
    const doc = new DOMParser().parseFromString(safe, 'text/html');
    return doc.body.textContent || '';
  }

  function editorHasText(editorId) {
    return ($(editorId).innerText || '').replace(/\u00a0/g, ' ').trim().length > 0;
  }

  function setEditorHtml(editorId, content) {
    const raw = String(content || '');
    $(editorId).innerHTML = raw.startsWith(RICH_PREFIX)
      ? sanitizeRichHtml(raw.slice(RICH_PREFIX.length))
      : escapeHtml(raw).replace(/\r?\n/g, '<br>');
  }

  function setupRichEditors() {
    document.querySelectorAll('.rich-toolbar').forEach(toolbar => {
      const target = toolbar.dataset.editor;
      toolbar.addEventListener('mousedown', event => {
        const button = event.target.closest('button[data-command]');
        if (!button) return;
        event.preventDefault();
        $(target).focus();
        document.execCommand(button.dataset.command, false, null);
      });
    });

    // Paste as plain text only.
    ['newContent', 'editContent'].forEach(editorId => {
      $(editorId).addEventListener('paste', event => {
        event.preventDefault();
        const text = (event.clipboardData || window.clipboardData).getData('text/plain');
        document.execCommand('insertText', false, text);
      });
    });
  }

  function renderRichContent(content) {
    const raw = String(content || '');
    return raw.startsWith(RICH_PREFIX)
      ? sanitizeRichHtml(raw.slice(RICH_PREFIX.length))
      : escapeHtml(raw).replace(/\r?\n/g, '<br>');
  }

  // ==========================================================
  // Snap list rendering
  // ==========================================================
  function snapHtml(record, showDate = false) {
    const topicHtml = record.topic ? `<span class="chip">${escapeHtml(record.topic)}</span>` : '';
    const tagHtml = (record.tags || []).map(tag => `<span class="chip tag">${escapeHtml(tag)}</span>`).join('');
    const stateHtml = isTodoRecord(record)
      ? `<span class="chip todo-state${record.completedAt ? ' done' : ''}">${record.completedAt ? '☑ 已完成' : '☐ 待辦'}</span>`
      : '';
    const timeLabel = escapeHtml((record.time || '').slice(0, 5));
    const dateTime = showDate
      ? `${escapeHtml((record.date || '').replaceAll('-', '/'))}<br>${timeLabel}`
      : timeLabel;

    return `<article class="panel snap${showDate ? ' history-snap' : ''}">`
      + `<div class="snap-time">${dateTime}</div>`
      + '<div>'
      + `<div class="snap-content">${renderRichContent(record.content)}</div>`
      + (topicHtml || tagHtml || stateHtml ? `<div class="meta-tags">${topicHtml}${stateHtml}${tagHtml}</div>` : '')
      + '</div>'
      + '<div class="snap-actions">'
      + `<button class="icon-btn" data-edit="${escapeHtml(record.id)}" title="編輯" aria-label="編輯">✎</button>`
      + `<button class="icon-btn" data-delete="${escapeHtml(record.id)}" title="刪除" aria-label="刪除">×</button>`
      + '</div>'
      + '</article>';
  }

  function sorted(list) {
    return [...list].sort((a, b) => {
      const dateOrder = (a.date || '').localeCompare(b.date || '');
      return dateOrder || ((a.time || '').localeCompare(b.time || ''));
    });
  }

  function render() {
    const today = localDate();
    $('todayLabel').textContent = dateFmt.format(new Date());

    // Todo-type Snaps are shown in the Todo block instead of Today's Activity.
    const todays = sorted(records.filter(record => record.date === today && !isTodoRecord(record)));
    $('todayCount').textContent = `${todays.length} records`;
    $('todayList').innerHTML = todays.length
      ? todays.map(record => snapHtml(record)).join('')
      : '<div class="panel empty">今天還沒有紀錄。寫下第一筆 Snap 吧。</div>';

    refreshSelectors();
    renderManageLists();
    renderCalendar();
    renderHistory();
    renderTodoBlock();
  }

  // ==========================================================
  // History: calendar, filtered list, weekly statistics
  // ==========================================================
  // The calendar week starts on Sunday.
  function renderCalendar() {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const leadingDays = firstOfMonth.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    $('monthTitle').textContent = new Intl.DateTimeFormat('zh-TW', { year: 'numeric', month: 'long' }).format(firstOfMonth);

    const { matches, hasFilter } = historyFilter();
    const datesWithRecords = new Set(
      (hasFilter ? records.filter(matches) : records).map(record => record.date)
    );
    const weekSpan = pickedWeek ? weekRange(pickedWeek) : null;
    let cells = '<div class="calendar-cell weekday week-head">Week</div>'
      + ['日', '一', '二', '三', '四', '五', '六']
        .map(name => `<div class="calendar-cell weekday">${name}</div>`)
        .join('');

    for (let i = 0; i < 42; i++) {
      const dayNumber = i - leadingDays + 1;
      let date;
      let label;
      let className = 'calendar-cell';

      if (dayNumber < 1) {
        const previousMonthDay = new Date(year, month, 0).getDate() + dayNumber;
        date = localDate(new Date(year, month - 1, previousMonthDay));
        label = previousMonthDay;
        className += ' other';
      } else if (dayNumber > daysInMonth) {
        date = localDate(new Date(year, month + 1, dayNumber - daysInMonth));
        label = dayNumber - daysInMonth;
        className += ' other';
      } else {
        date = localDate(new Date(year, month, dayNumber));
        label = dayNumber;
      }

      if (i % 7 === 0) {
        // First cell of each row: the Week button (row's Sunday as its value).
        const active = pickedWeek === date ? ' active' : '';
        cells += `<button class="calendar-cell week-btn${active}" data-week="${date}" title="顯示這一週">${weekKey(date).split('-')[1]}</button>`;
      }

      if (weekSpan) {
        if (date >= weekSpan.start && date <= weekSpan.end) className += ' in-week';
      } else if (date === (hasFilter ? pickedDate : selectedDate)) {
        className += ' selected';
      }
      if (datesWithRecords.has(date)) className += ' has-record';
      cells += `<button class="${className}" data-date="${date}">${label}</button>`;
    }

    $('calendarGrid').innerHTML = cells;
  }

  // Sunday-to-Saturday range (YYYY-MM-DD) for the week starting on the given Sunday.
  function weekRange(sundayText) {
    const [year, month, day] = sundayText.split('-').map(Number);
    return { start: sundayText, end: localDate(new Date(year, month - 1, day + 6)) };
  }

  // Current History filter state: a record predicate plus whether any filter is active.
  function historyFilter() {
    const query = $('searchInput').value.trim().toLowerCase();
    const from = $('fromDate').value;
    const to = $('toDate').value;
    const topic = $('topicFilter').value;
    const selectedTags = historySelectedTags();

    return {
      hasFilter: Boolean(query || from || to || topic || selectedTags.length),
      matches: record =>
        (!query || plainTextContent(record.content).toLowerCase().includes(query))
        && (!from || record.date >= from)
        && (!to || record.date <= to)
        && (!topic || record.topic === topic)
        && (!selectedTags.length || selectedTags.some(tag => (record.tags || []).includes(tag)))
    };
  }

  function refreshHistory() {
    renderCalendar();
    renderHistory();
  }

  function renderHistory() {
    const { matches, hasFilter } = historyFilter();
    let list = sorted(records.filter(matches));

    // A picked week narrows the results (together with any filters). Otherwise,
    // with no filter active, show only the day selected in the calendar;
    // with filters active, a picked day further narrows the results.
    const weekSpan = pickedWeek ? weekRange(pickedWeek) : null;
    if (weekSpan) list = list.filter(record => record.date >= weekSpan.start && record.date <= weekSpan.end);
    else if (!hasFilter) list = list.filter(record => record.date === selectedDate);
    else if (pickedDate) list = list.filter(record => record.date === pickedDate);

    $('selectedDateTitle').textContent = weekSpan
      ? `Week（${weekSpan.start} ~ ${weekSpan.end}）`
      : hasFilter
        ? (pickedDate ? `搜尋結果（${pickedDate}）` : '搜尋結果')
        : selectedDate;
    $('historyCount').textContent = `${list.length} records`;
    $('historyList').innerHTML = list.length
      ? list.map(record => snapHtml(record, true)).join('')
      : '<div class="empty">沒有符合條件的紀錄。</div>';

    renderWeeklyStats();
  }

  // Week key such as "2026-W52". Weeks run Sunday to Saturday: shifting the
  // date forward one day lets the ISO 8601 week calculation (Monday-based)
  // treat Sunday as the first day of the week.
  function weekKey(dateText) {
    const [year, month, day] = dateText.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + 1));
    const weekday = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - weekday);

    const weekYear = date.getUTCFullYear();
    const yearStart = new Date(Date.UTC(weekYear, 0, 1));
    const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
    return `${weekYear}-W${String(week).padStart(2, '0')}`;
  }

  function renderWeeklyStats() {
    const from = $('fromDate').value;
    const to = $('toDate').value;
    const source = records.filter(record => (!from || record.date >= from) && (!to || record.date <= to));
    const names = statsType === 'topic' ? topics : tags;
    const weeks = [...new Set(source.map(record => weekKey(record.date)))].sort();

    // counts[week][name] = number of records
    const counts = {};
    for (const week of weeks) {
      counts[week] = {};
      for (const name of names) counts[week][name] = 0;
    }
    for (const record of source) {
      const week = weekKey(record.date);
      if (statsType === 'topic') {
        if (record.topic && counts[week] && Object.prototype.hasOwnProperty.call(counts[week], record.topic)) {
          counts[week][record.topic]++;
        }
      } else {
        for (const tag of (record.tags || [])) {
          if (counts[week] && Object.prototype.hasOwnProperty.call(counts[week], tag)) {
            counts[week][tag]++;
          }
        }
      }
    }

    const activeNames = names.filter(name => weeks.some(week => counts[week][name] > 0));
    const chart = $('statsChart');
    const legend = $('statsLegend');
    if (!weeks.length || !activeNames.length) {
      chart.innerHTML = '<div class="stats-empty">此日期範圍內沒有可統計的 ' + (statsType === 'topic' ? 'Topic' : 'Tag') + ' 紀錄。</div>';
      legend.innerHTML = '';
      return;
    }

    const colors = ['#4263eb', '#0f9d8a', '#e08b36', '#9b59b6', '#d65375', '#6585a5', '#8a9b36', '#b47750', '#4c9fcb', '#7d8494'];
    const weekTotal = week => activeNames.reduce((sum, name) => sum + counts[week][name], 0);
    const max = Math.max(1, ...weeks.map(weekTotal));
    const tick = Math.max(1, Math.ceil(max / 4));
    const yMax = tick * 4;

    const left = 48;
    const right = 18;
    const top = 18;
    const bottom = 48;
    const barWidth = 34;
    const gap = 42;
    const width = Math.max(620, left + right + weeks.length * (barWidth + gap));
    const height = 290;
    const plotHeight = height - top - bottom;

    let svg = `<svg class="stats-chart" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="每週${statsType === 'topic' ? 'Topic' : 'Tag'}數量堆疊長條圖">`;

    // Horizontal grid lines with y-axis labels
    for (let i = 0; i <= 4; i++) {
      const value = yMax - i * tick;
      const y = top + i * plotHeight / 4;
      svg += `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`
        + `<text x="${left - 9}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--muted)">${value}</text>`;
    }

    // One stacked bar per week
    weeks.forEach((week, weekIndex) => {
      const x = left + weekIndex * (barWidth + gap) + (gap / 2);
      const total = weekTotal(week);
      let y = top + plotHeight;

      activeNames.forEach((name, nameIndex) => {
        const value = counts[week][name];
        if (!value) return;
        const barHeight = value / yMax * plotHeight;
        y -= barHeight;
        svg += `<rect x="${x}" y="${y}" width="${barWidth}" height="${Math.max(barHeight, 1)}" rx="2" fill="${colors[nameIndex % colors.length]}"><title>${week} · ${escapeHtml(name)}: ${value}</title></rect>`;
      });

      svg += `<text x="${x + barWidth / 2}" y="${height - 23}" text-anchor="middle" font-size="11" fill="var(--muted)">${week}</text>`
        + `<text x="${x + barWidth / 2}" y="${Math.max(top - 4, y - 6)}" text-anchor="middle" font-size="10" fill="var(--text)">${total}</text>`;
    });

    svg += '</svg>';
    chart.innerHTML = svg;
    legend.innerHTML = activeNames
      .map((name, index) => `<span class="stats-legend-item"><span class="stats-legend-dot" style="background:${colors[index % colors.length]}"></span>${escapeHtml(name)}</span>`)
      .join('');
  }

  // ==========================================================
  // Views and Snap CRUD
  // ==========================================================
  function showView(name) {
    document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === name));
    document.querySelectorAll('.nav button').forEach(button => button.classList.toggle('active', button.dataset.view === name));

    if (name === 'history') {
      calendarMonth = new Date(selectedDate + 'T12:00:00');
      renderCalendar();
      renderHistory();
    }
  }

  function openSnapEdit(recordId) {
    const record = records.find(item => item.id === recordId);
    if (!record) return;

    editingId = recordId;
    editTags = [...(record.tags || [])];
    $('editDate').value = record.date || localDate();
    setEditorHtml('editContent', record.content);
    $('editTopic').value = record.topic || '';
    addTagMenu('edit', editTags);
    updateTagSummary('edit');
    $('editModal').classList.add('show');
    $('editContent').focus();
  }

  async function saveEdit() {
    const current = records.find(item => item.id === editingId);
    if (!current) return;

    const nextDate = $('editDate').value;
    if (!nextDate) {
      showToast('請選擇日期');
      return;
    }

    if (!editorHasText('editContent')) {
      showToast('請輸入紀錄內容');
      return;
    }

    const next = cloneState();
    const record = next.records.find(item => item.id === editingId);
    record.date = nextDate;
    record.content = editorHtml('editContent');
    record.topic = $('editTopic').value || null;
    record.tags = [...$('editTagMenu').querySelectorAll('input:checked')].map(input => input.value);
    // Completion state only applies to Todo-type Topics.
    if (!isTodoTopic(record.topic)) record.completedAt = null;
    record.updatedAt = new Date().toISOString();

    try {
      await commitState(next);
      selectedDate = record.date;
      calendarMonth = new Date(record.date + 'T12:00:00');
      $('editModal').classList.remove('show');
      render();
      showToast('修改已儲存');
    } catch (error) {
      showToast('儲存失敗：' + error.message);
    }
  }

  async function addSnap() {
    const content = editorHtml('newContent');
    if (!editorHasText('newContent')) {
      showToast('請先輸入紀錄內容');
      return;
    }

    const stamp = new Date();
    const iso = stamp.toISOString();
    const record = {
      id: generateId(),
      date: localDate(stamp),
      time: nowTime(),
      content,
      topic: $('newTopic').value || null,
      tags: selectedNewTags(),
      createdAt: iso,
      updatedAt: iso,
      completedAt: null
    };
    const next = cloneState();
    // Newest Snap goes to the top of records in snaps.json.
    next.records.unshift(record);

    try {
      await commitState(next);
      $('newContent').innerHTML = '';
      $('newTopic').value = '';
      addTagMenu('new');
      updateTagSummary('new');
      selectedDate = localDate();
      render();
      showToast('Snap 已儲存');
    } catch (error) {
      showToast('儲存失敗：' + error.message);
    }
  }

  async function deleteSnap(recordId) {
    if (!records.some(item => item.id === recordId) || !confirm('確定刪除這筆 Snap？此操作無法復原。')) return;

    const next = cloneState();
    next.records = next.records.filter(item => item.id !== recordId);

    try {
      await commitState(next);
      showToast('紀錄已刪除');
    } catch (error) {
      showToast('刪除失敗：' + error.message);
    }
  }

  // ==========================================================
  // Settings: manage Topics and Tags
  // ==========================================================
  function renderManageLists() {
    const linked = isLinked();
    ['newTopicName', 'addTopicBtn', 'newTagName', 'addTagBtn'].forEach(id => {
      $(id).disabled = !linked;
    });

    const drawList = (names, targetId, type) => {
      if (!linked) {
        $(targetId).innerHTML = '<div class="muted">請先連結資料夾</div>';
        return;
      }

      $(targetId).innerHTML = names.length
        ? names.map((name, index) => {
          const count = type === 'topic'
            ? records.filter(record => record.topic === name).length
            : records.filter(record => (record.tags || []).includes(name)).length;
          const reserved = type === 'topic' && isTodoTopic(name);

          return '<div class="manage-item">'
            + `<span class="manage-item-name">${escapeHtml(name)} <span class="muted">· ${count} 筆</span></span>`
            + '<span class="manage-actions">'
            + (reserved
              ? '<span class="manage-todo" title="此 Topic 的 Snap 為可勾選的待辦，名稱為系統保留，不可重新命名或刪除">Todo · 系統保留</span>'
              : `<button class="icon-btn" data-rename="${type}" data-index="${index}" title="重新命名">✎</button>`
                + `<button class="icon-btn" data-remove="${type}" data-index="${index}" title="刪除">×</button>`)
            + '</span>'
            + '</div>';
        }).join('')
        : '<div class="muted">尚未建立項目。</div>';
    };

    drawList(topics, 'topicManageList', 'topic');
    drawList(tags, 'tagManageList', 'tag');
  }

  async function addManaged(type) {
    const input = $(type === 'topic' ? 'newTopicName' : 'newTagName');
    const name = input.value.trim();
    const next = cloneState();
    const list = type === 'topic' ? next.topics : next.tags;

    if (!name) {
      showToast('請輸入名稱');
      return;
    }
    if (list.some(item => item.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      showToast('名稱已存在（不區分大小寫）');
      return;
    }
    list.push(name);

    try {
      await commitState(next);
      input.value = '';
      showToast('已新增' + (type === 'topic' ? 'Topic' : 'Tag'));
    } catch (error) {
      showToast('儲存失敗：' + error.message);
    }
  }

  async function manageClick(event) {
    const renameButton = event.target.closest('[data-rename]');
    const removeButton = event.target.closest('[data-remove]');
    if (!renameButton && !removeButton) return;

    const button = renameButton || removeButton;
    const type = button.dataset[renameButton ? 'rename' : 'remove'];
    const index = Number(button.dataset.index);
    const oldName = (type === 'topic' ? topics : tags)[index];
    if (!oldName) return;

    if (type === 'topic' && isTodoTopic(oldName)) {
      showToast(`「${oldName}」是系統保留的 Todo Topic，不可重新命名或刪除`);
      return;
    }

    const next = cloneState();
    const list = type === 'topic' ? next.topics : next.tags;

    if (renameButton) {
      const answer = prompt('輸入新的名稱：', oldName);
      if (answer === null) return;

      const name = answer.trim();
      if (!name) {
        showToast('名稱不可為空');
        return;
      }
      if (type === 'topic' && isTodoTopic(name)) {
        showToast(`「${TODO_TOPIC}」是系統保留的名稱，不可用於重新命名`);
        return;
      }
      if (list.some((item, i) => i !== index && item.toLocaleLowerCase() === name.toLocaleLowerCase())) {
        showToast('名稱已存在');
        return;
      }

      list[index] = name;
      if (type === 'topic') {
        next.records.forEach(record => {
          if (record.topic === oldName) record.topic = name;
        });
      } else {
        next.records.forEach(record => {
          record.tags = (record.tags || []).map(tag => tag === oldName ? name : tag);
        });
      }

      try {
        await commitState(next);
        showToast('名稱已更新');
      } catch (error) {
        showToast('儲存失敗：' + error.message);
      }
    } else {
      const used = type === 'topic'
        ? next.records.filter(record => record.topic === oldName).length
        : next.records.filter(record => (record.tags || []).includes(oldName)).length;

      if (!confirm(`確定刪除「${oldName}」？${used ? `\n這會移除 ${used} 筆 Snap 的關聯，但不會刪除紀錄。` : ''}`)) return;

      list.splice(index, 1);
      if (type === 'topic') {
        next.records.forEach(record => {
          if (record.topic === oldName) {
            record.topic = null;
            record.completedAt = null;
          }
        });
      } else {
        next.records.forEach(record => {
          record.tags = (record.tags || []).filter(tag => tag !== oldName);
        });
      }

      try {
        await commitState(next);
        showToast('已刪除');
      } catch (error) {
        showToast('儲存失敗：' + error.message);
      }
    }
  }

  // ==========================================================
  // Backup export / import
  // ==========================================================
  async function exportJson() {
    const blob = new Blob([JSON.stringify(backupPayload(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'daily-snap-v3-backup-' + localDate() + '.json';
    link.click();
    URL.revokeObjectURL(url);
    showToast('已匯出 v3 完整備份');
  }

  // Accepts v3 backups and legacy v2 backups (v2 has no todos).
  // Legacy standalone todos are converted into Todo-type Snaps.
  function normalizeBackup(data) {
    let todosIn;
    if (data && data.version === 3 && data.settings && Array.isArray(data.records) && Array.isArray(data.todos)) {
      todosIn = data.todos;
    } else if (data && data.version === 2 && data.settings && Array.isArray(data.records)) {
      todosIn = [];
    } else {
      throw Error('不支援的備份格式：僅支援 Daily Snap v2 或 v3 JSON 備份');
    }

    const settingsData = normalizeSettings({ version: 3, settings: data.settings });
    const snapsData = normalizeSnaps({ version: 3, records: data.records, todos: todosIn }, settingsData);
    const state = migrateLegacyTodos({ records: snapsData.records, ...settingsData }, snapsData.todos);
    return { ...state, migratedTodos: snapsData.todos.length };
  }

  // ==========================================================
  // Event wiring: Snap input, navigation, History
  // ==========================================================
  $('addBtn').onclick = addSnap;
  $('newContent').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      addSnap();
    }
  });

  setupRichEditors();
  setupTagPicker('new');
  setupTagPicker('edit');

  $('topicStatsBtn').onclick = () => {
    statsType = 'topic';
    $('topicStatsBtn').classList.add('active');
    $('tagStatsBtn').classList.remove('active');
    $('topicStatsBtn').setAttribute('aria-pressed', 'true');
    $('tagStatsBtn').setAttribute('aria-pressed', 'false');
    renderWeeklyStats();
  };
  $('tagStatsBtn').onclick = () => {
    statsType = 'tag';
    $('tagStatsBtn').classList.add('active');
    $('topicStatsBtn').classList.remove('active');
    $('tagStatsBtn').setAttribute('aria-pressed', 'true');
    $('topicStatsBtn').setAttribute('aria-pressed', 'false');
    renderWeeklyStats();
  };

  $('connectTop').onclick = chooseFile;
  $('chooseFile').onclick = chooseFile;
  $('reconnectFile').onclick = reconnect;
  $('sidebarReconnect').onclick = reconnect;

  document.querySelectorAll('.nav button').forEach(button => {
    button.onclick = () => showView(button.dataset.view);
  });

  $('calendarGrid').onclick = event => {
    const weekButton = event.target.closest('[data-week]');
    if (weekButton) {
      pickedWeek = pickedWeek === weekButton.dataset.week ? null : weekButton.dataset.week;
      pickedDate = null;
      renderCalendar();
      renderHistory();
      return;
    }

    const button = event.target.closest('[data-date]');
    if (button) {
      selectedDate = button.dataset.date;
      pickedWeek = null;
      pickedDate = pickedDate === selectedDate ? null : selectedDate;
      renderCalendar();
      renderHistory();
    }
  };
  $('prevMonth').onclick = () => {
    calendarMonth.setMonth(calendarMonth.getMonth() - 1);
    renderCalendar();
  };
  $('nextMonth').onclick = () => {
    calendarMonth.setMonth(calendarMonth.getMonth() + 1);
    renderCalendar();
  };

  $('historyToday').onclick = () => {
    selectedDate = localDate();
    pickedDate = null;
    pickedWeek = null;
    $('searchInput').value = '';
    $('fromDate').value = '';
    $('toDate').value = '';
    $('topicFilter').value = '';
    $('historyTagMenu').querySelectorAll('input').forEach(input => {
      input.checked = false;
    });
    updateHistoryTagSummary();
    renderCalendar();
    renderHistory();
  };

  ['searchInput', 'fromDate', 'toDate', 'topicFilter'].forEach(inputId => {
    $(inputId).addEventListener('input', refreshHistory);
  });

  // Open the native calendar when clicking anywhere on a date input, not just the icon
  ['fromDate', 'toDate', 'editDate'].forEach(inputId => {
    $(inputId).addEventListener('click', () => {
      try { $(inputId).showPicker(); } catch (error) { /* picker already open or unsupported */ }
    });
  });

  $('historyTagTrigger').onclick = event => {
    event.stopPropagation();
    if ($('historyTagMenu').classList.contains('open')) closeHistoryTagMenu();
    else openHistoryTagMenu();
  };
  $('historyTagMenu').onclick = event => event.stopPropagation();
  document.querySelector('.history-filters-viewport').addEventListener('scroll', closeHistoryTagMenu);
  window.addEventListener('resize', closeHistoryTagMenu);

  // Edit / delete buttons inside Snap lists (event delegation)
  document.addEventListener('click', event => {
    const editButton = event.target.closest('[data-edit]');
    const deleteButton = event.target.closest('[data-delete]');
    if (editButton) openSnapEdit(editButton.dataset.edit);
    if (deleteButton) deleteSnap(deleteButton.dataset.delete);
  });

  $('cancelEdit').onclick = () => $('editModal').classList.remove('show');
  $('saveEdit').onclick = saveEdit;
  $('exportBtn').onclick = exportJson;
  $('importBtn').onclick = () => $('importFile').click();
  $('importFile').onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const data = normalizeBackup(JSON.parse(await file.text()));
      if (!confirm(`匯入 ${data.records.length} 筆 Snap${data.migratedTodos ? `（其中包含由舊 Todo 轉換的 ${data.migratedTodos} 筆）` : ''}，並取代目前資料？`)) return;
      await commitState(data);
      render();
      showToast('備份匯入完成');
    } catch (error) {
      showToast('匯入失敗：' + error.message);
    } finally {
      event.target.value = '';
    }
  };

  // ==========================================================
  // Event wiring: Todo block (Dashboard)
  // ==========================================================
  $('todoBlock').addEventListener('change', event => {
    const checkbox = event.target.closest('[data-snap-done]');
    if (checkbox) toggleSnapDone(checkbox.dataset.snapDone, checkbox.checked);
  });
  $('todoBlock').addEventListener('click', event => {
    const toggle = event.target.closest('[data-fold]');
    if (!toggle) return;
    todoFolded[toggle.dataset.fold] = !todoFolded[toggle.dataset.fold];
    applyTodoFold();
  });

  // ==========================================================
  // Event wiring: Settings (Topic / Tag management)
  // ==========================================================
  $('addTopicBtn').onclick = () => addManaged('topic');
  $('addTagBtn').onclick = () => addManaged('tag');
  $('topicManageList').addEventListener('click', manageClick);
  $('tagManageList').addEventListener('click', manageClick);

  // ==========================================================
  // Theme and startup
  // ==========================================================
  function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('daily-snap-theme', theme);
  }

  function toggleTheme() {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  }

  $('themeBtn').onclick = toggleTheme;
  $('themeSetting').onclick = toggleTheme;
  setTheme(localStorage.getItem('daily-snap-theme') || 'light');

  async function init() {
    render();
    try {
      const handle = await getHandle();
      if (handle) {
        const permission = await handle.queryPermission({ mode: 'readwrite' });
        if (permission === 'granted') await activateDirectory(handle);
        else setStatus(false, '找到 Daily Snap 資料夾，請按「重新授權」');
      }
    } catch (error) {
      directoryHandle = null;
      settingsHandle = null;
      snapsHandle = null;
      linkedSnapshots = null;
      renderManageLists();
      setStatus(false, '無法讀取資料夾：' + error.message);
      showToast('資料讀取失敗，已禁止寫入：' + error.message);
    }
  }

  init();
})();
