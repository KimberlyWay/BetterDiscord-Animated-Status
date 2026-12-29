/**
 * @name AnimatedStatus
 * @author KimberlyWay, Gemini
 * @description Анимированный пользовательский статус Discord: кадры по очереди, предпросмотр, переменные времени.
 * @version 2.0.0
 * @website https://github.com/KimberlyWay/BetterDiscord-Animated-Status
 */

// Основано на AnimatedStatus от toluschr и SirSlender (MIT).

const LIMITS = {
  minStep: 5000,      // чаще Discord быстро начинает отвечать 429
  defaultStep: 10000,
  maxStep: 24 * 60 * 60 * 1000,
  maxText: 128,       // предел длины пользовательского статуса
  maxFailures: 5,     // столько ошибок подряд — и анимация останавливается
  requestTimeout: 15000
};

const ISSUES_URL = "github.com/KimberlyWay/BetterDiscord-Animated-Status/issues";

const clampStep = (ms) => Math.min(LIMITS.maxStep, Math.max(LIMITS.minStep, Math.round(ms)));

const asString = (value) => (value === undefined || value === null ? "" : String(value));

// Кадр хранится так же, как в 1.x: { text, emoji_name, emoji_id, timeout }, пустые поля опущены.
function cleanFrame(raw) {
  const frame = {};
  if (!raw || typeof raw !== "object") return frame;
  for (const key of ["text", "emoji_name", "emoji_id"]) {
    const value = asString(raw[key]);
    if (value.length > 0) frame[key] = value;
  }
  const timeout = Number(raw.timeout);
  if (Number.isFinite(timeout) && timeout > 0) frame.timeout = clampStep(timeout);
  return frame;
}

const cleanFrames = (list) => (Array.isArray(list) ? list.map(cleanFrame) : []);

const isScript = (value) => asString(value).startsWith("eval ");

const frameHasScript = (frame) => [frame.text, frame.emoji_name, frame.emoji_id].some(isScript);

function fillPlaceholders(text, now = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  const values = {
    time: `${two(now.getHours())}:${two(now.getMinutes())}`,
    date: `${two(now.getDate())}.${two(now.getMonth() + 1)}`,
    year: String(now.getFullYear()),
    day: ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"][now.getDay()]
  };
  return text.replace(/\{(time|date|year|day)\}/g, (_, key) => values[key]);
}

// Вставленный целиком код своего эмодзи <a:name:123> раскладывается на имя и ID.
function parseCustomEmoji(value) {
  const match = /^\s*<?a?:(\w{2,32}):(\d{15,22})>?\s*$/.exec(asString(value));
  return match ? { name: match[1], id: match[2] } : null;
}

class AnimatedStatus {
  constructor(meta) {
    this.meta = meta;
    this.run = 0;           // номер запуска: всё, что началось раньше, игнорируется
    this.timer = undefined;
    this.running = false;
    this.inFlight = null;
    this.lastSentAt = 0;
    this.lastKey = null;    // что сейчас стоит в статусе
    this.ownsStatus = false;
    this.state = { text: "Выключено", frame: -1, nextAt: 0, error: false };
  }

  load() {
    this.readSettings();
  }

  readSettings() {
    const read = (key) => BdApi.Data.load(this.meta.name, key);
    this.animation = cleanFrames(read("animation"));
    const timeout = Number(read("timeout"));
    this.timeout = Number.isFinite(timeout) && timeout > 0 ? clampStep(timeout) : LIMITS.defaultStep;
    this.randomize = read("randomize") === true;
    this.clearOnStop = read("clearOnStop") !== false;
  }

  writeSettings(settings) {
    for (const key of ["animation", "timeout", "randomize", "clearOnStop"]) {
      BdApi.Data.save(this.meta.name, key, settings[key]);
    }
    this.readSettings();
  }

  start() {
    this.readSettings();
    this.running = true;
    if (this.animation.length === 0) {
      this.setState("Нет кадров. Добавьте их в настройках плагина.");
      this.toast("Кадры не заданы. Откройте настройки плагина и добавьте их.", "info");
      return;
    }
    this.restart();
  }

  stop() {
    this.running = false;
    this.halt();
    this.setState("Выключено");
    if (this.clearOnStop && this.ownsStatus) this.clearStatus(this.run);
  }

  halt() {
    this.run += 1;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  // Запуск с первого кадра. После недавнего запроса ждёт, чтобы не отправлять два подряд.
  restart() {
    this.halt();
    if (!this.running || this.animation.length === 0) return;
    this.failures = 0;
    this.lastKey = null;
    this.schedule(0, Math.max(0, this.lastSentAt + LIMITS.minStep - Date.now()), this.run);
  }

  schedule(index, delay, run) {
    this.state.nextAt = Date.now() + delay;
    this.timer = setTimeout(() => this.step(index, run), delay);
  }

  nextIndex(index) {
    const count = this.animation.length;
    if (count < 2) return 0;
    if (!this.randomize) return (index + 1) % count;
    // случайный кадр, но не тот же самый
    const pick = Math.floor(Math.random() * (count - 1));
    return pick >= index ? pick + 1 : pick;
  }

  async step(index, run) {
    if (run !== this.run) return;
    const frame = this.animation[index % this.animation.length];
    const status = await this.resolveFrame(frame);
    if (run !== this.run) return;

    const wait = frame.timeout || this.timeout;
    const key = JSON.stringify(status);
    let result = { ok: true };
    if (key !== this.lastKey) {
      // отмечаем до ответа: если выключат во время запроса, статус всё равно уберётся
      if (status) this.ownsStatus = true;
      result = await this.send(status);
      if (result.ok) {
        this.lastKey = key;
        if (!status) this.ownsStatus = false;
      }
      if (run !== this.run) return;
    }

    if (result.ok) {
      this.failures = 0;
      this.setState(`Показывается кадр ${index + 1} из ${this.animation.length}`, index);
      this.schedule(this.nextIndex(index), wait, run);
      return;
    }

    if (result.code === 401) {
      this.halt();
      this.setState("Discord не принял авторизацию. Перезагрузите клиент (Ctrl+R).", -1, true);
      this.toast("Discord не принял авторизацию. Перезагрузите клиент (Ctrl+R).", "error");
      return;
    }

    if (result.code === 429) {
      const delay = Math.max(wait, result.retryAfter);
      this.setState(`Discord просит подождать ${Math.ceil(delay / 1000)} с`, index, true);
      this.schedule(index, delay, run);
      return;
    }

    this.failures += 1;
    if (this.failures >= LIMITS.maxFailures) {
      this.halt();
      this.setState(`Остановлено после ${LIMITS.maxFailures} ошибок подряд: ${result.message}`, -1, true);
      this.toast(`Анимация остановлена: ${result.message}`, "error");
      return;
    }
    if (this.failures === 1) this.toast(result.message, "error");
    this.setState(`Ошибка: ${result.message}`, index, true);
    this.schedule(index, Math.min(wait * 2 ** this.failures, 5 * 60 * 1000), run);
  }

  async resolveField(value) {
    const text = asString(value);
    if (!isScript(text)) return fillPlaceholders(text);
    try {
      // eslint-disable-next-line no-eval
      return asString(await eval(text.slice("eval ".length)));
    } catch (error) {
      if (!this.scriptErrors) this.scriptErrors = new Set();
      if (!this.scriptErrors.has(text)) {
        this.scriptErrors.add(text);
        this.toast(`Ошибка в скрипте кадра: ${error.message || error}`, "error");
      }
      return "";
    }
  }

  async resolveFrame(frame) {
    let [text, emojiName, emojiId] = await Promise.all(
      [frame.text, frame.emoji_name, frame.emoji_id].map((value) => this.resolveField(value))
    );
    const custom = parseCustomEmoji(emojiName);
    if (custom) {
      emojiName = custom.name;
      emojiId = emojiId || custom.id;
    }
    const status = {};
    if (text) status.text = Array.from(text).slice(0, LIMITS.maxText).join("");
    if (emojiName) status.emoji_name = emojiName;
    if (emojiId) status.emoji_id = emojiId;
    return Object.keys(status).length > 0 ? status : null;
  }

  getAuthToken() {
    try {
      const store = BdApi.Webpack.getStore("AuthenticationStore");
      const token = store && typeof store.getToken === "function" ? store.getToken() : null;
      if (token) return token;
    } catch (error) { /* пробуем второй способ */ }
    try {
      const module = BdApi.Webpack.getModule((m) => m && typeof m.getToken === "function");
      return module ? module.getToken() : null;
    } catch (error) {
      return null;
    }
  }

  // Всегда завершается объектом результата и не бросает исключений.
  send(status) {
    const token = this.getAuthToken();
    if (!token) {
      return Promise.resolve({ ok: false, code: 0, message: "Не удалось получить токен. Возможно, Discord обновился." });
    }
    this.lastSentAt = Date.now();
    const request = new Promise((resolve) => {
      const fail = (message) => resolve({ ok: false, code: 0, message });
      try {
        const xhr = new XMLHttpRequest();
        xhr.open("PATCH", "/api/v9/users/@me/settings", true);
        xhr.timeout = LIMITS.requestTimeout;
        xhr.setRequestHeader("authorization", token);
        xhr.setRequestHeader("content-type", "application/json");
        xhr.onload = () => resolve(this.readResponse(xhr));
        xhr.onerror = () => fail("Нет связи с Discord.");
        xhr.ontimeout = () => fail("Discord не ответил вовремя.");
        xhr.send(JSON.stringify({ custom_status: status }));
      } catch (error) {
        fail(`Не удалось отправить запрос: ${error.message || error}`);
      }
    });
    this.inFlight = request;
    return request;
  }

  readResponse(xhr) {
    if (xhr.status >= 200 && xhr.status < 400) return { ok: true, code: xhr.status };
    let body = null;
    try { body = JSON.parse(xhr.responseText); } catch (error) { /* ответ не в JSON */ }
    if (xhr.status === 429) {
      const seconds = Number(body && body.retry_after) || parseFloat(xhr.getResponseHeader("Retry-After")) || 5;
      return { ok: false, code: 429, retryAfter: Math.ceil(seconds * 1000) + 500, message: "Слишком частые запросы." };
    }
    const detail = body?.errors?.custom_status?.text?._errors?.[0]?.message || body?.message;
    return {
      ok: false,
      code: xhr.status,
      message: detail ? `Discord: ${detail}` : `Ошибка ${xhr.status}. Сообщить: ${ISSUES_URL}`
    };
  }

  // Очистка после выключения. Отменяется, если плагин успели запустить снова.
  async clearStatus(run, attempt = 0) {
    if (this.inFlight) await this.inFlight;
    if (run !== this.run) return;
    const result = await this.send(null);
    if (result.ok) {
      this.ownsStatus = false;
      this.lastKey = null;
    } else if (result.code === 429 && attempt === 0) {
      setTimeout(() => this.clearStatus(run, 1), result.retryAfter);
    }
  }

  setState(text, frame = -1, error = false) {
    this.state = { text, frame, error, nextAt: this.state.nextAt };
  }

  toast(message, type) {
    BdApi.UI.showToast(`Animated Status: ${message}`, { type });
  }

  getSettingsPanel() {
    this.readSettings();
    return buildPanel(this);
  }
}

/* ---------- окно настроек ---------- */

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

const CSS = `
.as-panel{--as-accent:var(--brand-500,var(--brand-experiment,#5865f2));--as-card:var(--background-secondary,#2b2d31);--as-deep:var(--background-tertiary,#1e1f22);--as-line:var(--background-modifier-accent,rgba(128,128,128,.24));--as-text:var(--text-normal,#dbdee1);--as-muted:var(--text-muted,#949ba4);--as-head:var(--header-primary,#f2f3f5);--as-danger:var(--status-danger,#f23f43);display:flex;flex-direction:column;gap:14px;padding:4px 2px;color:var(--as-text);font-size:14px;line-height:1.4}
.as-panel *{box-sizing:border-box}
.as-panel [hidden]{display:none!important}
.as-card{background:var(--as-card);border:1px solid var(--as-line);border-radius:12px;padding:14px}
.as-title{color:var(--as-head);font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;margin:0 0 10px}
.as-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.as-grow{flex:1 1 auto}
.as-muted{color:var(--as-muted);font-size:12.5px}
.as-input{background:var(--input-background,var(--as-deep));color:var(--as-text);border:1px solid var(--as-line);border-radius:8px;padding:8px 10px;font:inherit;min-width:0;width:100%}
.as-input:focus{outline:none;border-color:var(--as-accent)}
.as-input.as-bad{border-color:var(--as-danger)}
.as-frame .as-input{padding-left:8px;padding-right:8px}
.as-btn{background:transparent;color:var(--as-text);border:1px solid var(--as-line);border-radius:8px;padding:8px 14px;font-family:inherit;font-size:13px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s}
.as-btn:hover:not(:disabled){background:var(--background-modifier-hover,rgba(128,128,128,.14));border-color:var(--as-muted)}
.as-btn:focus-visible,.as-switch input:focus-visible+span{outline:2px solid var(--as-accent);outline-offset:2px}
.as-btn:disabled{opacity:.4;cursor:default}
.as-primary{background:var(--as-accent);border-color:var(--as-accent);color:#fff}
.as-primary:hover:not(:disabled){background:var(--as-accent);border-color:#fff;filter:brightness(1.08)}
.as-icon{width:30px;height:30px;padding:0;flex:none}
.as-icon.as-remove:hover:not(:disabled){color:var(--as-danger);border-color:var(--as-danger)}
.as-preview{display:flex;align-items:center;gap:14px}
.as-avatar{width:56px;height:56px;border-radius:50%;flex:none;background:var(--as-deep) center/cover;position:relative}
.as-avatar::after{content:"";position:absolute;right:0;bottom:0;width:16px;height:16px;border-radius:50%;background:var(--status-positive,#23a55a);border:3px solid var(--as-card)}
.as-who{min-width:0;flex:1}
.as-name{color:var(--as-head);font-weight:700;font-size:16px}
.as-bubble{display:flex;align-items:center;gap:6px;margin-top:6px;background:var(--as-deep);border-radius:10px;padding:8px 10px;min-height:36px;overflow-wrap:anywhere}
.as-bubble img{width:18px;height:18px;object-fit:contain}
.as-state{display:flex;align-items:center;gap:8px;margin-top:10px;font-size:12.5px;color:var(--as-muted)}
.as-dot{width:8px;height:8px;border-radius:50%;background:var(--as-muted);flex:none}
.as-state.as-on .as-dot{background:var(--status-positive,#23a55a)}
.as-state.as-error{color:var(--as-danger)}.as-state.as-error .as-dot{background:var(--as-danger)}
.as-field{display:flex;flex-direction:column;gap:6px}
.as-field .as-input{width:130px}
.as-switch{display:flex;align-items:center;gap:10px;cursor:pointer;user-select:none}
.as-switch input{position:absolute;opacity:0;width:1px;height:1px}
.as-switch span{width:36px;height:20px;border-radius:20px;background:var(--as-deep);border:1px solid var(--as-line);position:relative;flex:none;transition:background .15s}
.as-switch span::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .15s}
.as-switch input:checked+span{background:var(--as-accent);border-color:var(--as-accent)}
.as-switch input:checked+span::after{transform:translateX(16px)}
.as-list{display:flex;flex-direction:column;gap:8px}
.as-frame{display:grid;grid-template-columns:auto 52px minmax(0,1fr) 70px auto;gap:6px;align-items:center;background:var(--as-deep);border:1px solid transparent;border-radius:10px;padding:8px}
.as-frame.as-current{border-color:var(--as-accent)}
.as-frame.as-drag{opacity:.45}
.as-frame.as-over{border-color:var(--as-muted);border-style:dashed}
.as-handle{display:flex;align-items:center;gap:6px;cursor:grab;color:var(--as-muted);font-size:12px;min-width:28px;user-select:none}
.as-text{position:relative}
.as-frame .as-text .as-input{padding-right:54px}
.as-count{position:absolute;right:9px;top:50%;transform:translateY(-50%);font-size:11px;color:var(--as-muted);pointer-events:none}
.as-count.as-bad{color:var(--as-danger)}
.as-tools{display:flex;gap:3px}
.as-tools .as-icon{width:28px;height:28px}
.as-nitro{grid-column:2/-1}
.as-empty{text-align:center;padding:18px;color:var(--as-muted);border:1px dashed var(--as-line);border-radius:10px}
.as-io{width:100%;min-height:130px;resize:vertical;font-family:var(--font-code,monospace);font-size:12px}
.as-save{position:sticky;bottom:0;z-index:2;box-shadow:0 -6px 18px rgba(0,0,0,.25)}
.as-dirty{color:var(--status-warning,#f0b232)}
code.as-code{background:var(--as-deep);border-radius:4px;padding:1px 5px;font-size:12px}
@media(max-width:560px){.as-frame{grid-template-columns:auto 52px minmax(0,1fr)}.as-frame .as-time{grid-column:2}.as-tools{grid-column:3;justify-content:flex-end}}
`;

function buildPanel(plugin) {
  let user = null;
  try { user = BdApi.Webpack.getStore("UserStore")?.getCurrentUser?.() || null; } catch (error) { /* без профиля */ }
  const hasNitro = Boolean(user?.premiumType);

  const toDraft = (frame) => ({
    text: frame.text || "",
    emoji_name: frame.emoji_name || "",
    emoji_id: frame.emoji_id || "",
    seconds: frame.timeout ? String(frame.timeout / 1000) : ""
  });
  const draft = {
    frames: plugin.animation.map(toDraft),
    seconds: String(plugin.timeout / 1000),
    randomize: plugin.randomize,
    clearOnStop: plugin.clearOnStop
  };
  const view = { preview: 0, playing: false, dragged: null, rows: [] };

  const stepFromSeconds = (value, fallback) => {
    const seconds = Number(String(value).replace(",", "."));
    return String(value).trim() !== "" && Number.isFinite(seconds) && seconds > 0 ? clampStep(seconds * 1000) : fallback;
  };
  const tooSmall = (value) => {
    if (String(value).trim() === "") return false;
    const seconds = Number(String(value).replace(",", "."));
    return !Number.isFinite(seconds) || seconds * 1000 < LIMITS.minStep;
  };
  const collect = () => ({
    animation: draft.frames.map((row) => cleanFrame({
      text: row.text,
      emoji_name: row.emoji_name.trim(),
      emoji_id: row.emoji_id.trim(),
      timeout: stepFromSeconds(row.seconds, undefined)
    })),
    timeout: stepFromSeconds(draft.seconds, LIMITS.defaultStep),
    randomize: draft.randomize,
    clearOnStop: draft.clearOnStop
  });
  let saved = JSON.stringify(collect());

  /* предпросмотр */
  const avatar = h("div", { class: "as-avatar" });
  try {
    const url = user?.getAvatarURL?.(null, 128);
    if (url) avatar.style.backgroundImage = `url("${url}")`;
  } catch (error) { /* без аватара */ }
  const bubble = h("div", { class: "as-bubble" });
  const playButton = h("button", { class: "as-btn", type: "button", onclick: () => { view.playing = !view.playing; refresh(); } });
  const previewLabel = h("span", { class: "as-muted" });
  const stateLine = h("div", { class: "as-state" }, h("span", { class: "as-dot" }), h("span"));

  function renderPreview() {
    const row = draft.frames[view.preview];
    bubble.replaceChildren();
    playButton.textContent = view.playing ? "Пауза" : "Проиграть";
    playButton.disabled = draft.frames.length < 2;
    previewLabel.textContent = row ? `Кадр ${view.preview + 1} из ${draft.frames.length}` : "";
    if (!row) {
      bubble.append(h("span", { class: "as-muted", textContent: "Добавьте первый кадр" }));
      return;
    }
    const custom = parseCustomEmoji(row.emoji_name);
    const emojiId = row.emoji_id.trim() || custom?.id;
    if (emojiId && /^\d+$/.test(emojiId)) {
      bubble.append(h("img", { src: `https://cdn.discordapp.com/emojis/${emojiId}.webp?size=44`, alt: custom?.name || row.emoji_name }));
    } else if (row.emoji_name) {
      bubble.append(h("span", { textContent: isScript(row.emoji_name) ? "⚙" : row.emoji_name }));
    }
    if (isScript(row.text)) {
      bubble.append(h("span", { class: "as-muted", textContent: "⚙ результат скрипта (в предпросмотре не выполняется)" }));
    } else if (row.text) {
      bubble.append(h("span", { textContent: Array.from(fillPlaceholders(row.text)).slice(0, LIMITS.maxText).join("") }));
    } else if (!row.emoji_name && !emojiId) {
      bubble.append(h("span", { class: "as-muted", textContent: "Пустой кадр: статус будет очищен" }));
    }
  }

  function renderState() {
    const state = plugin.state;
    const active = plugin.running && plugin.timer !== undefined;
    stateLine.className = `as-state${state.error ? " as-error" : active ? " as-on" : ""}`;
    const left = Math.max(0, Math.ceil((state.nextAt - Date.now()) / 1000));
    stateLine.lastChild.textContent = state.text + (active && left > 0 ? ` · следующая смена через ${left} с` : "");
    view.rows.forEach((node, index) => node.classList.toggle("as-current", active && index === state.frame));
  }

  /* список кадров */
  const list = h("div", { class: "as-list" });

  function move(from, to) {
    if (to < 0 || to >= draft.frames.length || from === to) return;
    const [row] = draft.frames.splice(from, 1);
    draft.frames.splice(to, 0, row);
    view.preview = to;
    renderList(to);
  }
  function insert(at, row = toDraft({})) {
    draft.frames.splice(at, 0, row);
    view.preview = at;
    renderList(at);
  }
  function remove(index) {
    draft.frames.splice(index, 1);
    view.preview = Math.max(0, Math.min(index, draft.frames.length - 1));
    renderList(draft.frames.length ? view.preview : undefined);
  }

  function frameRow(row, index) {
    const input = (key, props) => h("input", {
      class: "as-input", type: "text", value: row[key], spellcheck: false,
      onfocus: () => { view.preview = index; view.playing = false; refresh(); },
      oninput: (event) => { row[key] = event.target.value; refresh(); },
      ...props
    });
    const count = h("span", { class: "as-count" });
    const updateCount = () => {
      const length = Array.from(row.text).length;
      count.textContent = isScript(row.text) ? "скрипт" : `${length}/${LIMITS.maxText}`;
      count.classList.toggle("as-bad", !isScript(row.text) && length > LIMITS.maxText);
    };
    updateCount();

    const emoji = input("emoji_name", { placeholder: "😀", title: "Эмодзи. Свой эмодзи можно вставить целиком: <:имя:123>", "aria-label": "Эмодзи" });
    const text = input("text", { placeholder: "Текст статуса", "aria-label": "Текст статуса" });
    text.addEventListener("input", updateCount);
    const time = input("seconds", {
      class: `as-input as-time${tooSmall(row.seconds) ? " as-bad" : ""}`, inputMode: "decimal",
      placeholder: "общая", title: `Своя пауза в секундах, не меньше ${LIMITS.minStep / 1000}. Пусто — общая.`, "aria-label": "Пауза кадра, секунды"
    });
    time.addEventListener("input", () => time.classList.toggle("as-bad", tooSmall(row.seconds)));

    const tool = (label, title, onclick, extra = {}) =>
      h("button", { class: `as-btn as-icon${extra.class ? ` ${extra.class}` : ""}`, type: "button", textContent: label, title, "aria-label": title, onclick, disabled: extra.disabled });

    const handle = h("div", { class: "as-handle", draggable: true, title: "Перетащите, чтобы поменять порядок" }, "⠿", h("span", { textContent: String(index + 1) }));

    const showNitro = hasNitro || row.emoji_id !== "";
    const nitro = showNitro
      ? input("emoji_id", { class: "as-input as-nitro", placeholder: "ID своего эмодзи (Nitro), можно не заполнять", "aria-label": "ID эмодзи" })
      : null;

    // вставка <:имя:123> в поле эмодзи раскладывается сразу
    emoji.addEventListener("change", () => {
      const custom = parseCustomEmoji(row.emoji_name);
      if (!custom) return;
      row.emoji_name = custom.name;
      row.emoji_id = custom.id;
      renderList(index);
    });

    const node = h("div", { class: "as-frame" },
      handle, emoji, h("div", { class: "as-text" }, text, count), time,
      h("div", { class: "as-tools" },
        tool("↑", "Выше", () => move(index, index - 1), { disabled: index === 0 }),
        tool("↓", "Ниже", () => move(index, index + 1), { disabled: index === draft.frames.length - 1 }),
        tool("⧉", "Копировать кадр", () => insert(index + 1, { ...row })),
        tool("✕", "Удалить кадр", () => remove(index), { class: "as-remove" })
      ),
      nitro
    );

    handle.addEventListener("dragstart", (event) => {
      view.dragged = index;
      node.classList.add("as-drag");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(index));
    });
    handle.addEventListener("dragend", () => { view.dragged = null; node.classList.remove("as-drag"); });
    node.addEventListener("dragover", (event) => {
      if (view.dragged === null) return;
      event.preventDefault();
      node.classList.add("as-over");
    });
    node.addEventListener("dragleave", () => node.classList.remove("as-over"));
    node.addEventListener("drop", (event) => {
      if (view.dragged === null) return;
      event.preventDefault();
      node.classList.remove("as-over");
      const from = view.dragged;
      view.dragged = null;
      move(from, index);
    });

    node.addEventListener("keydown", (event) => {
      const { key, ctrlKey, shiftKey } = event;
      if (!shiftKey) return;
      if (key === "ArrowUp") ctrlKey ? insert(index) : move(index, index - 1);
      else if (key === "ArrowDown") ctrlKey ? insert(index + 1) : move(index, index + 1);
      else if (key === "Delete" && !ctrlKey) remove(index);
      else return;
      event.preventDefault();
    });

    return node;
  }

  function renderList(focus) {
    view.rows = draft.frames.map(frameRow);
    list.replaceChildren(...(view.rows.length
      ? view.rows
      : [h("div", { class: "as-empty", textContent: "Кадров пока нет. Нажмите «Добавить кадр»." })]));
    if (focus !== undefined) view.rows[focus]?.querySelector(".as-text input")?.focus();
    refresh();
  }

  /* общие настройки */
  const seconds = h("input", {
    class: "as-input", type: "text", inputMode: "decimal", value: draft.seconds, "aria-label": "Общая пауза, секунды",
    oninput: (event) => { draft.seconds = event.target.value; event.target.classList.toggle("as-bad", tooSmall(draft.seconds) || !draft.seconds.trim()); refresh(); }
  });
  const toggle = (key, label) => h("label", { class: "as-switch" },
    h("input", { type: "checkbox", checked: draft[key], onchange: (event) => { draft[key] = event.target.checked; refresh(); } }),
    h("span"), label);
  const randomToggle = toggle("randomize", "Случайный порядок кадров");
  const clearToggle = toggle("clearOnStop", "Очищать статус при выключении");

  /* импорт и экспорт */
  const io = h("textarea", { class: "as-input as-io", hidden: true, spellcheck: false, placeholder: "Вставьте сюда настройки и нажмите «Применить»" });
  const apply = h("button", { class: "as-btn", type: "button", textContent: "Применить", hidden: true, onclick: () => importSettings() });

  function exportSettings() {
    io.hidden = false;
    apply.hidden = true;
    io.value = JSON.stringify(collect(), null, 2);
    io.select();
    navigator.clipboard?.writeText(io.value).then(
      () => plugin.toast("Настройки скопированы.", "success"),
      () => plugin.toast("Выделите текст и скопируйте вручную.", "info")
    );
  }
  function openImport() {
    io.hidden = false;
    apply.hidden = false;
    io.value = "";
    io.focus();
  }
  function importSettings() {
    let data;
    try { data = JSON.parse(io.value); } catch (error) { return plugin.toast("Это не JSON.", "error"); }
    const frames = Array.isArray(data) ? data : data?.animation;
    if (!Array.isArray(frames) || frames.length === 0) return plugin.toast("В тексте нет кадров.", "error");
    const accept = () => {
      const clean = cleanFrames(frames);
      draft.frames = clean.map(toDraft);
      if (Number(data.timeout) > 0) draft.seconds = seconds.value = String(clampStep(Number(data.timeout)) / 1000);
      if (typeof data.randomize === "boolean") draft.randomize = randomToggle.querySelector("input").checked = data.randomize;
      io.hidden = true;
      apply.hidden = true;
      view.preview = 0;
      renderList();
      plugin.toast("Кадры загружены. Нажмите «Сохранить».", "info");
    };
    const scripts = cleanFrames(frames).filter(frameHasScript);
    if (scripts.length === 0) return accept();
    const code = scripts.flatMap((frame) => [frame.text, frame.emoji_name, frame.emoji_id].filter(isScript)).join("\n");
    BdApi.UI.showConfirmationModal(
      "В настройках есть скрипты",
      `Они выполняются внутри вашего Discord и получают доступ к аккаунту. Добавляйте только код, который понимаете.\n\n\`\`\`js\n${code.slice(0, 1500).replace(/```/g, "'''")}\n\`\`\``,
      { danger: true, confirmText: "Всё равно загрузить", cancelText: "Отмена", onConfirm: accept }
    );
  }

  /* сохранение */
  const dirty = h("span", { class: "as-muted" });
  const saveButton = h("button", { class: "as-btn as-primary", type: "button", textContent: "Сохранить", onclick: () => save() });

  function save() {
    const raised = [draft.seconds, ...draft.frames.map((row) => row.seconds)].some(tooSmall);
    const settings = collect();
    try { plugin.writeSettings(settings); } catch (error) { return plugin.toast(`Не удалось сохранить: ${error.message || error}`, "error"); }
    draft.frames = plugin.animation.map(toDraft);
    draft.seconds = seconds.value = String(plugin.timeout / 1000);
    seconds.classList.remove("as-bad");
    saved = JSON.stringify(collect());
    view.preview = Math.max(0, Math.min(view.preview, draft.frames.length - 1));
    renderList();
    plugin.scriptErrors = undefined;
    if (plugin.running) {
      plugin.restart();
      if (plugin.animation.length === 0) plugin.setState("Нет кадров. Добавьте их в настройках плагина.");
      else plugin.setState("Настройки применены, запускаю с первого кадра");
    }
    plugin.toast(raised ? `Сохранено. Паузы короче ${LIMITS.minStep / 1000} с увеличены.` : "Настройки сохранены.", raised ? "info" : "success");
    renderState();
  }

  function refresh() {
    renderPreview();
    const changed = JSON.stringify(collect()) !== saved;
    dirty.textContent = changed ? "Есть несохранённые изменения" : "Всё сохранено";
    dirty.className = changed ? "as-dirty" : "as-muted";
    saveButton.disabled = !changed;
  }

  const code = (text) => h("code", { class: "as-code", textContent: text });
  const root = h("div", { class: "as-panel" },
    h("style", { textContent: CSS }),
    h("div", { class: "as-card" },
      h("div", { class: "as-preview" }, avatar,
        h("div", { class: "as-who" },
          h("div", { class: "as-name", textContent: user?.globalName || user?.username || "Ваш профиль" }),
          bubble)),
      h("div", { class: "as-row", style: "margin-top:10px" }, playButton, previewLabel),
      stateLine),
    h("div", { class: "as-card" },
      h("div", { class: "as-title", textContent: "Воспроизведение" }),
      h("div", { class: "as-row", style: "gap:22px;align-items:flex-end" },
        h("label", { class: "as-field" }, h("span", { class: "as-muted", textContent: `Пауза, секунды (от ${LIMITS.minStep / 1000})` }), seconds),
        h("div", { class: "as-field" }, randomToggle, clearToggle))),
    h("div", { class: "as-card" },
      h("div", { class: "as-title", textContent: "Кадры" }),
      list,
      h("div", { class: "as-row", style: "margin-top:10px" },
        h("button", { class: "as-btn", type: "button", textContent: "+ Добавить кадр", onclick: () => insert(draft.frames.length) }),
        h("span", { class: "as-grow" }),
        h("button", { class: "as-btn", type: "button", textContent: "Импорт", onclick: openImport }),
        h("button", { class: "as-btn", type: "button", textContent: "Экспорт", onclick: exportSettings })),
      h("div", { class: "as-row", style: "margin-top:10px" }, io, apply)),
    h("div", { class: "as-card as-muted" },
      h("div", {}, "Переменные в тексте: ", code("{time}"), " ", code("{date}"), " ", code("{day}"), " ", code("{year}")),
      h("div", { style: "margin-top:6px" }, "Клавиши: Shift+↑/↓ — переместить кадр, Ctrl+Shift+↑/↓ — вставить новый, Shift+Delete — удалить."),
      h("div", { style: "margin-top:6px" }, "Поле, начинающееся с ", code("eval "), ", выполняется как JavaScript. Чужой код сюда не вставляйте."),
      h("div", { style: "margin-top:6px" }, "Автоматическая смена статуса нарушает правила Discord: чем реже смены, тем меньше риск.")),
    h("div", { class: "as-card as-save as-row" }, dirty, h("span", { class: "as-grow" }), saveButton)
  );

  renderList();
  renderState();

  // Таймер живёт, пока окно настроек открыто.
  let attached = false;
  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
    if (root.isConnected) attached = true;
    else if (attached || ticks > 20) return clearInterval(ticker);
    if (view.playing && draft.frames.length > 1 && ticks % 3 === 0) {
      view.preview = (view.preview + 1) % draft.frames.length;
      renderPreview();
    }
    renderState();
  }, 500);

  return root;
}

module.exports = AnimatedStatus;
