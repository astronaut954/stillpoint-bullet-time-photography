// Stillpoint — comportamento da interface.
// Recebe os avisos do programa em window.onCoreEvent e chama o programa pelas
// funções que o C++ disponibiliza para a página: uiReady, shoot, identify,
// setPrefix, setOrder, takeOrderPhotos, getOrderPhoto, discardOrderPhotos,
// restartConnections, listSessions, getPhoto, saveSessions (só as sessões escolhidas), deleteSession,
// deleteAllSessions e exitApp.
// As câmeras conectam sozinhas: a lista chega pelo aviso "cameras" sempre que muda.
//
// Textos da tela: frases curtas, sem emojis e sem cara de terminal.

(function () {
  const $ = (id) => document.getElementById(id);

  // =================== Abertura ===================
  // Chuva de código que vai aparecendo coluna por coluna; depois o logo surge e a
  // abertura some sozinha. Clique ou qualquer tecla pula. As câmeras já começam a
  // conectar por trás enquanto ela roda.
  (function splash() {
    const root = $("splash");
    const canvas = $("splashRain");
    if (!root || !canvas) return;
    // Desligada em Settings (o programa marca a página com data-off ao montar)
    if (root.dataset.off === "1") { root.remove(); return; }
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const LOGO_AT = reduced ? 0 : 2300;   // ms até o logo aparecer
    const LEAVE_AT = reduced ? 1200 : 4600; // ms até a abertura começar a sumir
    const ctx = canvas.getContext("2d");
    const glyphs = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789Z:=*+-<>";
    const cell = 18;
    let width = 0, height = 0, columns = [], started = 0, last = 0, done = false;

    function resize() {
      const ratio = window.devicePixelRatio || 1;
      width = window.innerWidth; height = window.innerHeight;
      canvas.width = width * ratio; canvas.height = height * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, width, height);
      const count = Math.ceil(width / cell);
      // Cada coluna começa num momento diferente: a chuva vai "chegando"
      columns = Array.from({ length: count }, () => ({
        y: -Math.random() * height * 0.6,
        speed: 0.6 + Math.random() * 0.8,
        startAt: Math.random() * 1800,
      }));
    }

    function frame() {
      if (done) return;
      const now = performance.now();
      if (!started) started = now;
      const t = now - started;
      if (now - last >= 50) {  // ~20 quadros por segundo, como no filme
        last = now;
        ctx.fillStyle = "rgba(0, 0, 0, 0.09)";
        ctx.fillRect(0, 0, width, height);
        ctx.font = "15px 'Hiragino Sans', 'Yu Gothic', 'Meiryo', 'MS Gothic', 'JetBrains Mono', monospace";
        ctx.textBaseline = "top";
        columns.forEach((c, i) => {
          if (t < c.startAt) return;
          const x = i * cell;
          const ch = glyphs[(Math.random() * glyphs.length) | 0];
          // rastro verde e a "cabeça" da coluna mais clara
          ctx.fillStyle = "#00cc33";
          ctx.fillText(glyphs[(Math.random() * glyphs.length) | 0], x, c.y - cell);
          ctx.fillStyle = "#c8ffd6";
          ctx.shadowColor = "#00ff41"; ctx.shadowBlur = 8;
          ctx.fillText(ch, x, c.y);
          ctx.shadowBlur = 0;
          c.y += cell * c.speed;
          if (c.y > height + cell && Math.random() > 0.96) c.y = -cell * (1 + Math.random() * 10);
        });
      }
      if (t >= LOGO_AT) root.classList.add("show-logo");
      if (t >= LEAVE_AT) return leave();
      requestAnimationFrame(frame);
    }

    function leave() {
      if (done) return;
      done = true;
      root.classList.add("show-logo", "leaving");
      setTimeout(() => root.remove(), 800);
      window.removeEventListener("resize", resize);
      document.removeEventListener("keydown", leave, true);
    }

    resize();
    window.addEventListener("resize", resize);
    root.addEventListener("click", leave);
    document.addEventListener("keydown", leave, true);
    requestAnimationFrame(frame);
  })();

  const ui = {
    status: $("status"), saveBtn: $("saveBtn"), sessionCount: $("sessionCount"),
    sessionList: $("sessionList"), noSessions: $("noSessions"),
    viewerEmpty: $("viewerEmpty"), sessionGallery: $("sessionGallery"),
    cameraList: $("cameraList"), noCameras: $("noCameras"), searching: $("searching"), orderBtn: $("orderBtn"),
    shootBtn: $("shootBtn"), shootNote: $("shootNote"), countdown: $("countdown"), sessions: $("sessions"), downloadWait: $("downloadWait"),
    progress: $("progress"),
    log: $("log"), logToggle: $("logToggle"), logLast: $("logLast"), logList: $("logList"), techToggle: $("techToggle"),
    restartBtn: $("restartBtn"), copyLogBtn: $("copyLogBtn"), restartAppBtn: $("restartAppBtn"),
    countdownOverlay: $("countdownOverlay"), countdownNumber: $("countdownNumber"), flash: $("flash"),
    orderOverlay: $("orderOverlay"), orderGallery: $("orderGallery"), orderHelp: $("orderHelp"),
    orderRetake: $("orderRetake"), orderCancel: $("orderCancel"), orderSave: $("orderSave"),
    dialogOverlay: $("dialogOverlay"), dialogTitle: $("dialogTitle"), dialogText: $("dialogText"), dialogActions: $("dialogActions"),
    toast: $("toast"),
  };

  const SEARCH_GRACE_MS = 4000;  // tempo procurando antes de mostrar "nenhuma câmera"
  const startedAt = Date.now();
  let busy = false;
  let busyAction = "";
  let shootCancelling = false;   // pediu para cancelar, esperando o núcleo parar
  let shootCancelled = false;    // o bullet time atual foi cancelado
  let lastShootAt = 0;           // quando o último disparo começou/terminou (as sessões que chegam logo depois são dele)
  let shootPlan = null;          // plano enviado no último disparo (para explicar recusas)
  let shootMissing = [];         // fotos recusadas no disparo atual: { camera, index, gap }
  let camSettings = [];          // configurações de cada câmera (evento cameraSettings)
  const csPending = new Set();   // "câmera|chave" enviados e ainda sem resposta ("*" = todas)
  const csTest = { capturing: false, has: false, ratios: {} };  // teste rápido do Camera settings; ratios: proporção real medida por câmera no último Match
  let csPoll = 0;                // releitura a cada 3 s com a janela aberta
  let csRenderLater = false;     // chegou leitura nova com uma lista aberta: redesenha ao sair dela
  let cameras = [];              // última lista recebida (inclui as que estão conectando)
  let sessions = [];
  let currentSession = null;
  let playTimer = null;
  const photoCache = {};         // "loja/sessão/arquivo/tamanho" -> Promise<dataURL|null>

  // =================== Ícones ===================
  const ICONS = {
    alert: '<path d="M7 1.8L13 12.2H1L7 1.8z"/><path d="M7 5.6v3"/><path d="M7 10.4v.1"/>',
    minus: '<path d="M3 7h8"/>',
    // Ferramentas da tela "Align photos" (barra dentro da foto grande)
    toolPointer: '<path d="M3 1.8l8 4.5-3.5 1 2.1 3.8-1.5.8-2.100-3.8L3.300 10.800z"/>',
    toolMove: '<path d="M7 1.5v11M1.5 7h11"/><path d="M5.400 3.100L7 1.500l1.600 1.600M5.400 10.900L7 12.500l1.600-1.600M3.100 5.400L1.500 7l1.600 1.600M10.900 5.400L12.500 7l-1.600 1.600"/>',
    toolRotate: '<path d="M11.500 7.200a4.500 4.500 0 1 1-1.500-3.600"/><path d="M10.400 1.500v2.500H7.900"/>',
    toolCanvas: '<rect x="3.500" y="3.500" width="7" height="7" stroke-dasharray="1.6 1.2"/><path d="M1.500 1.500h3v3h-3zM9.500 1.500h3v3h-3zM1.500 9.500h3v3h-3zM9.500 9.500h3v3h-3z" fill="currentColor"/>',
    toolScale: '<path d="M2.500 11.500l9-9"/><path d="M7.500 2.500h4v4M6.500 11.500h-4v-4"/>',
    toolPan: '<path d="M4.600 7.200V3.500a.9.9 0 0 1 1.800 0v3M6.400 6.300V2.700a.9.9 0 0 1 1.800 0v3.600M8.200 6.500V3.500a.9.9 0 0 1 1.800 0v5.200c0 2.200-1.400 3.700-3.500 3.700-1.500 0-2.400-.7-3.200-2L2.200 8.300a.9.9 0 0 1 1.500-1l.9 1.200"/>',
    guideEdges: '<path d="M3.500 3.500h7v7h-7z"/><path d="M1.500 1.500h2v2h-2zM10.500 1.500h2v2h-2zM1.500 10.500h2v2h-2zM10.500 10.500h2v2h-2z"/>',
    grip: '<path d="M5 3l4 4-4 4"/>',
    toolZoom: '<circle cx="6" cy="6" r="3.800"/><path d="M8.800 8.800l3.700 3.700"/>',
    plus: '<path d="M3 7h8M7 3v8"/>',
    swap: '<path d="M2.5 5h8l-2.5-2.5M11.5 9h-8l2.5 2.5"/>',
    lens: '<rect x="1.5" y="2.5" width="11" height="9"/><path d="M1.5 5.5c1.4-1.6 2.3-1.6 3.7 0s2.3 1.6 3.7 0 2.3-1.6 3.6 0M4.5 8.5h5"/>',
    // Modo teatro, como no YouTube: tela com barra embaixo e dois ângulos dentro
    // (para fora = entrar; para dentro = sair)
    // Modo teatro: só as setas (para fora = entrar; para dentro = sair), no botão igual ao da janela Project
    // Framing: ⤢ (setas em diagonal para fora) amplia a prévia; ⤡ (para dentro) volta
    // Align photos (pedaço 2 do Framing): dois quadros sobrepostos, um deles tracejado
    alignPhotos: '<rect x="1.5" y="4.5" width="8" height="6"/><path d="M5 1.5h7.5V7" stroke-dasharray="2 1.5"/>',
    enlargeIn: '<path d="M8 2.5h3.5V6M11.5 2.5L7.5 6.5M6 11.5H2.5V8M2.5 11.5L6.5 7.5"/>',
    enlargeOut: '<path d="M11.5 2.5L7.5 6.5M7.5 3.5v3h3M2.5 11.5L6.5 7.5M6.5 10.5v-3h-3"/>',
    theaterIn: '<path d="M4.5 4L1.5 7l3 3M9.5 4l3 3-3 3"/>',
    theaterOut: '<path d="M1.5 4l3 3-3 3M12.5 4l-3 3 3 3"/>',
    up: '<path d="M3 9l4-4 4 4"/>',
    down: '<path d="M3 5l4 4 4-4"/>',
    left: '<path d="M9 3L5 7l4 4"/>',
    right: '<path d="M5 3l4 4-4 4"/>',
    play: '<path d="M4 2.5v9l7.5-4.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M4 3v8M10 3v8"/>',
    folder: '<path d="M1.5 4.5v7h13v-8.5h-6.5l-1.5-1.5h-5v3z"/>',
    // Sessão: várias fotos empilhadas (a pasta fica só para o projeto)
    session: '<path d="M4.5 2h8v7.5"/><rect x="1.5" y="4.5" width="8.5" height="8" rx=".8"/><path d="M1.5 10.5l2.4-2.4 1.8 1.8 1.3-1.3 3 3"/>',
    expand: '<path d="M2 5V2h3M9 2h3v3M12 9v3H9M5 12H2V9"/>',
    shrink: '<path d="M5 2v3H2M12 5H9V2M9 12V9h3M2 9h3v3"/>',
    trash: '<path d="M2.5 4h9M5.5 4V2.5h3V4M3.5 4l.6 7.5h5.8l.6-7.5"/>',
    photo: '<rect x="1.5" y="2.5" width="11" height="9" rx="1"/><path d="M1.5 10l3.2-3.2 2.3 2.3 1.6-1.6 3.9 3.9"/><circle cx="9.6" cy="5.4" r="1"/>',
    menu: '<path d="M2.5 4h9M2.5 7h9M2.5 10h9"/>',
    close: '<path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/>',
    // Cortina do Split (Match, passo 3): duas setas, para os dois lados
    curtain: '<path d="M4.5 4.5L2 7l2.5 2.5M9.5 4.5L12 7l-2.5 2.5M2 7h10"/>',
  };
  function icon(name, size) {
    const s = size || 14;
    const box = name === "folder" ? "0 0 16 14" : "0 0 14 14";
    return '<svg width="' + s + '" height="' + s + '" viewBox="' + box + '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + "</svg>";
  }

  // =================== Utilitários ===================
  // short: a versão curta (só os números), usada quando falta espaço na barra de cima
  function setStatus(text, kind, short) {
    ui.status.textContent = "";
    ui.status.append(el("span", "st-full", text));
    if (short) ui.status.append(el("span", "st-short", short));
    ui.status.title = short ? text : "";
    ui.status.className = "status status-" + (kind || "idle");
  }

  function stillSearching() {
    return Date.now() - startedAt < SEARCH_GRACE_MS;
  }

  function plural(n, one, many) {
    return n + " " + (n === 1 ? one : many);
  }

  // Números curtos para a barra de cima: 1284 -> "1.3k", 38520 -> "38.5k", 128400 -> "128k"
  function shortNum(n) {
    n = +n || 0;
    const one = (v, unit) => (v < 100 ? String(Math.round(v * 10) / 10) : String(Math.round(v))) + unit;
    if (n < 1000) return String(n);
    if (n < 999500) return one(n / 1000, "k");
    return one(n / 1e6, "M");
  }
  function pad(n) {
    return String(n).padStart(2, "0");
  }

  // Nome do modelo sem "Canon " (cabe melhor nas miniaturas)
  function shortModel(model) {
    return (model || "").replace(/^Canon\s+/i, "");
  }

  // Modelo da câmera pelo apelido (T7_1); se for o único daquele modelo, só o modelo
  function cameraLabel(name, model) {
    const cam = cameras.find((c) => c.name === name);
    const m = model || (cam && cam.model) || "";
    if (!m) return name;
    const sameModel = cameras.filter((c) => c.model === m).length;
    return sameModel > 1 ? m + " (" + name + ")" : m;
  }

  function readyStatus() {
    if (busy) return;
    const ready = cameras.filter((c) => c.connected).length;
    const connecting = cameras.filter((c) => c.state === "connecting").length;
    if (ready && connecting) setStatus(ready + " ready, " + connecting + " connecting", "ok", ready + " + " + connecting);
    else if (ready) setStatus(plural(ready, "camera ready", "cameras ready"), "ok", String(ready));
    else if (connecting) setStatus("Connecting", "busy");
    else if (stillSearching()) setStatus("Looking for cameras", "busy");
    else setStatus("No cameras", "idle");
  }

  // Mensagens do núcleo trazem emojis e espaços do terminal: só para os detalhes técnicos
  function plainText(text) {
    return text.replace(/[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, "")
      .replace(/\s+/g, " ").trim();
  }

  // Rodapé: enquanto algo está em andamento (conectando, disparando, salvando...),
  // mostra o que é com reticências animadas; senão, a última mensagem.
  const DOTS = ["", ".", "..", "..."];
  const activity = { last: "", busyText: "", saving: false, closing: false, step: 0 };
  const BUSY_TEXT = {
    restart: "Restarting camera connections", shoot: "Shooting", identify: "Identifying the camera",
    reorder: "Saving the camera order", orderPhotos: "Taking a photo with each camera",
  };

  function ongoingText() {
    if (activity.closing) return "Closing";
    if (activity.saving) return "Exporting sessions";
    if (busy) return activity.busyText || BUSY_TEXT[busyAction] || "Working";
    const connecting = cameras.filter((c) => c.state === "connecting" && !c.waiting);
    if (connecting.length) return "Connecting " + connecting.map((c) => cameraLabel(c.name, c.model)).join(" and ");
    if (!cameras.length && stillSearching()) return "Looking for cameras";
    return "";
  }

  function renderActivity() {
    const text = ongoingText();
    ui.logLast.innerHTML = '<span></span><span class="dots"></span>';
    ui.logLast.firstChild.textContent = text || activity.last;
    ui.logLast.lastChild.textContent = text ? DOTS[activity.step % DOTS.length] : "";
  }

  setInterval(() => {
    activity.step++;
    if (ongoingText() || ui.logLast.lastChild && ui.logLast.lastChild.textContent) renderActivity();
  }, 400);

  // Atividade: frases para a pessoa + detalhes técnicos (ocultos até marcar a opção)
  function log(text, kind, hint) {
    log.lastText = text; log.lastAt = Date.now();
    const li = document.createElement("li");
    if (kind) li.className = kind;
    const now = new Date();
    li.innerHTML = '<span class="log-time"></span><span class="log-mark"></span><span class="log-text"></span>';
    li.children[0].textContent = pad(now.getHours()) + ":" + pad(now.getMinutes()) + ":" + pad(now.getSeconds());
    li.children[2].textContent = text;
    if (hint) {
      const span = document.createElement("span");
      span.className = "log-hint";
      span.textContent = hint;
      li.children[2].appendChild(span);
    }
    const atBottom = ui.logList.scrollTop + ui.logList.clientHeight >= ui.logList.scrollHeight - 4;
    ui.logList.appendChild(li);
    if (atBottom) ui.logList.scrollTop = ui.logList.scrollHeight;
    if (kind !== "tech") {
      activity.last = text + (hint ? " " + hint : "");
      renderActivity();
    }
  }

  // Aviso no rodapé: fica 2,5 s e some devagar; com o ponteiro em cima, espera; X fecha na
  // hora. opts.kind: "undo" / "redo" mostra a seta correspondente.
  const TOAST_MS = 2500;
  function toast(text, ms, opts) {
    const t = ui.toast, o = opts || {};
    // Etiqueta mono (como as tags da lista): chip sólido "↶ UNDO" / "↷ REDO" + a mensagem contornada
    t.innerHTML = '<span class="toast-kind"><span class="toast-arrow" aria-hidden="true"></span><span class="toast-kind-text"></span></span>'
      + '<span class="toast-body"><span class="toast-text"></span><button class="toast-close" type="button" aria-label="Close">' + icon("close", 11) + '</button></span>';
    const body = o.kind ? text.replace(/^(Undo|Redo):\s*/, "") : text;
    t.querySelector(".toast-text").textContent = body;
    t.querySelector(".toast-arrow").textContent = o.kind === "undo" ? "↶" : o.kind === "redo" ? "↷" : "";
    // Sem undo/redo, o chip diz "Event" (renomear, atualização disponível, avisos…)
    t.querySelector(".toast-kind-text").textContent = o.kind === "undo" ? "Undo" : o.kind === "redo" ? "Redo" : o.warn ? "Warning" : "Event";
    t.classList.toggle("with-arrow", !!o.kind);
    t.classList.toggle("kind-event", !o.kind);
    t.classList.toggle("kind-warn", !!o.warn);  // amarelo: validação, "espere as câmeras"…
    t.classList.toggle("kind-undo", o.kind === "undo");
    t.classList.toggle("kind-redo", o.kind === "redo");
    t.querySelector(".toast-close").addEventListener("click", hideToast);
    t.classList.remove("hidden", "fading");
    // Com o Export aberto, o aviso fica acima do rodapé dele, sem cobrir os botões (decisão do dono, 2026-11-10)
    {
      const foot = !$("exportOverlay").classList.contains("hidden") && document.querySelector("#exportOverlay .export-foot");
      const r = foot ? foot.getBoundingClientRect() : null;
      t.style.bottom = r && r.height ? Math.round(window.innerHeight - r.top + 10) + "px" : "";
    }
    toast.dwell = ms || TOAST_MS;
    armToast();
    // Tudo que o app avisa fica também na Activity (sem repetir quando quem chamou já registrou);
    // opts.silent: só o aviso (ex.: "Nothing to undo" não é um acontecimento)
    if (!o.silent && !(log.lastText === text && Date.now() - (log.lastAt || 0) < 1500))
      log(text, o.kind ? "ok" : (ms && ms >= 8000 ? "error" : ""));
  }
  function armToast() {
    clearTimeout(toast.timer); clearTimeout(toast.fadeTimer);
    toast.timer = setTimeout(() => {
      ui.toast.classList.add("fading");
      toast.fadeTimer = setTimeout(hideToast, 1500);
    }, toast.dwell || TOAST_MS);
  }
  function hideToast() {
    clearTimeout(toast.timer); clearTimeout(toast.fadeTimer);
    ui.toast.classList.add("hidden");
    ui.toast.classList.remove("fading");
  }
  ui.toast.addEventListener("mouseenter", () => { clearTimeout(toast.timer); clearTimeout(toast.fadeTimer); ui.toast.classList.remove("fading"); });
  ui.toast.addEventListener("mouseleave", () => { if (!ui.toast.classList.contains("hidden")) armToast(); });

  // Listas com linhas (janela Project, Switch project…): o Tab entra numa linha só; ↑ ↓ vão para o
  // mesmo controle na linha de cima/de baixo
  const ROVING = [];
  function makeRoving(cfg) {
    cfg.cur = "";
    cfg.controls = cfg.controls || ((row) => [...row.querySelectorAll("input, button, select, textarea")]);
    const live = (row) => cfg.controls(row).filter((x) => !x.disabled);
    const rows = () => { const r = cfg.root(); return r ? cfg.rows(r).filter((row) => live(row).length) : []; };
    cfg.where = (node) => {
      const r = cfg.root();
      if (!node || !r || !r.contains(node)) return null;
      const row = rows().find((x) => x === node || x.contains(node));
      return row ? { id: cfg.id(row), i: cfg.controls(row).indexOf(node) } : null;
    };
    cfg.apply = () => {
      const all = rows();
      const tabRow = all.find((x) => cfg.id(x) === cfg.cur) || all[0];
      all.forEach((x) => cfg.controls(x).forEach((c) => { c.tabIndex = x === tabRow ? 0 : -1; }));
    };
    cfg.focusAt = (id, i) => {
      const row = rows().find((x) => cfg.id(x) === id);
      if (!row) return false;
      const list = cfg.controls(row), ok = live(row);
      let t = list[i] && !list[i].disabled ? list[i] : ok.reduce((b, c) => Math.abs(list.indexOf(c) - i) < Math.abs(list.indexOf(b) - i) ? c : b, ok[0]);
      cfg.cur = id; cfg.apply();
      t.focus();
      t.scrollIntoView({ block: "nearest" });
      return true;
    };
    cfg.move = (pos, step) => {
      const all = rows();
      for (let k = all.findIndex((x) => cfg.id(x) === pos.id) + step; k >= 0 && k < all.length; k += step)
        if (cfg.focusAt(cfg.id(all[k]), pos.i)) { if (cfg.onMove) cfg.onMove(cfg.id(all[k]), pos.i); return; }
    };
    ROVING.push(cfg);
    return cfg;
  }
  document.addEventListener("keydown", (e) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || selectMenu || openMenu || document.querySelector("body > .suggest")) return;
    for (const cfg of ROVING) {
      const pos = cfg.where(document.activeElement);
      if (!pos) continue;
      e.preventDefault(); e.stopImmediatePropagation();
      cfg.move(pos, e.key === "ArrowDown" ? 1 : -1);
      return;
    }
  }, true);
  document.addEventListener("focusin", (e) => {
    for (const cfg of ROVING) { const pos = cfg.where(e.target); if (pos && pos.id !== cfg.cur) { cfg.cur = pos.id; cfg.apply(); } }
  });
  // ---- Desfazer / refazer (Ctrl+Z, Ctrl+Shift+Z; no Mac também com Cmd) ----
  // Cada ação registrada tem um texto e as duas funções (podem devolver uma Promise; false = não deu).
  const history = { undo: [], redo: [] };
  // Tira da pilha do ⌘Z o "apagar" mais recente que combina (o item voltou pela lixeira; não há mais o que desfazer)
  function forgetDelete(match) {
    for (let i = history.undo.length - 1; i >= 0; i--)
      if (history.undo[i].trash && match(history.undo[i].trash)) { history.undo.splice(i, 1); return true; }
    return false;
  }
  function recordAction(action) {
    if (action.camera) ratioWarned = {};  // câmeras mudaram: o aviso "Mixed ratios" pode aparecer de novo
    history.undo.push(action);
    if (history.undo.length > 50) history.undo.shift();
    history.redo.length = 0;
  }
  // Mudanças de câmera são enfileiradas e aplicadas uma a uma; desfazer/refazer em cima de uma
  // mudança ainda em curso espera ela terminar (senão a câmera recebe ordens cruzadas)
  function camerasBusyFor(a) {
    if (!a || !a.camera || typeof csPending === "undefined" || !csPending.size) return false;
    toast("The cameras are still applying the previous change. Try again in a moment.", TOAST_MS, { silent: true, warn: true });
    return true;
  }
  function doUndo() {
    const a = history.undo[history.undo.length - 1];
    if (camerasBusyFor(a)) return;
    history.undo.pop();
    if (!a) { toast("Nothing to undo", TOAST_MS, { silent: true }); return; }
    if (a.camera) ratioWarned = {};
    Promise.resolve(a.undo()).then((ok) => {
      if (ok === false) return;
      history.redo.push(a);
      toast("Undo: " + a.label, TOAST_MS, { kind: "undo" });  // (a Activity recebe a mesma linha)
    });
  }
  function doRedo() {
    const a = history.redo[history.redo.length - 1];
    if (camerasBusyFor(a)) return;
    history.redo.pop();
    if (!a) { toast("Nothing to redo", TOAST_MS, { silent: true }); return; }
    if (a.camera) ratioWarned = {};
    Promise.resolve(a.redo()).then((ok) => {
      if (ok === false) return;
      history.undo.push(a);
      toast("Redo: " + a.label, TOAST_MS, { kind: "redo" });
    });
  }
  // Cmd+` (Mac): próxima janela do app (principal ↔ Live); com Shift, a anterior. Pela tecla física
  // (e.code), para funcionar também nos teclados em que o ` é tecla de acento
  document.addEventListener("keydown", (e) => {
    if (!e.metaKey || e.ctrlKey || e.altKey || e.code !== "Backquote" || typeof window.cycleWindows !== "function") return;
    e.preventDefault(); e.stopImmediatePropagation();
    window.cycleWindows(e.shiftKey ? "1" : "0");
  }, true);
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || (e.key !== "z" && e.key !== "Z" && e.key !== "y")) return;
    // Uma confirmação ou um aviso aberto: nada é desfeito até a janela sumir (decisão do dono, 2026-11-04)
    if (!ui.dialogOverlay.classList.contains("hidden")) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    const tag = e.target.tagName;
    // Dentro de um campo de texto, o desfazer é o do texto (caixas de marcar e botões não)
    if (tag === "TEXTAREA" || (tag === "INPUT" && !["checkbox", "radio", "button", "range"].includes(e.target.type))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    // Janela de digitar um nome aberta (fora do campo): também não desfaz nada do app
    if (!$("promptOverlay").classList.contains("hidden")) return;
    // Janela Match automatically (passos 1 e 3): desfaz as escolhas feitas nela (caixas e valores)
    if (typeof csMatchHistoryActive === "function" && csMatchHistoryActive()) { if (e.key === "y" || e.shiftKey) csMatchRedo(); else csMatchUndo(); return; }
    // Align cameras, passo 2: desfaz o último clique de marca (ou a marcação que acabou de ser feita)
    if (typeof alUndoActive === "function" && alUndoActive()) { if (e.key === "y" || e.shiftKey) alRedo(); else alUndo(); return; }
    if (e.key === "y" || e.shiftKey) doRedo(); else doUndo();
  }, true);

  function dialog(title, text, actions, extra) {
    ui.dialogTitle.textContent = title;
    ui.dialogText.textContent = text;
    ui.dialogActions.innerHTML = "";
    // Conteúdo extra abaixo do texto (ex.: as outras proporções no aviso "Mixed ratios")
    const oldExtra = ui.dialogText.parentElement.querySelector(".dialog-extra");
    if (oldExtra) oldExtra.remove();
    if (extra) { extra.classList.add("dialog-extra"); ui.dialogText.after(extra); }
    ui.dialogText.parentElement.classList.toggle("rig-dialog", !!(extra && extra.classList.contains("rig-diff")));  // (o aviso do rig é mais largo)
    actions.forEach((a) => {
      const b = document.createElement("button");
      b.className = "btn " + (a.danger ? "btn-danger" : a.primary ? "btn-primary" : a.link ? "btn-link" : "btn-secondary") + (a.left ? " btn-left" : "");
      b.textContent = a.label;
      if (a.cancel) b.dataset.cancel = "1";  // (o botão que o Esc e o clique fora acionam, quando não é o "Cancel")
      b.addEventListener("click", () => { if (!a.keep) ui.dialogOverlay.classList.add("hidden"); a.onClick && a.onClick(); });
      ui.dialogActions.appendChild(b);
    });
    ui.dialogOverlay.classList.remove("hidden");
  }

  function sessionLabel(name) {
    // "2026-10-10_18-46-12_AB12_session_01" -> { date: "Oct 10, 18:46:12", detail: "Session 1" }
    const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:_[A-Z0-9]+_session_(\d+))?/.exec(name);
    if (!m) return { date: name, time: "", detail: "" };
    const date = new Date(+m[1], +m[2] - 1, +m[3]);
    return {
      date: date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ", " + m[4] + ":" + m[5] + ":" + m[6],  // com segundos: sessões no mesmo minuto
      time: m[4] + ":" + m[5] + ":" + m[6],
      detail: m[7] ? "Session " + (+m[7]) : "",
    };
  }

  function intValue(input, min, fallback) {
    const n = parseInt(input.value, 10);
    return Number.isFinite(n) && n >= min ? n : fallback;
  }

  // Campos do disparo: só números inteiros, até 999 (o Mac deixava digitar letras).
  // Vazio ou abaixo do mínimo volta ao padrão ao sair do campo; setas ↑ ↓ somam 1.
  [[ui.countdown, 0, 0], [ui.sessions, 1, 1], [ui.downloadWait, 1, 10]].forEach(([input, min, fallback]) => {
    input.addEventListener("input", () => {
      const digits = input.value.replace(/\D/g, "").slice(0, 3);
      if (digits !== input.value) input.value = digits;
    });
    input.addEventListener("blur", () => { input.value = String(intValue(input, min, fallback)); rigPanelSave(); });
    input.addEventListener("change", () => rigPanelSave());
    input.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const value = intValue(input, min, min) + (e.key === "ArrowUp" ? 1 : -1);
      input.value = String(Math.min(999, Math.max(min, value)));
    });
  });

  function photo(loader, store, session, file, size) {
    const key = store + "/" + session + "/" + file + "/" + size;
    if (!photoCache[key]) photoCache[key] = Promise.resolve(loader(session, file, size));
    return photoCache[key];
  }
  const sessionPhoto = (s, f, size) => photo(window.getPhoto, "sessions", s, f, size);
  // A sessão que está na tela: as fotos e as medidas dela passam na frente das outras na fila do programa (a prévia
  // do Export esperava a lista inteira de sessões carregar: gravação do dono, 2026-11-26)
  let hurriedSession = null;
  function photoHurry(name) {
    name = name || "";
    if (name === hurriedSession || typeof window.photoHurry !== "function") return;
    hurriedSession = name;
    try { window.photoHurry(name); } catch (e) {}
  }
  // Sempre a original, mesmo com as editadas ligadas: o Framing e o Align photos do Export são escolhidos em cima dela
  const sessionPhotoOriginal = (s, f, size) => photo((a, b, c) => window.getPhoto(a, f, c, "original"), "sessions", s, f + "|original", size);
  const orderPhoto = (s, f, size) => photo(window.getOrderPhoto, "order", s, f, size);

  // =================== Galeria: carrossel + foto grande ===================
  // Usada nas sessões e no "Reorder by photo". Com draggable, as miniaturas podem
  // ser arrastadas para mudar a ordem.
  // Triângulo de alerta (proporção da foto diferente da informada)
  const ALERT_SVG = "<svg width='14' height='14' viewBox='0 0 16 16' aria-hidden='true'><path d='M8 1.5 15 14H1z' fill='none' stroke='currentColor' stroke-width='1.5' stroke-linejoin='round'/><path d='M8 6v4' stroke='currentColor' stroke-width='1.6' stroke-linecap='round'/><circle cx='8' cy='12' r='.9' fill='currentColor'/></svg>";
  // Texto da explicação do alerta de proporção (o mesmo na célula Ratio e na miniatura)
  function ratioWhy(ratio) {
    return "The last test shot from this camera came out " + ratio.shot + ", but the camera reports " + ratio.reported + ". The app sets what the camera accepts over USB; a setting in the camera menu may still change the shape of the photo. Check the aspect ratio in the camera menu, then take a new test shot.";
  }
  function Gallery(root, opts) {
    root.innerHTML =
      '<div class="gallery-head"><div><div class="gallery-title"></div><div class="gallery-sub"></div></div><div class="gallery-actions"></div></div>' +
      '<div class="carousel-wrap"><ol class="carousel"></ol><div class="drop-marker hidden"></div></div>' +
      '<div class="stage"><img alt=""><div class="stage-caption hidden"></div><div class="stage-message hidden"></div><div class="stage-tools"></div></div>';
    let draggable = !!opts.draggable;
    root.classList.toggle("draggable", draggable);

    const el = {
      title: root.querySelector(".gallery-title"), sub: root.querySelector(".gallery-sub"),
      actions: root.querySelector(".gallery-actions"), carousel: root.querySelector(".carousel"),
      wrap: root.querySelector(".carousel-wrap"), marker: root.querySelector(".drop-marker"),
      img: root.querySelector(".stage img"), caption: root.querySelector(".stage-caption"),
      message: root.querySelector(".stage-message"),
    };
    let items = [];
    let index = 0;
    let drag = null;
    // Várias fotos (Shift+← → ou Shift+clique): um intervalo a partir da âncora
    let multi = new Set(), anchor = 0;

    function badge(item, i) {
      return pad(draggable ? i + 1 : item.order || i + 1);
    }

    function render() {
      el.carousel.innerHTML = "";
      items.forEach((item, i) => el.carousel.appendChild(frame(item, i)));
      markSelected(false);
    }

    function frame(item, i) {
      const li = document.createElement("li");
      li.className = "frame";
      // Miniatura só com o número; o nome da câmera aparece na foto grande
      li.innerHTML = '<div class="frame-img"><span class="frame-badge"></span></div>';
      li.querySelector(".frame-badge").textContent = badge(item, i);
      li.title = item.title + (item.subtitle ? " · " + item.subtitle : "");
      const img = li.querySelector(".frame-img");
      if (item.file && item.previewable) {
        opts.load(item, 320).then((url) => {
          if (!url) return;
          img.style.backgroundImage = "url(" + url + ")";
          // Miniatura com a proporção da foto (foto inteira, em pé ou deitada)
          if (opts.fitThumbs) {
            const probe = new Image();
            probe.onload = () => {
              img.style.setProperty("--ar", probe.naturalWidth + " / " + probe.naturalHeight);
            };
            probe.src = url;
          }
        });
      } else {
        // Sem prévia: mostra o tipo do arquivo (ex.: "TIF"), ou nada se a câmera não mandou foto
        img.appendChild(document.createTextNode(item.file ? item.file.split(".").pop().toUpperCase() : ""));
      }
      appBadge(li, item);

      // Clique: Shift marca o intervalo, Cmd/Ctrl marca ou desmarca uma; segurar e arrastar muda a ordem
      // (todas as marcadas vão juntas)
      // Vale a tecla apertada ao pressionar o botão do mouse (soltar o Cmd/Shift antes não muda o clique)
      li.addEventListener("pointerdown", (e) => { downMods = { li, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey }; if (e.shiftKey || e.metaKey || e.ctrlKey) e.preventDefault(); });
      li.addEventListener("click", (ev) => {
        const e = downMods && downMods.li === li ? downMods : ev;
        downMods = null;
        if (suppressClick) { suppressClick = false; return; }  // o clique que fecha um arraste não seleciona
        const many = opts.multi || draggable;
        if (e.shiftKey && many) extendTo(i);
        else if ((e.metaKey || e.ctrlKey) && many) toggleAt(i);
        else select(i);
        if (opts.onPick) opts.onPick();
      });
      if (draggable || opts.freeDrag) li.addEventListener("pointerdown", (e) => onFreeDown(e, li, i));
      if (opts.onContext) li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        // Clique numa das fotos marcadas: o menu age em todas (a marcação fica)
        if (multi.size > 1 && multi.has(i)) { index = i; markSelected(false); showLarge(); } else select(i);
        opts.onContext(e);
      });
      return li;
    }

    // Canto de baixo à direita da miniatura: as etiquetas ficam lado a lado ("LR" à direita da proporção)
    function frameCorner(li) {
      const img = li.querySelector(".frame-img");
      let c = img.querySelector(".frame-corner");
      if (!c) { c = document.createElement("span"); c.className = "frame-corner"; img.appendChild(c); }
      return c;
    }
    // Etapa 20: "LR" / "PS" no canto da miniatura enquanto a foto está no Lightroom Classic ou no Photoshop
    function appBadge(li, item) {
      if (!opts.appBadge) return;
      const img = li.querySelector(".frame-img");
      const old = img.querySelector(".frame-app");
      const v = item ? opts.appBadge(item) : "";
      if (!v) { if (old) old.remove(); return; }
      const b = old || document.createElement("span");
      b.className = "frame-app";
      // A bolinha âmbar da etiqueta "In Lightroom" da sessão, igual: pulsa com o Lightroom aberto no catálogo dela
      // (pedido do dono, 2026-11-06)
      b.innerHTML = "<i class=\"edit-dot\"></i>";
      b.appendChild(document.createTextNode(v));
      b.classList.toggle("live", !!(opts.appLive && opts.appLive(item)));
      b.title = v === "PS" ? "Sent to Photoshop: save there to bring the edited photo here" : "In Lightroom Classic";
      if (!old) frameCorner(li).appendChild(b);  // à direita da etiqueta da proporção
    }
    // A mesma bolinha na legenda da prévia grande, quando a foto mostrada está no outro programa
    function largeDot() {
      if (!opts.appBadge || !el.caption) return;
      const item = items[index];
      const v = item ? opts.appBadge(item) : "";
      let d = el.caption.querySelector(".caption-app");
      if (!v) { if (d) d.remove(); return; }
      if (!d) { d = document.createElement("span"); d.className = "caption-app"; d.innerHTML = "<i class=\"edit-dot\"></i>"; el.caption.insertBefore(d, el.caption.children[1] || null); }
      d.classList.toggle("live", !!(opts.appLive && opts.appLive(item)));
      d.title = v === "PS" ? "Open in Photoshop" : "In Lightroom Classic";
    }
    function markSelected(scroll) {
      [...el.carousel.children].forEach((li, i) => {
        li.classList.toggle("selected", i === index); li.classList.toggle("multi", multi.size > 1 && multi.has(i));
        // Foto que saiu numa proporção diferente da informada: a seleção fica âmbar tracejada (a etiqueta continua só o número)
        if (opts.warnItem) {
          const warn = !!opts.warnItem(items[i]);
          li.classList.toggle("ratio-warn", warn);
          // Ícone de alerta no canto da miniatura, com a explicação instantânea (data-itip)
          let a = li.querySelector(".frame-alert");
          if (warn && !a) {
            a = document.createElement("span");
            a.className = "frame-alert";
            a.innerHTML = ALERT_SVG;
            a.tabIndex = 0;
            a.setAttribute("role", "img");
            li.querySelector(".frame-img").appendChild(a);
          }
          if (warn) { const why = opts.warnTip ? opts.warnTip(items[i]) : ""; a.dataset.itip = why; a.setAttribute("aria-label", why); }
          else if (a) a.remove();
          // Etiqueta de texto no canto (ex.: "16:9" na sessão com proporções misturadas)
          const text = warn && opts.warnLabel ? opts.warnLabel(items[i]) : "";
          let lab = li.querySelector(".frame-ratio");
          if (text && !lab) { lab = document.createElement("span"); lab.className = "frame-ratio"; frameCorner(li).prepend(lab); }
          if (text) lab.textContent = text; else if (lab) lab.remove();
          if (a && text) a.remove();  // a etiqueta substitui o ícone
        }
      });
      const active = el.carousel.children[index];
      if (scroll && active) active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    function message(text) {
      el.message.textContent = text;
      el.message.classList.toggle("hidden", !text);
    }

    function showLarge() {
      const item = items[index];
      if (!item) {
        el.img.removeAttribute("src");
        el.caption.classList.add("hidden");
        return;
      }
      el.caption.innerHTML = "<b></b><span></span><span class=\"caption-file\"></span>";
      el.caption.children[0].textContent = badge(item, index);
      el.caption.children[1].textContent = item.title + (item.subtitle ? " · " + item.subtitle : "");
      // Nome do(s) arquivo(s) com a extensão (RAW e JPEG da mesma câmera aparecem juntos)
      const files = item.files ? item.files.map((f) => f.file) : item.file ? [item.file] : [];
      el.caption.children[2].textContent = files.join("  +  ");
      el.caption.children[2].classList.toggle("hidden", !files.length);
      el.caption.classList.remove("hidden");
      largeDot();

      if (!item.file) { el.img.removeAttribute("src"); return message("This camera did not send a photo."); }
      if (!item.previewable) { el.img.removeAttribute("src"); return message("No preview for this file type (" + item.file + ")."); }
      message(el.img.getAttribute("src") ? "" : "Loading");
      const wanted = item;
      opts.load(item, 1600).then((url) => {
        if (items[index] !== wanted) return;
        if (url) { el.img.src = url; message(""); }
        else { el.img.removeAttribute("src"); message("Could not open " + item.file + "."); }
      });
      // Pré-carrega as próximas para a reprodução ficar fluida
      for (let k = 1; k <= 2 && items.length > 1; k++) {
        const next = items[(index + k) % items.length];
        if (next.file && next.previewable) opts.load(next, 1600);
      }
    }

    if (opts.onContext) root.querySelector(".stage img").addEventListener("contextmenu", (e) => { if (items[index]) { e.preventDefault(); opts.onContext(e); } });
    function select(i, scroll) {
      if (!items.length) return;
      index = (i + items.length) % items.length;
      multi = new Set(); anchor = index;
      markSelected(scroll !== false);  // (o play passa false: marca a miniatura sem rolar a fileira)
      showLarge();
    }
    function extendTo(i) {
      if (!items.length) return;
      if (!multi.size) { multi = new Set([index]); anchor = index; }
      index = Math.max(0, Math.min(items.length - 1, i));  // sem dar a volta
      multi = new Set();
      for (let k = Math.min(anchor, index); k <= Math.max(anchor, index); k++) multi.add(k);
      markSelected(true);
      showLarge();
    }

    // ----- Arrastar para reordenar -----
    function others() {
      return [...el.carousel.children].filter((li) => !li.classList.contains("dragging"));
    }

    function insertionIndex(x) {
      return others().filter((li) => {
        const r = li.getBoundingClientRect();
        return r.left + r.width / 2 < x;
      }).length;
    }

    function showMarker(target) {
      const list = others();
      const wrapRect = el.wrap.getBoundingClientRect();
      let x;
      if (!list.length) x = 0;
      else if (target < list.length) x = list[target].getBoundingClientRect().left - 5;
      else x = list[list.length - 1].getBoundingClientRect().right + 5;
      el.marker.style.left = (x - wrapRect.left) + "px";
      el.marker.classList.remove("hidden");
    }

    function move(from, to, free, dropRect) { moveMany([from], to, free, dropRect); }
    // Leva as fotos das posições "picks" (em ordem) para a vaga "slot" entre as que ficam
    function moveMany(picks, slot, free, dropRect) {
      picks = picks.filter((k) => k >= 0 && k < items.length).sort((a, b) => a - b);
      const picked = picks.map((k) => items[k]);
      const rest = items.filter((_, k) => !picks.includes(k));
      slot = Math.max(0, Math.min(rest.length, slot));
      const next = rest.slice(0, slot).concat(picked, rest.slice(slot));
      if (!picked.length || next.every((it, k) => it === items[k])) { if (picks.length === 1) select(picks[0]); return; }
      // Onde cada miniatura estava: depois de redesenhar, as que mudaram de lugar deslizam até o novo
      // (como nas câmeras); a arrastada sai de onde foi solta
      const was = rectsBy((it) => it);
      if (dropRect) picked.forEach((it) => was.set(it, dropRect));
      const before = items.slice();
      items = next;
      index = slot;
      if (picked.length > 1) { multi = new Set(picked.map((_, k) => slot + k)); anchor = slot; } else { multi = new Set(); anchor = index; }
      // Arraste fora do modo Reorder: a ordem nova vale na hora (os números das miniaturas também)
      if (free) items.forEach((it, k) => { it.order = k + 1; });
      render();
      slideFrom(was, (it) => it);
      showLarge();
      markSelected(true);
      if (free) { if (opts.onFreeReorder) opts.onFreeReorder(items); }
      else if (opts.onReorder) opts.onReorder(items, before);
    }
    // Posição de cada miniatura na tela, pela chave do item
    function rectsBy(key) {
      const m = new Map();
      [...el.carousel.children].forEach((li, k) => { if (items[k]) m.set(key(items[k]), li.getBoundingClientRect()); });
      return m;
    }
    // Depois de redesenhar: cada miniatura que mudou de lugar desliza da posição antiga até a nova
    function slideFrom(was, key) {
      [...el.carousel.children].forEach((li, k) => {
        const r0 = items[k] && was.get(key(items[k]));
        if (!r0 || !li.animate) return;
        const r1 = li.getBoundingClientRect();
        const dx = r0.left - r1.left, dy = r0.top - r1.top;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1) li.animate([{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }], { duration: 220, easing: "ease-out" });
      });
    }
    // Troca os itens por outros com as mesmas chaves (ex.: os mesmos arquivos depois de renomeados):
    // na mesma ordem, nada se redesenha; em outra ordem, as miniaturas deslizam até o lugar novo.
    // Devolve false quando as chaves não batem (quem chamou redesenha do jeito normal)
    function morph(list, key) {
      const a = items.map(key), b = list.map(key);
      if (a.length !== b.length || a.slice().sort().join("|") !== b.slice().sort().join("|")) return false;
      const cur = key(items[index]), marked = new Set([...multi].map((k) => key(items[k])));
      if (a.join("|") === b.join("|")) { items = list.slice(); return true; }
      const was = rectsBy(key);
      items = list.slice();
      index = Math.max(0, b.indexOf(cur));
      multi = new Set(b.map((k, i) => (marked.has(k) ? i : -1)).filter((i) => i >= 0));
      if (multi.size < 2) multi = new Set();
      anchor = index;
      render();
      slideFrom(was, key);
      showLarge();
      return true;
    }
    // Setas do modo Reorder: a foto (ou o grupo marcado) anda uma casa
    function moveSelected(delta) {
      const picks = multi.size > 1 ? [...multi].sort((a, b) => a - b) : [index];
      const before = picks[0];  // quantas das que ficam estão antes do grupo
      moveMany(picks, before + delta, false);
    }
    function toggleAt(i) {
      if (!items.length) return;
      if (!multi.size) multi = new Set([index]);
      if (multi.has(i) && multi.size > 1) { multi.delete(i); index = Math.min(...multi); }
      else { multi.add(i); index = i; }
      anchor = i;
      markSelected(true);
      showLarge();
    }

    // ----- Arrastar sem o modo Reorder: para o lado (muda a ordem) ou para um alvo de fora (a lixeira) -----
    // Uma cópia da miniatura segue o ponteiro; com várias marcadas, vão todas (só para o alvo de fora)
    let free = null, suppressClick = false, downMods = null;
    function onFreeDown(e, li, i) {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || (!draggable && opts.canDrag && !opts.canDrag())) return;
      if (free) endFree(true);
      const picks = multi.size > 1 && multi.has(i) ? [...multi].sort((a, b) => a - b) : [i];
      free = { li, i, picks, x: e.clientX, y: e.clientY, moved: false, ghost: null, over: null, slot: null };
      li.setPointerCapture(e.pointerId);
      li.onpointermove = onFreeMove;
      li.onpointerup = () => endFree(false);
      li.onpointercancel = () => endFree(true);
      li.onlostpointercapture = () => { if (free && free.li === li && !free.ending) endFree(true); };
    }
    function onFreeMove(e) {
      const d = free;
      if (!d) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.moved && Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (!d.moved) {
        d.moved = true;
        const frames = [...el.carousel.children];
        d.nodes = d.picks.map((k) => frames[k]).filter(Boolean);
        d.nodes.forEach((n) => n.classList.add("dragging"));
        const r = d.li.getBoundingClientRect();
        d.ghost = d.li.cloneNode(true);
        d.ghost.className = "frame frame-ghost" + (d.picks.length > 1 ? " stack" : "");
        Object.assign(d.ghost.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
        if (d.picks.length > 1) d.ghost.appendChild(Object.assign(document.createElement("span"), { className: "frame-ghost-count", textContent: d.picks.length + " photos" }));
        document.body.appendChild(d.ghost);
        document.body.classList.add("photo-drag");
        if (opts.onDragStart && !draggable) opts.onDragStart();
      }
      d.ghost.style.transform = "translate(" + dx + "px," + dy + "px)";
      // No modo Reorder só muda a ordem (a lixeira não recebe)
      const t = opts.dropTarget && !draggable ? opts.dropTarget(e.clientX, e.clientY) : null;
      if (d.over !== t) {
        if (d.over) d.over.classList.remove("drop-ok");
        if (t) t.classList.add("drop-ok");
        d.over = t;
      }
      // Mudar a ordem: fotos de câmera, com o ponteiro na altura das miniaturas (no modo Reorder, em qualquer altura)
      const cr = el.carousel.getBoundingClientRect();
      const movable = d.picks.every((k) => items[k] && items[k].movable !== false);
      if (!t && movable && (draggable || (e.clientY > cr.top - 50 && e.clientY < cr.bottom + 50))) {
        if (e.clientX < cr.left + 40) el.carousel.scrollLeft -= 12;
        if (e.clientX > cr.right - 40) el.carousel.scrollLeft += 12;
        d.slot = insertionIndex(e.clientX);
        showMarker(d.slot);
      } else {
        d.slot = null;
        el.marker.classList.add("hidden");
      }
    }
    function endFree(cancel) {
      const d = free;
      if (!d) return;
      d.ending = true;
      free = null;
      d.li.onpointermove = d.li.onpointerup = d.li.onpointercancel = d.li.onlostpointercapture = null;
      if (d.nodes) d.nodes.forEach((n) => n.classList.remove("dragging"));
      const ghostRect = d.ghost ? d.ghost.getBoundingClientRect() : null;
      if (d.ghost) d.ghost.remove();
      if (d.over) d.over.classList.remove("drop-ok");
      el.marker.classList.add("hidden");
      document.body.classList.remove("photo-drag");
      if (opts.onDragEnd) opts.onDragEnd();
      if (!d.moved) return;  // clique: quem trata é o "click"
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
      if (cancel) return;
      if (d.over && opts.onDropOut) { opts.onDropOut(d.over, d.picks); return; }
      if (d.slot !== null) moveMany(d.picks, d.slot, !draggable, ghostRect);
    }

    return {
      setDraggable(value) {
        draggable = !!value;
        root.classList.toggle("draggable", draggable);
        render();
      },
      setHead(title, sub, tag) { el.title.textContent = title || ""; if (tag) el.title.appendChild(tag); el.sub.textContent = sub || ""; },
      refreshMarks() { markSelected(false); },  // (a proporção medida chegou depois das fotos)
      refreshBadges() { [...el.carousel.children].forEach((li, i) => appBadge(li, items[i])); largeDot(); },
      setActions(nodes) { el.actions.innerHTML = ""; nodes.forEach((n) => el.actions.appendChild(n)); },
      // Botões sobre a foto grande (canto superior direito)
      setStageTools(nodes) {
        const tools = root.querySelector(".stage-tools");
        tools.innerHTML = "";
        nodes.forEach((n) => tools.appendChild(n));
      },
      setItems(list, selectIndex) {
        items = list.slice();
        multi = new Set();
        index = Math.min(selectIndex || 0, Math.max(0, items.length - 1));
        el.img.removeAttribute("src");
        render();
        // Outra sessão (começa da primeira foto): a fileira volta ao início, mesmo que a anterior tivesse sido rolada
        if (!selectIndex) el.carousel.scrollTo({ left: 0, behavior: "instant" });
        showLarge();
        if (!items.length) message("");
      },
      message,
      select,
      next(scroll) { select(index + 1, scroll); },
      prev(scroll) { select(index - 1, scroll); },
      extendTo,
      get selection() { return multi.size > 1 ? [...multi].sort((a, b) => a - b) : [index]; },
      get dragging() { return !!free; },
      moveSelected,
      morph,
      // Volta a uma ordem anterior dos mesmos itens (Desfazer no Reorder by photo), deslizando
      setOrder(list) { return morph(list, (it) => it.name || it.group || it.file); },
      get items() { return items; },
      get index() { return index; },
    };
  }

  function button(label, onClick, opts) {
    const b = document.createElement("button");
    const o = opts || {};
    b.className = "btn btn-small " + (o.kind || "btn-secondary") + (o.icon && !label ? " btn-icon" : "");
    b.innerHTML = o.icon ? icon(o.icon) : "";
    if (label) b.appendChild(document.createTextNode(label));
    if (o.title) { b.title = o.title; b.setAttribute("aria-label", o.title); }
    b.addEventListener("click", onClick);
    return b;
  }

  // =================== Câmeras (tempo real) ===================
  function placedCameras() {
    return cameras.filter((c) => c.order > 0);
  }

  // ---- Teclado na lista de câmeras (a mesma lógica do Camera settings) ----
  // O Tab passa só pelos botões de uma linha (a última usada, ou a primeira); ↑ ↓ vão para o mesmo
  // botão na câmera de cima/de baixo.
  let camTabRow = "";
  const camBtnKey = (b) => b.title || b.getAttribute("aria-label") || b.textContent.trim();
  function camRowButtons(li) { return [...li.querySelectorAll(".camera-actions button")]; }
  function camKeyOf(node) {
    const li = node && node.closest && node.closest("#" + ui.cameraList.id + " li[data-name]");
    if (!li || node.tagName !== "BUTTON") return null;
    return { name: li.dataset.name, key: camBtnKey(node), index: camRowButtons(li).indexOf(node) };
  }
  function camRows() { return [...ui.cameraList.querySelectorAll("li[data-name]")].filter((li) => camRowButtons(li).length); }
  function camRoving() {
    const rows = camRows();
    const row = rows.find((li) => li.dataset.name === camTabRow) || rows[0];
    rows.forEach((li) => camRowButtons(li).forEach((b) => { b.tabIndex = li === row ? 0 : -1; }));
  }
  function camFocus(name, key, index) {
    const li = camRows().find((x) => x.dataset.name === name);
    if (!li) return false;
    const list = camRowButtons(li), live = list.filter((b) => !b.disabled);
    if (!live.length) return false;
    // O mesmo botão; se estiver desligado (ex.: Move up na primeira), o mais próximo
    let t = list.find((b) => camBtnKey(b) === key && !b.disabled);
    if (!t) t = live.reduce((best, b) => Math.abs(list.indexOf(b) - index) < Math.abs(list.indexOf(best) - index) ? b : best, live[0]);
    camTabRow = name;
    camRoving();
    t.focus({ preventScroll: false });
    return true;
  }
  document.addEventListener("focusin", (e) => {
    const k = camKeyOf(e.target);
    if (k && k.name !== camTabRow) { camTabRow = k.name; camRoving(); }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const k = camKeyOf(document.activeElement);
    if (!k) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const rows = camRows();
    const step = e.key === "ArrowDown" ? 1 : -1;
    for (let i = rows.findIndex((li) => li.dataset.name === k.name) + step; i >= 0 && i < rows.length; i += step)
      if (camFocus(rows[i].dataset.name, k.key, k.index)) return;
  }, true);

  function renderCameras() {
    if (typeof renderTiming === "function") setTimeout(renderTiming, 0);
    // Onde cada linha estava: depois de redesenhar, as que mudaram de lugar deslizam até o novo
    const was = {};
    ui.cameraList.querySelectorAll("li[data-name]").forEach((li) => { if (li.dataset.name) was[li.dataset.name] = li.getBoundingClientRect().top; });
    // Foco do teclado numa linha: volta para o mesmo botão da mesma câmera depois de redesenhar
    const focusWas = camKeyOf(document.activeElement);
    ui.cameraList.innerHTML = "";
    const placed = placedCameras();
    const empty = cameras.length === 0;
    ui.searching.classList.toggle("hidden", !empty || !stillSearching());
    ui.noCameras.classList.toggle("hidden", !empty || stillSearching());

    placed.forEach((cam, index) => ui.cameraList.appendChild(cameraRow(cam, index, placed.length)));
    cameras.filter((c) => c.order === 0).forEach((cam) => ui.cameraList.appendChild(cameraRow(cam, -1, placed.length)));
    camRoving();
    if (focusWas) camFocus(focusWas.name, focusWas.key, focusWas.index);
    $("cameraCount").textContent = cameras.length;
    $("cameraCount").classList.toggle("hidden", cameras.length === 0);
    fitCameraList();
    ui.cameraList.querySelectorAll("li[data-name]").forEach((li) => {
      const top = was[li.dataset.name];
      if (top === undefined || !li.animate) return;
      const d = top - li.getBoundingClientRect().top;
      if (Math.abs(d) > 1) li.animate([{ transform: "translateY(" + d + "px)" }, { transform: "none" }], { duration: 220, easing: "ease-out" });
    });
    updateButtons();
  }

  // Lista que rola: espaço entre a barra de rolagem e as câmeras
  function fitCameraList() {
    const list = ui.cameraList;
    list.classList.toggle("scrolling", list.scrollHeight > list.clientHeight + 1);
  }
  if (window.ResizeObserver) new ResizeObserver(() => fitCameraList()).observe(ui.cameraList);
  function cameraRow(cam, index, placedCount) {
    const state = cam.state || (cam.connected ? "connected" : "disconnected");

    const li = document.createElement("li");
    li.className = "camera is-" + state;

    const order = document.createElement("div");
    order.className = "camera-order";
    order.textContent = cam.order ? pad(cam.order) : "";

    const info = document.createElement("div");
    info.style.minWidth = "0";
    const model = document.createElement("div");
    model.className = "camera-model";
    model.innerHTML = '<span class="dot dot-' + state + '"></span>';
    model.appendChild(document.createTextNode(cam.model || cam.name));
    const meta = document.createElement("div");
    meta.className = "camera-meta";
    const stateText =
      state === "connected" ? "Ready"
      : state === "stuck" ? "Not responding. Turn it off and on"
      : state === "connecting" && cam.waiting ? "Waiting for another camera"
      : state === "connecting" ? "Connecting" + (cam.seconds >= 2 ? ", " + cam.seconds + " s" : "")
      : "Disconnected, turn it on to reconnect";
    // Câmera que o USB já mostra e o SDK ainda não: ainda sem nome (T7_1...)
    meta.innerHTML = (cam.name ? '<span></span> · ' : "") + '<span class="state-' + state + '"></span>';
    if (cam.name) meta.firstChild.textContent = cam.name;
    meta.lastChild.textContent = stateText;
    info.append(model, meta);

    if (!cam.compatible) {
      const warn = document.createElement("div");
      warn.className = "camera-warning";
      warn.textContent = "Not on Canon's compatibility list. It may not work correctly.";
      info.appendChild(warn);
    }
    // Configurações: diferente das outras, ou só dá para ajustar na câmera
    const tag = state === "connected" ? cameraSettingsTag(cam.name) : null;
    if (tag) {
      const t = document.createElement("div");
      t.innerHTML = '<span class="cs-tag ' + tag.cls + '"></span>';
      t.firstChild.textContent = tag.text;
      if (tag.title) t.firstChild.title = tag.title;
      info.appendChild(t);
    }

    const actions = document.createElement("div");
    actions.className = "camera-actions";
    if (index >= 0) {
      actions.append(
        smallButton(button("Identify", () => window.identify(cam.name), { title: "Half-press the shutter of this camera" }), state !== "connected", true),
        smallButton(button("", () => moveCamera(cam, -1), { icon: "up", title: "Move up" }), index === 0),
        smallButton(button("", () => moveCamera(cam, +1), { icon: "down", title: "Move down" }), index === placedCount - 1)
      );
    }

    li.append(order, info, actions);
    li.dataset.name = cam.name || "";
    // Arrastar para mudar a ordem (só as câmeras que já têm posição)
    if (index >= 0) {
      li.dataset.placed = "1";
      li.classList.toggle("can-drag", !busy);
      li.addEventListener("pointerdown", (e) => camPointerDown(e, li));
    }
    return li;
  }

  // ----- Arrastar câmeras para reordenar -----
  let camDrag = null;
  function placedRows() { return [...ui.cameraList.querySelectorAll("li.camera[data-placed='1']")]; }
  function camPointerDown(e, li) {
    if (e.button !== 0 || busy || e.target.closest("button")) return;
    e.preventDefault();  // sem seleção de texto pelo caminho do arraste
    camDrag = { li, y: e.clientY, moved: false, scroll: ui.cameraList.scrollTop };
    li.setPointerCapture(e.pointerId);
    li.onpointermove = camPointerMove;
    li.onpointerup = (ev) => camEndDrag(camDrag && camDrag.moved ? camInsertion(ev.clientY) : null);
    li.onpointercancel = () => camEndDrag(null);
  }
  function camInsertion(y) {
    return placedRows().filter((li) => {
      if (li === camDrag.li) return false;
      const r = li.getBoundingClientRect();
      return r.top + r.height / 2 < y;
    }).length;
  }
  function camPointerMove(e) {
    const d = camDrag;
    if (!d) return;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dy) < 6) return;
    d.moved = true;
    d.li.classList.add("dragging");
    // Rola a lista quando o arraste chega perto de cima ou de baixo
    const list = ui.cameraList, r = list.getBoundingClientRect();
    if (e.clientY < r.top + 30) list.scrollTop -= 10;
    if (e.clientY > r.bottom - 30) list.scrollTop += 10;
    d.li.style.transform = "translateY(" + (dy + list.scrollTop - d.scroll) + "px)";
    const others = placedRows().filter((li) => li !== d.li);
    const target = camInsertion(e.clientY);
    let marker = list.querySelector(".camera-drop");
    if (!marker) { marker = document.createElement("div"); marker.className = "camera-drop"; list.appendChild(marker); }
    const top = !others.length ? 0 : target < others.length ? others[target].offsetTop - 5
      : others[others.length - 1].offsetTop + others[others.length - 1].offsetHeight + 3;
    marker.style.top = top + "px";
  }
  function camEndDrag(target) {
    const d = camDrag;
    camDrag = null;
    if (!d) return;
    d.li.onpointermove = d.li.onpointerup = d.li.onpointercancel = null;
    d.li.classList.remove("dragging");
    d.li.style.transform = "";
    const marker = ui.cameraList.querySelector(".camera-drop");
    if (marker) marker.remove();
    if (target === null || busy) return;
    const names = placedRows().filter((li) => li !== d.li).map((li) => li.dataset.name);
    names.splice(target, 0, d.li.dataset.name);
    applyCameraOrder(names, "Camera order (dragged)");
  }

  // Ordem das câmeras com Desfazer: a ordem anterior volta com setOrder
  function cameraOrderNames() { return placedCameras().slice().sort((a, b) => a.order - b.order).map((c) => c.name); }
  function applyCameraOrder(names, what) {
    const before = cameraOrderNames();
    if (names.join("|") === before.join("|")) return;
    window.setOrder(...names);
    log(what || "Camera order changed", "ok");
    log("Camera order: " + names.map((n, i) => (i + 1) + " " + n).join(", "), "tech");
    recordAction({ label: what || "Camera order", undo: () => window.setOrder(...before), redo: () => window.setOrder(...names) });
  }
  function moveCamera(cam, delta) {
    const names = cameraOrderNames();
    const i = names.indexOf(cam.name), j = i + delta;
    if (i < 0 || j < 0 || j >= names.length) return;
    names.splice(i, 1); names.splice(j, 0, cam.name);
    applyCameraOrder(names, "Move " + cameraLabel(cam.name, cam.model) + (delta < 0 ? " up" : " down"));
  }

  function smallButton(b, locked, usesCamera) {
    b.dataset.locked = locked ? "1" : "0";
    b.dataset.sdk = usesCamera ? "1" : "0";
    // Já nasce no estado certo: a lista é redesenhada a cada segundo enquanto uma câmera conecta, e o
    // botão que usa a câmera (Identify) nascia ativo e era desativado logo depois (piscava)
    const sdkBusy = usesCamera && cameras.some((c) => c.state === "connecting" && !c.starting);
    b.disabled = busy || !!locked || sdkBusy;
    return b;
  }

  // Conexão que passa de 1 minuto (a T7 leva ~40 s): o SDK da Canon não deixa
  // cancelar, e o disparo fica bloqueado até ela terminar. Oferece reiniciar o app.
  const SLOW_CONNECT_SECONDS = 60;
  let testRestart = false;   // STILLPOINT_TEST_RESTART=1: botão "Restart app" sempre visível (teste)
  const slowWarned = new Set();
  function checkSlowConnections() {
    const slow = cameras.filter((c) => c.state === "connecting" && !c.starting && !c.waiting && c.seconds >= SLOW_CONNECT_SECONDS);
    ui.restartAppBtn.classList.toggle("hidden", slow.length === 0 && !testRestart);
    if (!slow.length) return;
    const names = slow.map((c) => cameraLabel(c.name, c.model));
    ui.shootNote.classList.remove("hidden");
    ui.shootNote.textContent = names.join(" and ") + (names.length === 1 ? " is" : " are") +
      " taking too long to connect. Turn " + (names.length === 1 ? "that camera" : "those cameras") +
      " off to shoot with the others, or restart the app. Photos that are not saved are kept.";
    const fresh = slow.filter((c) => !slowWarned.has(c.name));
    if (!fresh.length) return;
    fresh.forEach((c) => slowWarned.add(c.name));
    log(names.join(" and ") + " has been connecting for over a minute", "warn");
    if (ui.dialogOverlay.classList.contains("hidden") && $("exportOverlay").classList.contains("hidden") && $("progressOverlay").classList.contains("hidden"))
      dialog("A camera is taking too long to connect",
        names.join(" and ") + " has been connecting for over a minute. Shooting stays blocked until it finishes. " +
        "Turn " + (names.length === 1 ? "that camera" : "those cameras") + " off to shoot with the others right away, " +
        "or restart the app. Photos that are not saved are kept.", [
        { label: "Keep waiting" },
        { label: "Restart app", primary: true, onClick: restartApp },
      ]);
  }
  // Quando a conexão termina, avisa de novo se ela demorar outra vez
  function forgetFinishedSlow() {
    [...slowWarned].forEach((name) => {
      if (!cameras.some((c) => c.name === name && c.state === "connecting")) slowWarned.delete(name);
    });
  }
  function restartApp() {
    log("Restarting the app", "warn");
    Promise.resolve(window.restartApp()).then((r) => {
      if (r && r.ok === false) toast("Could not restart the app. Close it and open it again.", 8000);
    });
  }

  function updateButtons() {
    forgetFinishedSlow();
    const connected = cameras.filter((c) => c.connected).length;
    // Enquanto uma câmera conecta, o SDK da Canon não aceita outros comandos. Uma câmera
    // que só o USB mostra (ainda ligando) não ocupa o SDK: dá para disparar com as outras.
    const connectingNames = cameras.filter((c) => c.state === "connecting" && !c.starting).map((c) => cameraLabel(c.name, c.model));
    const sdkBusy = connectingNames.length > 0;

    // Reiniciar as conexões espera a conexão em andamento terminar: não durante uma
    ui.restartBtn.disabled = busy || sdkBusy;
    // Durante o bullet time, o botão de disparo vira "Cancel bullet time"
    const shooting = busy && busyAction === "shoot";
    ui.shootBtn.textContent = shooting ? (shootCancelling ? "Cancelling…" : "Cancel bullet time") : "It's bullet time";
    ui.shootBtn.classList.toggle("btn-primary", !shooting);
    ui.shootBtn.classList.toggle("btn-danger", shooting);
    ui.shootBtn.disabled = shooting ? shootCancelling : (busy || connected === 0 || sdkBusy);
    ui.orderBtn.disabled = busy || connected === 0 || sdkBusy;
    $("camSettingsBtn").disabled = busy || connected === 0;
    $("alignBtn").disabled = busy || connected === 0;
    // Fotografando: o botão do Test shot vira "Cancel"
    $("csTest").textContent = csTest.capturing ? (csTest.cancelling ? "Cancelling…" : "Cancel") : "Test shot";
    $("csTest").classList.toggle("btn-danger", csTest.capturing);
    $("csTest").disabled = csTest.capturing ? !!csTest.cancelling : (busy || connected === 0);
    document.querySelectorAll("#cameraList li[data-placed='1']").forEach((li) => li.classList.toggle("can-drag", !busy));
    ui.shootNote.classList.toggle("hidden", !sdkBusy || connected === 0);
    ui.shootNote.textContent = "Available when " + connectingNames.join(" and ") + (connectingNames.length === 1 ? " finishes" : " finish") + " connecting.";
    checkSlowConnections();
    document.querySelectorAll(".camera-actions button").forEach((b) =>
      (b.disabled = busy || b.dataset.locked === "1" || (sdkBusy && b.dataset.sdk === "1")));

    ui.saveBtn.disabled = sessions.length === 0;
    ui.saveBtn.textContent = sessions.length ? "Export sessions (" + sessions.length + ")" : "Export sessions";
    ui.sessionCount.textContent = sessions.length;
    ui.sessionCount.classList.toggle("hidden", sessions.length === 0);
    // A janela de atualização aberta acompanha o estado (ex.: libera "Update now")
    if (upd && upd.release && !updEl.overlay.classList.contains("hidden")) renderUpdate();
  }

  // =================== Sessões ===================
  // O teclado está nas fotos (depois de ← → ou de clicar numa miniatura): a tecla Delete apaga fotos, não a sessão
  let photoKeys = false;
  const sessionGallery = Gallery(ui.sessionGallery, {
    multi: true,
    // Proporções misturadas na sessão (Parte 3 da Proporção): as fotos fora da proporção mais comum ganham
    // borda âmbar tracejada e a proporção no canto
    warnItem: (item) => { const r = ratioInfoCached(item.session); return !!(r && r.mixed && r.marked.includes(item.group)); },
    warnLabel: (item) => { const r = ratioInfoCached(item.session); return r ? r.byGroup[item.group] || "" : ""; },
    appBadge: (item) => { const m = editingBySession[item.session]; const v = m && m[item.group]; return v === "lr" ? "LR" : v === "ps" ? "PS" : ""; },
    appLive: (item) => { try { return lrLive.has(item.session); } catch (e) { return false; } },
    onPick: () => { photoKeys = true; },
    // Arrastar uma miniatura: para o lado muda a ordem; até o botão da lixeira apaga
    freeDrag: true,
    canDrag: () => !editing.on && !busy && !!currentSession,
    onDragStart: () => { stopPlay(); photoKeys = true; const t = trashTarget(); if (t) t.classList.add("drop-here"); },
    onDragEnd: () => document.querySelectorAll(".drop-here").forEach((x) => x.classList.remove("drop-here")),
    dropTarget: (x, y) => { const t = trashTarget(); return t && overNode(x, y, t) ? t : null; },
    onDropOut: (node, picks) => {
      const s = currentSession && sessions.find((x) => x.name === currentSession.name);
      if (!s) return;
      askDropEdited(s, picks.map((k) => sessionGallery.items[k]).filter(Boolean), () => deletePhotosNow(picks, true));
    },
    onFreeReorder: () => saveOrder(currentSession),
    load: (item, size) => sessionPhoto(item.session, item.file, size),
    // Botão direito numa foto (miniatura ou foto grande): apagar
    onContext: (e) => {
      if (editing.on || !currentSession) return;
      const item = sessionGallery.items[sessionGallery.index];
      if (!item) return;
      const win = upd.info && upd.info.os === "windows";
      const fileAction = (what) => {
        if (typeof window.photoFile !== "function") { toast("This build cannot do that yet. Build the app again.", 8000); return; }
        Promise.resolve(window.photoFile(item.session || currentSession.name, item.file, what)).then((r) => {
          if (r && r.ok === false) toast(r.error || "Could not open " + item.file + ".", 8000);
        });
      };
      const hasFile = !!item.file;
      const sel = sessionGallery.selection;
      // A edição no Lightroom Classic (mandar, Delete edit) saiu daqui: fica no Export › Edit (M1, decisão do dono,
      // 2026-11-07)
      if (sel.length > 1) {
        popupMenuAt(e.clientX, e.clientY, [
          { html: el("div", "project-menu-label", plural(sel.length, "photo", "photos") + " selected") },
          "-",
          { label: "Delete " + sel.length + " photos…", danger: true, onClick: deleteCurrentPhoto },
        ]);
        return;
      }
      popupMenuAt(e.clientX, e.clientY, [
        { label: win ? "Show in Explorer" : "Show in Finder", disabled: !hasFile, dim: !hasFile, onClick: () => fileAction("reveal") },
        { label: "Open in default app", disabled: !hasFile, dim: !hasFile, onClick: () => fileAction("open") },
        "-",
        { label: "Delete photo " + pad(item.order || sessionGallery.index + 1) + "…", danger: true, onClick: deleteCurrentPhoto },
      ]);
    },
  });
  const editing = { on: false };  // reordenando as fotos da sessão aberta
  const playBtn = button("", togglePlay, { icon: "play", title: "Play the sequence (space)" });
  // Fora da tela cheia: só "Delete session" e o botão de tela cheia, ao lado das
  // miniaturas. Os outros controles (navegar, play, reordenar, apagar foto) ficam
  // na tela cheia, junto com a data da sessão.
  const fullBtn = button("", () => setFullscreen(true), { icon: "expand", title: "Full screen (F)" });
  const compactActions = [
    button("Delete session", deleteCurrentSession, { title: "Delete this session (it goes to the Trash for 15 days)" }),
    fullBtn,
  ];
  const exitFullBtn = button("", () => setFullscreen(false), { icon: "shrink", title: "Exit full screen (Esc)" });
  // Na tela cheia a lixeira apaga a sessão (como fora dela); uma foto: botão direito ou a tecla Delete
  const fullTrashBtn = button("Delete session", deleteCurrentSession, { title: "Delete this session (a photo: right-click it, or the Delete key)" });
  // Sem espaço na barra da tela cheia (fitHead), os botões com texto viram só o ícone
  function withShortIcon(b, name) {
    const text = b.lastChild;
    const full = el("span", "hd-full"); full.appendChild(text);
    const short = el("span", "hd-short"); short.innerHTML = icon(name);
    b.append(full, short);
    return b;
  }
  withShortIcon(fullTrashBtn, "trash");
  // "Reverse loop" (ligado por padrão): o play vai e volta (1, 2, 3, 2, 1...);
  // desligado, recomeça do início (1, 2, 3, 1, 2, 3...)
  const reverseLoopOption = document.createElement("label");
  reverseLoopOption.className = "log-option play-option";
  reverseLoopOption.title = "Play back and forth (1, 2, 3, 2, 1...)";
  reverseLoopOption.innerHTML = '<input type="checkbox" checked> <span class="hd-full">Reverse loop</span><span class="hd-short">Loop</span>';
  const reverseLoop = reverseLoopOption.querySelector("input");

  // Velocidade do play: de 0,25x a 5x; 1x = 220 ms por foto
  const PLAY_SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5];
  let speedIndex = PLAY_SPEEDS.indexOf(1);
  const speedLabel = document.createElement("span");
  speedLabel.className = "play-speed";
  speedLabel.title = "Playback speed";
  const slowerBtn = button("", () => changeSpeed(-1), { icon: "minus", title: "Slower" });
  const fasterBtn = button("", () => changeSpeed(1), { icon: "plus", title: "Faster" });
  function playInterval() { return Math.round(220 / PLAY_SPEEDS[speedIndex]); }
  function renderSpeed() {
    const v = PLAY_SPEEDS[speedIndex];
    speedLabel.textContent = (v % 1 === 0 ? v.toFixed(1) : String(v)) + "x";  // 1.0x, 1.25x, 2.0x
    slowerBtn.disabled = speedIndex === 0;
    fasterBtn.disabled = speedIndex === PLAY_SPEEDS.length - 1;
  }
  function changeSpeed(delta) {
    speedIndex = Math.max(0, Math.min(PLAY_SPEEDS.length - 1, speedIndex + delta));
    renderSpeed();
    if (playTimer) {  // já tocando: continua, na velocidade nova
      clearInterval(playTimer);
      playTimer = setInterval(playStep, playInterval());
    }
  }
  renderSpeed();
  // Velocidade num grupo à parte (com separador), para não se misturar com ‹ ▶ ›
  const speedGroup = document.createElement("div");
  speedGroup.className = "play-group";
  const speedCaption = document.createElement("span");
  speedCaption.className = "play-group-caption";
  speedCaption.textContent = "Speed";
  speedGroup.append(speedCaption, slowerBtn, speedLabel, fasterBtn);

  // Na tela cheia: o mesmo botão da lixeira da barra de cima (abre a Trash; número de itens e espaço)
  const fullTrashOpenBtn = document.createElement("button");
  fullTrashOpenBtn.className = "trash-bar full-trash-bar";
  fullTrashOpenBtn.type = "button";
  fullTrashOpenBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h9M5.5 4V2.5h3V4M3.5 4l.6 7.5h5.8l.6-7.5"/></svg><span class="trash-count-full"></span><span class="trash-size trash-size-full"></span>';
  fullTrashOpenBtn.addEventListener("click", () => openTrash());
  // Na tela cheia, ‹ ▶ › Speed e Reverse loop ficam sobre a foto grande, no canto de cima à direita, e aparecem
  // quando o mouse se mexe sobre a foto (somem 2 s depois; com o foco do teclado neles, ficam), como no passo 3
  // do Match. Na barra de cima ficam só Reorder, Delete session e sair da tela cheia.
  const stageCtrls = el("div", "cs-review-ctrls stage-ctrls");
  stageCtrls.append(
    button("", () => { stopPlay(); sessionGallery.prev(); }, { icon: "left", title: "Previous photo" }),
    playBtn,
    button("", () => { stopPlay(); sessionGallery.next(); }, { icon: "right", title: "Next photo" }),
    speedGroup,
    reverseLoopOption);
  const showStageCtrls = fadeControls(ui.sessionGallery.querySelector(".stage"), stageCtrls);
  const viewActions = [
    withShortIcon(button("Reorder", startReorder, { title: "Change the order of the photos in this session" }), "swap"),
    fullTrashBtn,
    exitFullBtn,
  ];
  // O botão da lixeira da tela cheia fica à direita do nome da sessão (aparece só na tela cheia)
  {
    const title = ui.sessionGallery.querySelector(".gallery-title");
    const row = el("div", "gallery-title-row");
    title.replaceWith(row);
    row.append(title, fullTrashOpenBtn);
  }
  // Barra da tela cheia: nada quebra linha; sem espaço, some primeiro o que importa menos (como fitTopbar)
  const HEAD_FIT_STEPS = 5;
  let headFitQueued = false;
  let headFitting = false;
  function fitHead() {
    headFitQueued = false;
    const head = ui.sessionGallery.querySelector(".gallery-head");
    if (!head || headFitting) return;
    headFitting = true;
    const wasWrap = head.classList.contains("wrap");
    const before = head.offsetHeight;
    head.style.height = "";
    head.classList.remove("wrap");
    for (let k = 1; k <= HEAD_FIT_STEPS; k++) head.classList.remove("fit-" + k);
    if (isFullscreen()) {
      const overflows = () => head.scrollWidth > head.clientWidth + 1;
      // 1) Os controles encostaram na lixeira: linha nova abaixo. 2) Ainda sem espaço: some o que importa menos
      if (overflows()) head.classList.add("wrap");
      const actions = head.querySelector(".gallery-actions");
      const actionsOverflow = () => actions && actions.scrollWidth > actions.clientWidth + 1;
      for (let k = 1; k <= HEAD_FIT_STEPS && (head.classList.contains("wrap") ? actionsOverflow() : overflows()); k++) head.classList.add("fit-" + k);
    }
    // A mudança de uma para duas linhas (e volta) anima a altura em vez de pular
    const nowWrap = head.classList.contains("wrap");
    if (nowWrap !== wasWrap && before) {
      const after = head.offsetHeight;
      head.style.height = before + "px";
      void head.offsetHeight;
      head.style.height = after + "px";
      setTimeout(() => { head.style.height = ""; }, 200);
    }
    headFitting = false;
  }
  function queueHeadFit() { if (!headFitQueued) { headFitQueued = true; requestAnimationFrame(fitHead); } }
  window.addEventListener("resize", queueHeadFit);
  // (as classes que o próprio fitHead põe na barra não contam, senão ele rodaria sem parar)
  new MutationObserver((list) => { if (list.some((m) => !m.target.classList || !m.target.classList.contains("gallery-head"))) queueHeadFit(); })
    .observe(ui.sessionGallery, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  const editActions = [
    button("", () => sessionGallery.moveSelected(-1), { icon: "left", title: "Move the selected photo earlier" }),
    button("", () => sessionGallery.moveSelected(1), { icon: "right", title: "Move the selected photo later" }),
    button("Cancel", () => stopReorder(false)),
    button("Save order", () => stopReorder(true), { kind: "btn-primary" }),
  ];
  function currentActions() {
    return editing.on ? editActions : isFullscreen() ? viewActions : compactActions;
  }
  sessionGallery.setActions(compactActions);

  function refreshSessions() {
    Promise.resolve(window.listSessions()).then(setSessions);
  }

  function filesOf(session) {
    return session ? session.photos.map((p) => p.file).join("|") : "";
  }

  // A sessão mais recente fica selecionada: ao abrir, quando chega uma sessão
  // nova e quando a selecionada é apagada ou salva
  function setSessions(list) {
    // Sessões ou fotos apagadas / restauradas com o Export aberto (lixeira dele, ⌘Z): não é uma mudança da janela, então
    // não vira um passo do ⌘Z do Export (a referência recomeça)
    const shape = (l) => (l || []).map((x) => x.name + ":" + (x.photos || []).length).join("|");
    const shapeChanged = shape(sessions) !== shape(list);
    setTimeout(() => {
      // Janela de salvar aberta (ex.: salvamento com erro): mostra só o que ainda está no app
      if ($("exportOverlay").classList.contains("hidden") || !sessions.length) return;
      if (shapeChanged) expSnap = null;
      exp.selected = new Set([...exp.selected].filter((n) => sessions.some((s) => s.name === n)));
      if (!sessions.some((s) => s.name === exp.active)) exp.active = sessions[0].name;
      renderExport();
    }, 0);
    const known = sessions.map((x) => x.name);
    // A pasta de editadas da sessão mudou (⌘S no Photoshop, Export to Stillpoint): as prévias guardadas saem antes de
    // qualquer desenho, para a miniatura não mostrar por um instante a imagem antiga
    (list || []).forEach((x) => { const old = sessions.find((y) => y.name === x.name); if (old && (old.editedStamp || "") !== (x.editedStamp || "")) dropSessionPreviews(x.name); });
    sessions = list || [];
    updateButtons();
    // Proporções: sessões novas de um disparo são medidas já (e avisam se misturadas); o resto na fila
    sessions.forEach((x) => {
      const [r, o] = String(x.crop || "").split("|")[0].split("/");
      if (RATIOS[r]) { sessionCrop[x.name] = r; if (o === "h" || o === "v") sessionOrient[x.name] = o; else delete sessionOrient[x.name]; }
    });
    const fresh = known.length ? sessions.filter((x) => !known.includes(x.name)) : [];
    const afterShoot = busyAction === "shoot" || Date.now() - lastShootAt < 20000;
    if (afterShoot) fresh.forEach((x) => measureSessionRatios(x).then((info) => maybeWarnMixed(x, info, fresh.map((f) => f.name))));
    setTimeout(measureAllSessions, 0);

    const newest = sessions[0] || null;
    const current = currentSession && sessions.find((x) => x.name === currentSession.name);
    const arrivedNewer = newest && !known.includes(newest.name);
    // Projeto acabou de ser aberto: mostra a primeira sessão dele e recolhe "Not in project"
    const firstOfProject = pendingProjectFocus && sessions.find((x) => x.inProject);
    if (firstOfProject) { pendingProjectFocus = false; notInProjectOpen = false; showSession(firstOfProject); return; }

    if (!newest) showSession(null);
    else if (!current || arrivedNewer) showSession(newest);
    else if (filesOf(current) !== filesOf(currentSession)) {
      // Mesmas fotos com outra numeração (ordem mudada aqui ou no Desfazer): desliza em vez de redesenhar
      const camKey = (it) => (it.group || "").replace(/^\d+_/, "") + "|" + (it.files || []).map((f) => f.file.replace(/^\d+_/, "")).join("+");
      if (current.name === currentSession.name && !editing.on && !playTimer && sessionGallery.morph(sessionItems(current), camKey)) {
        currentSession = current;
        sessionTitles = sessionGallery.items.map((i) => i.title).join("|");
        renderSessionList();
      } else showSession(current, true);
    }
    else { currentSession = current; renderSessionList(); }
  }

  // Etiqueta de sessão já salva (lista de sessões e janela Save sessions)
  function savedTag() {
    const t = document.createElement("span");
    t.className = "saved-tag";
    t.textContent = "✓ Exported";
    t.title = "Already exported. It leaves the app when you close Stillpoint (the exported copy stays where you exported it).";
    return t;
  }
  // Etiqueta de sessão guardada no Project: "In project" ou "Edited n/m" (verde quando completa). Com editadas, é um
  // botão: liga e desliga as editadas da sessão nas prévias e no Export (decisão do dono, 2026-11-06)
  // opensEdit (janela principal e Project, M1 de 2026-11-07): o clique abre o Export no passo Edit da sessão; no Export
  // a etiqueta continua trocando editadas / originais (a mesma chave do Original / Edited e do "Use edited photos")
  function projectTag(s, opensEdit) {
    const total = s.photos.length;
    const complete = s.edited > 0 && s.edited >= total;
    const on = s.showEdited !== false;
    const t = document.createElement(s.edited > 0 ? "button" : "span");
    if (s.edited > 0) t.type = "button";
    t.className = "project-tag" + (complete ? " ok" : s.edited > 0 ? " part" : "") + (s.edited > 0 && !on ? " off" : "");
    t.textContent = s.edited > 0 ? "Edited " + s.edited + " / " + total : "In project";
    if (s.edited > 0 && opensEdit) {
      t.title = plural(s.edited, "photo has", "photos have") + " an edited version in the project's Edited folder" + (on ? "" : " (showing the originals)") + ". Click to open the session in Export › Edit.";
      t.addEventListener("click", (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.stopPropagation(); openExportEdit(s); });
    } else if (s.edited > 0) {
      t.setAttribute("aria-pressed", on ? "true" : "false");
      t.title = (on ? "Showing the edited photos (from the project's Edited folder) in the previews and in Export. Click to show the originals."
        : "Showing the originals. Click to show the edited photos (from the project's Edited folder) in the previews and in Export.")
        + (complete ? "" : " Only some photos have an edited version.");
      t.addEventListener("click", (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.stopPropagation(); setShowEdited(s, !on); });
    } else t.title = "Kept in the project folder (originals). It stays in the app until you remove it.";
    return t;
  }
  // Liga/desliga as editadas da sessão; as prévias guardadas dela são esquecidas e a foto grande é refeita
  // É um passo do ⌘Z (decisão do dono, 2026-11-06); undoing = vindo do próprio desfazer/refazer (não grava outro passo)
  function setShowEdited(s, show, undoing) {
    if (typeof window.setShowEdited !== "function") return;
    const name = s.name;
    return Promise.resolve(window.setShowEdited(name, show ? "1" : "0")).then((ok) => {
      if (!ok) return false;
      const cur = sessions.find((x) => x.name === name) || s;
      cur.showEdited = show; s.showEdited = show;
      forgetSessionPreviews(name);
      toast((show ? "Edited photos" : "Originals") + " · " + sessionTitle(cur) + (undoing ? "" : " · ⌘Z undoes"), TOAST_MS);
      if (!undoing) recordAction({ label: (show ? "Show edited photos" : "Show originals") + " · " + sessionLabel(name).date,
        undo: () => setShowEdited(sessions.find((x) => x.name === name) || { name }, !show, true),
        redo: () => setShowEdited(sessions.find((x) => x.name === name) || { name }, show, true) });
      return true;
    });
  }
  // Delete edits (decisões do dono, 2026-11-06): as editadas vão para a lixeira do Stillpoint (Trash), num item só
  // delas, e as fotos voltam ao original também no Lightroom (o plugin faz quando o catálogo da sessão estiver aberto).
  // ⌘Z traz as editadas de volta e, se o Lightroom ainda não fez, cancela a volta ao original. files vazio = a sessão
  function deleteEdits(s, files) {
    if (typeof window.deleteEdits !== "function") { toast("This build cannot do that yet. Build the app again.", 8000); return; }
    const n = files.length || s.edited;
    // Revert to original (o nome no Export desde a decisão L1 do dono, 2026-11-10)
    const nums = sessionItems(s).filter((it) => (files.length ? files.includes(it.file) : s.photos.some((x) => x.edited && x.file === it.file))).map((it) => pad(it.order || 0));
    const date = sessionLabel(s.name).date;
    const who = nums.length === n && n <= 6
      ? (n === 1 ? "Photo " + nums[0] + " of " + date + " goes" : "Photos " + nums.slice(0, -1).join(", ") + " and " + nums[n - 1] + " of " + date + " go")
      : "The " + plural(n, "edited photo", "edited photos") + " of " + date + (n === 1 ? " goes" : " go");
    dialog("Revert " + plural(n, "photo", "photos") + " to the original?",
      who + " back to the original, here and in Lightroom Classic (now, or as soon as Lightroom opens the catalog of this session). " +
      (n === 1 ? "The edited file goes to the Stillpoint trash: ⌘Z or the Trash brings it back." : "The edited files go to the Stillpoint trash: ⌘Z or the Trash brings them back.") +
      (n >= s.edited ? " With no edited photo left, the framing of the session unlocks in step 1." : ""),
      [{ label: "Cancel" },
       { label: "Revert to original", danger: true, onClick: () => deleteEditsNow(s, files, true) }]);
  }
  // O ⌘Z de apagar fotos ou editadas desfaz só aquela ação (decisão do dono, 2026-11-10): antes de apagar, guarda a
  // ordem do item mais recente da lixeira; o desfazer traz o primeiro item da sessão depois dela. (Antes trazia o item
  // mais recente da sessão, que podia ser de outra coisa apagada depois, como uma editada tirada pelo Lightroom.)
  function trashMark(m) {
    // (a ordem é um número grande demais para a página: fica como texto)
    if (typeof window.trashOrder !== "function") { m.order = ""; return Promise.resolve(); }
    return Promise.resolve(window.trashOrder()).then((v) => { m.order = /^\d+$/.test(String(v)) ? String(v) : ""; }, () => { m.order = ""; });
  }
  // reverted: pedido como Revert to original (Export); o aviso fala assim
  function deleteEditsNow(s, files, reverted) {
    const mark = { order: "" };
    const run = () => trashMark(mark).then(() => window.deleteEdits(s.name, ...files)).then((r) => {
      forgetSessionPreviews(s.name);
      const o = typeof r === "object" && r ? r : { removed: Number(r) || 0, reset: false };
      return o;
    });
    run().then((o) => {
      if (!o.removed) { toast("No edited files were found.", TOAST_MS); return; }
      toast((reverted ? plural(o.removed, "photo", "photos") + " back to the original" : plural(o.removed, "edit", "edits") + " moved to the trash") + " · " + sessionTitle(s) + (o.reset ? " · reset in Lightroom Classic" : "") + " · ⌘Z undoes", TOAST_MS);
      log("Delete edits: " + plural(o.removed, "edited file", "edited files") + " of " + sessionShort(s) + " moved to the trash" + (o.reset ? "; the photos go back to the original in Lightroom Classic" : ""), "ok");
      recordAction({ trash: { sessions: [s.name] }, label: (reverted ? "Revert " + plural(o.removed, "photo", "photos") + " to the original" : "Delete " + plural(o.removed, "edit", "edits")) + " · " + sessionLabel(s.name).date,
        undo: () => Promise.resolve(restoreSession(s.name, mark.order)).then((ok) => {
          forgetSessionPreviews(s.name);
          // No Lightroom: cancela a volta ao original se ainda não foi feita; se já foi, o plugin põe de volta a
          // edição que guardou antes do Reset (pedido do dono, 2026-11-06)
          if (o.reset && typeof window.adobeCancelReset === "function")
            Promise.resolve(window.adobeCancelReset(s.name, ...(o.files || []))).then((what) => {
              if (what === "bringback") toast("The edit also comes back in Lightroom Classic (now, or when Lightroom opens the catalog of this session).", 7000);
            });
          return ok;
        }),
        redo: () => run() });
    });
  }
  // Foto (ou fotos) soltas na lixeira: as que têm editada perguntam se vai só a editada ou a foto (pedido do dono,
  // 2026-11-07; o mesmo na janela principal e no Export). onPhoto: apaga as fotos (soltar já é a confirmação)
  function askDropEdited(s, picked, onPhoto) {
    // (uma foto RAW + JPEG: qualquer um dos arquivos dela com editada)
    const edited = picked.filter((it) => s.inProject && s.photos.some((x) => x.edited && (x.file === it.file || (it.files || []).some((f) => f.file === x.file))));
    if (!edited.length) { onPhoto(); return; }
    const one = picked.length === 1;
    const nums = edited.map((x) => pad(x.order || 0)).join(", ");
    dialog(one ? "Delete the edit or the photo?" : "Delete the edits or the photos?",
      (edited.length === 1 ? "Photo " + nums + " has" : "Photos " + nums + " have") + " an edited version. " +
      (edited.length === 1 ? "Delete edit moves only the edited file" : "Delete edits moves only the edited files") + " to the Trash and puts " + (edited.length === 1 ? "the photo" : "them") +
      " back to the original, here and in Lightroom Classic. " + (one ? "Delete photo moves the photo, with its edit," : "Delete photos moves the " + plural(picked.length, "photo", "photos") + ", with their edits,") + " to the Trash.",
      [{ label: "Cancel" },
       { label: edited.length === 1 ? "Delete edit" : "Delete " + plural(edited.length, "edit", "edits"), danger: true, onClick: () => deleteEditsNow(s, edited.map((x) => x.file)) },
       { label: one ? "Delete photo" : "Delete " + plural(picked.length, "photo", "photos"), danger: true, onClick: onPhoto }]);
  }
  function dropSessionPreviews(name) {
    Object.keys(photoCache).forEach((k) => { if (k.startsWith("sessions/" + name + "/") || k.startsWith("order/" + name + "/")) delete photoCache[k]; });
    // As recortadas (Export) também: a editada que chegou do Lightroom (ou saiu) troca a imagem de origem
    [...framedCache.keys()].forEach((k) => { if (k.startsWith(name + "|")) framedCache.delete(k); });
  }
  function forgetSessionPreviews(name) {
    dropSessionPreviews(name);
    if (!$("exportOverlay").classList.contains("hidden")) setTimeout(() => { if (!$("exportOverlay").classList.contains("hidden")) renderExport(); }, 0);
    if (currentSession && currentSession.name === name) setTimeout(() => { const cur = sessions.find((x) => x.name === name); if (cur && currentSession && currentSession.name === name) showSession(cur, true); }, 300);
  }
  // Etiqueta de sessão com fotos que a câmera recusou no disparo (arquivo ".missing")
  // Fotos apagadas de uma sessão (estão na lixeira): etiqueta "n deleted", no desenho do "n missing"
  // (decisão do dono, 2026-11-04). Some quando as fotos voltam da lixeira ou a lixeira as descarta.
  let deletedBySession = {};
  // Etapa 20: fotos no Lightroom Classic / Photoshop, por sessão (grupo "02_T7_1" -> "lr" | "ps"). Vem do app
  // (adobeEditing) e muda com o evento "adobeEditing".
  let editingBySession = {};
  function editingOf(session, group) { const m = editingBySession[session]; return m ? m[group] || "" : ""; }
  // Etiqueta "In Lightroom" / "In Photoshop" (no desenho das outras etiquetas, sem o âmbar de aviso)
  // inExport: a etiqueta da lista do Export (lá ela só informa; a lista de lá já troca de sessão)
  function editTagFor(session, inExport) {
    const m = editingBySession[session];
    if (!m) return null;
    const v = Object.values(m);
    if (!v.length) return null;
    const lr = v.filter((x) => x === "lr").length, ps = v.length - lr;
    const t = document.createElement("span");
    t.className = "missing-tag edit-tag" + (lrLive.has(session) ? " live" : "");
    t.dataset.session = session;
    const dot = document.createElement("span");
    dot.className = "edit-dot";
    t.appendChild(dot);
    t.appendChild(document.createTextNode(lr ? "In Lightroom" : "In Photoshop"));
    // Fora do Export (M1, 2026-11-07): clicar abre o Export no passo Edit da sessão, onde ficam os botões
    const outside = !inExport;
    t.dataset.itip = (lr ? plural(lr, "photo of this session is", "photos of this session are") + " being edited in Lightroom Classic" : "")
      + (lr && ps ? "; " : "") + (ps ? plural(ps, "photo is", "photos are") + " open in Photoshop" : "")
      + (outside ? ". Click to open the session in Export › Edit (Done editing is there)." : ". Done editing is in the Lightroom Classic box of step 2 · Edit.");
    if (outside) {
      t.classList.add("opens");
      t.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || !$("exportOverlay").classList.contains("hidden")) return;
        e.stopPropagation();
        const s = sessions.find((x) => x.name === session);
        if (s) openExportEdit(s);
      });
    }
    return t;
  }
  // Opção A (decisão do dono, 2026-11-05): a etiqueta fica até o Done editing; a bolinha só pulsa enquanto o
  // Lightroom está aberto com o plugin respondendo. Pergunta ao app a cada 5 s, só enquanto houver etiqueta.
  // Só nas sessões cuja coleção está no catálogo aberto agora (decisão do dono, 2026-11-06)
  let lrLiveTimer = 0;
  let lrLive = new Set();
  let lrElsewhere = {};  // sessão -> nome do catálogo onde está a coleção dela, quando o Lightroom está aberto em outro
  // A cada 3 s: quais sessões "In Lightroom" estão no catálogo aberto (bolinha pulsando) e os recados do plugin
  // (editadas que chegaram com Export to Stillpoint; Go to session in Stillpoint)
  function checkLrLive() {
    clearTimeout(lrLiveTimer);
    const apply = () => {
      // (também o bloco Lightroom Classic, a fileira e a legenda da prévia do Export › Edit)
      document.querySelectorAll(".edit-tag[data-session], .lr-state[data-session], .export-strip .frame-app[data-session], .export-preview .caption-app[data-session]")
        .forEach((t) => t.classList.toggle("live", lrLive.has(t.dataset.session)));
      sessionGallery.refreshBadges();  // a bolinha das miniaturas e da prévia grande segue a da sessão
    };
    if (typeof window.adobeLive !== "function") { lrLive = new Set(); apply(); return; }
    Promise.resolve(window.adobeLive()).then((r) => {
      lrLive = new Set((r && r.sessions) || []);
      {
        const next = {};
        ((r && r.elsewhere) || []).forEach((x) => { next[x.session] = x.catalog; });
        const changed = JSON.stringify(next) !== JSON.stringify(lrElsewhere);
        lrElsewhere = next;
        // (o texto do bloco Lightroom Classic do Export › Edit diz qual catálogo abrir)
        if (changed && !$("exportOverlay").classList.contains("hidden") && exp.step === 2) photoRerender();
      }
      apply();
      ((r && r.exported) || []).forEach(lightroomExported);
      // Editadas com outra proporção na pasta Edited: não são usadas (decisão do dono, 2026-11-10)
      ((r && r.refused) || []).forEach((x) => {
        const s = sessions.find((y) => y.name === x.session);
        const text = (x.count === 1 ? "Photo " + x.numbers + " · edited file not used: it is " : "Photos " + x.numbers + " · edited files not used: they are ") + x.have + " and the session is " + x.want;
        toast(text + (s ? " · " + sessionTitle(s) : ""), 9000, { warn: true });
        log(text + " · " + (s ? sessionTitle(s) : sessionLabel(x.session).date) + ". The file stays in the Edited folder.", "warn");
        forgetSessionPreviews(x.session);
      });
      // Editadas trocadas no mesmo arquivo (um ⌘S no Photoshop): as prévias da sessão são refeitas
      ((r && r.editedTouched) || []).forEach((name) => forgetSessionPreviews(name));
      // Edit in Photoshop: a foto foi salva lá e passou a editada aqui
      ((r && r.psSaved) || []).forEach((x) => {
        const s = sessions.find((y) => y.name === x.session);
        const text = "Photo " + x.number + " edited in Photoshop";
        toast(text + (s ? " · " + sessionTitle(s) : ""), TOAST_MS);
        log(text + " · " + (s ? sessionTitle(s) : sessionLabel(x.session).date), "ok");
        forgetSessionPreviews(x.session);
      });
      ((r && r.gone) || []).forEach((name) => {
        const s = sessions.find((x) => x.name === name);
        toast("Closed in Lightroom Classic · " + (s ? sessionTitle(s) : sessionLabel(name).date) + " (its collection is gone from the catalog)", 7000);
      });
      // Sessão apagada aqui que o ⌘Z do Lightroom trouxe de volta: saiu da lixeira; o "apagar" sai do ⌘Z do Stillpoint
      const restoredBack = (r && r.restoredBack) || [];
      if (restoredBack.length) {
        restoredBack.forEach((name) => forgetDelete((t) => (t.sessions || []).includes(name)));
        refreshSessions();
        if ($("trashOverlay") && !$("trashOverlay").classList.contains("hidden")) renderTrash();
      }
      ((r && r.back) || []).forEach((name) => {
        const s = sessions.find((x) => x.name === name);
        toast("Back in Lightroom Classic · " + (s ? sessionTitle(s) : sessionLabel(name).date) + (restoredBack.includes(name) ? " (undone in Lightroom; restored from the trash)" : " (undone in Lightroom)"), 7000);
      });
      ((r && r.cancelled) || []).forEach((c) => {
        const s = sessions.find((x) => x.name === c.session);
        toast("Editing cancelled in Lightroom Classic · " + (s ? sessionTitle(s) : sessionLabel(c.session).date) + (c.discarded ? " · " + plural(c.discarded, "change", "changes") + " discarded there" : ""), 7000);
      });
      if (r && r.goto) {
        const s = sessions.find((x) => x.name === r.goto);
        if (s) showSession(s); else toast("That session is not in Stillpoint anymore.", 6000, { warn: true });
      }
    }, () => {}).finally(() => { lrLiveTimer = setTimeout(checkLrLive, 3000); });
  }
  // Export to Stillpoint terminou: aviso "Edited n / m · sessão" (a etiqueta da sessão já mudou com a lista nova)
  function lightroomExported(e) {
    // As prévias dessa sessão passam a ser as editadas: esquece as guardadas e mostra de novo
    forgetSessionPreviews(e.session);
    const s = sessions.find((x) => x.name === e.session);
    const title = s ? sessionTitle(s) : sessionLabel(e.session).date;
    let text = e.found && e.total ? "Edited " + e.edited + " / " + e.total + " · " + title : plural(e.count, "edited photo", "edited photos") + " arrived from Lightroom Classic · " + title;
    if (e.cleared > 0) text += " · " + plural(e.cleared, "edit", "edits") + " removed (no edit in Lightroom anymore; in the trash)";
    if (e.failed > 0) text += " · " + plural(e.failed, "photo", "photos") + " could not be exported";
    // O recorte ajustado no Lightroom virou o alinhamento dessas fotos (decisão do dono, 2026-11-10)
    const aligned = (e.aligned || []).map((n) => pad(n));
    if (aligned.length) {
      const which = aligned.length === 1 ? "photo " + aligned[0] : "photos " + aligned.slice(0, -1).join(", ") + " and " + aligned[aligned.length - 1];
      text += " · " + which + " aligned from Lightroom";  // (curto: o aviso comprido cobria os botões; decisão do dono, 2026-11-10)
      log("Lightroom Classic: the crop adjusted there is now the alignment of " + which + " · " + title, "ok");
      if (!$("exportOverlay").classList.contains("hidden")) renderExport();
    }
    toast(text, e.failed > 0 ? 9000 : TOAST_MS, e.failed > 0 ? { warn: true } : undefined);
  }
  function setAdobeEditing(map) {
    const next = map || {};
    if (JSON.stringify(next) === JSON.stringify(editingBySession)) return;
    editingBySession = next;
    checkLrLive();
    renderSessionListSoon();
    if (currentSession) sessionHead(currentSession);
    sessionGallery.refreshBadges();
    if (!$("projectOverlay").classList.contains("hidden") && !(document.activeElement && document.activeElement.closest && document.activeElement.closest("#projectList input[type=text]"))) renderProjectWindow();
    // Export › Edit aberto: a lista, a fileira e o bloco do Lightroom seguem (entrou, Done editing, Cancel editing)
    if (!$("exportOverlay").classList.contains("hidden") && exp.step === 2) renderExport();
  }
  // A sessão tem fotos no Lightroom Classic agora (etiqueta In Lightroom)
  function inLightroom(name) { const m = editingBySession[name]; return !!m && Object.values(m).includes("lr"); }
  function deletedTag(count) {
    const t = document.createElement("span");
    t.className = "missing-tag deleted-tag";
    t.textContent = count + " deleted";
    t.dataset.itip = plural(count, "photo of this session is", "photos of this session are") + " in the Trash (top bar). Restore brings " + (count === 1 ? "it" : "them") + " back.";
    return t;
  }
  function refreshDeleted() {
    if (typeof window.trashList !== "function") return;
    Promise.resolve(window.trashList()).then((r) => {
      const map = {};
      (r && r.items || []).forEach((i) => { if (!i.whole && !i.restored && !i.isProject && i.session && (+i.photos || 0) > 0) map[i.session] = (map[i.session] || 0) + (+i.photos || 0); });
      if (JSON.stringify(map) === JSON.stringify(deletedBySession)) return;
      deletedBySession = map;
      renderSessionListSoon();
      if (currentSession) sessionHead(currentSession);
      if (!$("projectOverlay").classList.contains("hidden") && !(document.activeElement && document.activeElement.closest && document.activeElement.closest("#projectList input[type=text]"))) renderProjectWindow();
      if (!$("exportOverlay").classList.contains("hidden")) renderExportList();
    }, () => {});
  }
  function missingTag(count) {
    const t = document.createElement("span");
    t.className = "missing-tag";
    t.textContent = count + " missing";
    t.title = plural(count, "photo was", "photos were") + " refused by the camera during the shoot (a camera asked to shoot again too soon after its previous photo).";
    return t;
  }

  // ---- Várias sessões de uma vez (opções A e D, decisão do dono 2026-11-01) ----
  // Cmd/Ctrl+clique marca/desmarca, Shift+clique (e Shift+↑ ↓) marca um intervalo; o botão direito
  // e a tecla Delete agem em todas. A janela Project tem o "Delete…" para as marcadas nela.
  const sessSel = new Set();
  let selAnchor = "";
  function visibleSessionRows() { return [...ui.sessionList.querySelectorAll("li.folder")].filter((x) => !x.classList.contains("hidden")); }
  function selectRange(from, to) {
    const names = visibleSessionRows().map((x) => x.dataset.name);
    let a = names.indexOf(from), b = names.indexOf(to);
    if (a < 0) a = b;
    if (b < 0) return;
    sessSel.clear();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) sessSel.add(names[i]);
  }
  function clearSelection() { if (!sessSel.size) return; sessSel.clear(); renderSessionList(); }
  function selectionActive() { return sessSel.size > 1; }
  let sessDownMods = null;  // teclas apertadas no último "pointerdown" de uma sessão
  function pruneSelection() { [...sessSel].forEach((n) => { if (!sessions.some((x) => x.name === n)) sessSel.delete(n); }); }
  function moveMany(names, toProject) {
    applyMove(names, toProject).then((ok) => {
      if (!ok) return;
      recordAction({ label: (toProject ? "Add to project: " : "Remove from project: ") + plural(names.length, "session", "sessions"),
                     undo: () => applyMove(names, !toProject), redo: () => applyMove(names, toProject) });
      sessSel.clear();
      renderSessionList();
    });
  }
  // Apagar várias (a lista da tela principal e a janela Project): um aviso, um passo no Desfazer
  function deleteMany(names, after) {
    const list = names.map((n) => sessions.find((x) => x.name === n)).filter(Boolean);
    if (!list.length) return;
    if (list.length === 1) { deleteSessionAsk(list[0]); return; }
    const photos = list.reduce((t, x) => t + sessionItems(x).length, 0);
    const inProject = list.filter((x) => x.inProject).length;
    dialog("Delete " + list.length + " sessions?", plural(photos, "photo", "photos") + " from " + list.map((x) => sessionLabel(x.name).date).join(", ") +
      " go to the Trash (top bar), where they stay for " + trash.days + " days." +
      (inProject ? " " + (inProject === list.length ? "They are" : inProject + " of them are") + " in the project; the project keeps them in its own trash." : ""), [
      { label: "Cancel" },
      { label: "Delete " + list.length + " sessions", danger: true, onClick: () => {
        const ns = list.map((x) => x.name);
        sessSel.clear();
        toast(plural(ns.length, "session", "sessions") + " deleted");
        log("Deleted " + plural(ns.length, "session", "sessions") + ": " + ns.map((n) => sessionLabel(n).date).join(", "), "ok");
        ns.forEach((n) => flyToTrash(n, () => window.deleteSession(n)));
        recordAction({ trash: { sessions: ns.slice() }, label: "Delete " + plural(ns.length, "session", "sessions"),
          undo: () => Promise.all(ns.map((n) => restoreSession(n))).then((r) => r.some(Boolean)),
          redo: () => { ns.forEach((n) => window.deleteSession(n)); } });
        if (after) after();
      } },
    ]);
  }
  function multiSessionMenu(e) {
    const names = [...sessSel], list = names.map((n) => sessions.find((x) => x.name === n)).filter(Boolean);
    const outside = list.filter((x) => !x.inProject).map((x) => x.name), inside = list.filter((x) => x.inProject).map((x) => x.name);
    const items = [{ html: el("div", "project-menu-label", plural(list.length, "session", "sessions") + " selected") }];
    if (project.open && outside.length) items.push({ label: "Add " + outside.length + " to project", onClick: () => moveMany(outside, true) });
    if (project.open && inside.length) items.push({ label: "Remove " + inside.length + " from project", onClick: () => moveMany(inside, false) });
    // Rótulo em várias sessões de uma vez (um passo só no Desfazer)
    const labeled = list.filter((x) => x.label);
    items.push({ label: "Add label to " + list.length + " sessions…", onClick: () => editManyLabels(list) });
    if (labeled.length) items.push({ label: "Remove " + plural(labeled.length, "label", "labels"), onClick: () => setManyLabels(labeled, "") });
    if (items.length > 1) items.push("-");
    items.push({ label: "Delete " + list.length + " sessions…", danger: true, onClick: () => deleteMany(names) });
    popupMenuAt(e.clientX, e.clientY, items);
  }
  function focusRow(name) {
    const row = [...ui.sessionList.querySelectorAll("li.folder")].find((x) => x.dataset.name === name);
    if (!row) return;
    ui.sessionList.querySelectorAll("li.folder").forEach((x) => { x.tabIndex = x === row ? 0 : -1; });
    row.focus();
  }
  // Redesenho "de fundo" (medição das proporções, lista nova vinda do programa): com o botão do mouse apertado na
  // lista, espera soltar. Redesenhar no meio do clique trocava a linha e o clique se perdia (Record 1, 2026-11-04).
  let listHeld = false, listRenderPending = false;
  ui.sessionList.addEventListener("pointerdown", () => { listHeld = true; }, true);
  window.addEventListener("pointerup", () => { listHeld = false; if (listRenderPending) { listRenderPending = false; setTimeout(() => { if (!sessDrag) renderSessionList(); }, 0); } }, true);
  window.addEventListener("pointercancel", () => { listHeld = false; }, true);
  function renderSessionListSoon() { if (listHeld || sessDrag) { listRenderPending = true; return; } renderSessionList(); }
  function renderSessionList() {
    if (sessDrag) sessEndDrag(null);
    pruneSelection();  // a linha arrastada vai sumir: termina o arraste
    ui.sessionList.innerHTML = "";
    ui.noSessions.classList.toggle("hidden", sessions.length > 0);
    const projectOpen = !!project.open;
    // Com projeto aberto: as sessões do projeto primeiro; as outras sob o grupo "Not in project",
    // recolhido por padrão (abre ao clicar, ao tirar uma sessão do projeto e quando a sessão
    // aberta está nele)
    const ordered = projectOpen ? sessions.filter((s) => s.inProject).concat(sessions.filter((s) => !s.inProject)) : sessions;
    if (projectOpen && currentSession && sessions.some((x) => x.name === currentSession.name && !x.inProject)) notInProjectOpen = true;
    let dividerDone = false;
    const addDivider = () => {
      if (dividerDone) return;
      dividerDone = true;
      const n = sessions.filter((x) => !x.inProject).length;
      const d = el("li", "folder-divider" + (notInProjectOpen && n ? " open" : "") + (n ? "" : " empty"));
      d.innerHTML = '<span class="chev">' + icon("right", 10) + '</span><span>Not in project</span><span class="line"></span><span class="n"></span>';
      d.querySelector(".n").textContent = n;
      d.dataset.tip = "Not in project · " + n;
      d.title = (n ? (notInProjectOpen ? "Hide" : "Show") + " the sessions still only in the app. " : "No session outside the project. ") + "Drop a session here to take it out of the project.";
      d.addEventListener("click", () => { if (n) { notInProjectOpen = !notInProjectOpen; renderSessionList(); } });
      ui.sessionList.appendChild(d);
    };
    if (projectOpen && !sessions.some((x) => x.inProject)) {
      // Projeto sem sessões: um espaço de verdade para soltar (senão a área do projeto some)
      const ph = el("li", "folder-placeholder");
      ph.innerHTML = '<span>' + icon("session", 16) + '</span><span>' + (project.available === false
        ? "The project folder is not reachable.<br>Sessions you shoot now stay in the app."
        : "No sessions in the project yet.<br>Drag one here or shoot.") + '</span>';
      ui.sessionList.appendChild(ph);
    }
    ordered.forEach((s) => {
      if (projectOpen && !s.inProject) addDivider();
      const label = sessionLabel(s.name);
      const count = sessionItems(s).length;
      const li = document.createElement("li");
      li.className = "folder" + (currentSession && currentSession.name === s.name ? " active" : "");
      li.dataset.name = s.name;
      li.dataset.tip = (s.label ? s.label + " · " : "") + label.date;  // legenda da barra só de ícones (tela cheia)
      const mixed = ratioInfoCached(s.name) && ratioInfoCached(s.name).mixed;
      const warns = [s.missing > 0 ? s.missing + " missing" : "", deletedBySession[s.name] ? deletedBySession[s.name] + " deleted" : "", mixed ? "Mixed ratios" : ""].filter(Boolean);
      if (warns.length) { li.classList.add("warn"); li.dataset.tipWarn = warns.join(" · "); }  // aviso âmbar: o ícone da barra só de ícones também fica âmbar
      if (projectOpen && !s.inProject && !notInProjectOpen) li.classList.add("hidden");
      li.innerHTML = icon("session", 16) + '<div><div class="folder-date"></div><div class="folder-meta"></div></div>';
      if (sessSel.has(s.name) && selectionActive()) li.classList.add("multi");
      li.querySelector(".folder-date").textContent = s.label ? s.label + " · " + label.date : label.date;
      li.querySelector(".folder-meta").textContent = [plural(count, "photo", "photos"), label.detail].filter(Boolean).join(" · ");
      if (deletedBySession[s.name]) li.querySelector(".folder-meta").after(deletedTag(deletedBySession[s.name]));
      if (s.missing > 0) li.querySelector(".folder-meta").after(missingTag(s.missing));
      if (mixed) li.querySelector(".folder-meta").after(mixedTag(s.name, ratioInfoCached(s.name)));
      if (editTagFor(s.name)) li.querySelector(".folder-meta").after(editTagFor(s.name));
      if (projectOpen) {
        // Só a etiqueta de editadas (estar no projeto é a posição na lista)
        if (s.inProject && s.edited > 0) li.querySelector(".folder-meta").after(projectTag(s, true));
        if (!s.inProject) {
          const add = el("button", "btn btn-link btn-small folder-add", "Add to project ↑");
          // Com Cmd/Ctrl/Shift o clique é de seleção: o botão não age e o clique segue para a linha
          add.addEventListener("click", (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.stopPropagation(); moveToProject(s.name, true); });
          li.querySelector("div").appendChild(add);
        }
      }
      // Segurar e arrastar: para o botão do projeto (barra de cima) = entra; para "Not in project" = sai;
      // para o botão da lixeira = apaga (este vale também sem projeto aberto)
      li.addEventListener("pointerdown", (e) => {
        sessDownMods = { name: s.name, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, t: Date.now() };
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        photoKeys = false;
        // Clique simples desfaz a seleção já aqui: o sessPointerDown redesenha a lista e o "click" nem chega à linha
        // Exceção: segurar uma das várias marcadas guarda a seleção para arrastar todas (se não arrastar, o soltar desfaz)
        const keep = e.button === 0 && sessSel.size > 1 && sessSel.has(s.name);
        if (e.button === 0 && sessSel.size && !keep) sessSel.clear();
        sessPointerDown(e, li, s, keep);
      });
      li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        // Várias selecionadas e o clique numa delas: o menu age em todas
        if (sessSel.size > 1 && sessSel.has(s.name)) { multiSessionMenu(e); return; }
        if (sessSel.size) { sessSel.clear(); visibleSessionRows().forEach((x) => x.classList.remove("multi")); }
        const x = e.clientX, y = e.clientY;
        // Relê a lista antes (fotos editadas podem ter chegado por fora) e abre com os dados novos
        Promise.resolve(window.listSessions()).then((list) => {
          if (Array.isArray(list)) setSessions(list);
          sessionContextMenu({ clientX: x, clientY: y }, sessions.find((z) => z.name === s.name) || s);
        }, () => sessionContextMenu({ clientX: x, clientY: y }, s));
      });
      if (s.saved) {
        li.querySelector(".folder-meta").after(savedTag());
        li.title = "Already exported. It leaves the app when you close Stillpoint (the exported copy stays where you exported it).";
      }
      const toggle = () => { if (sessSel.has(s.name)) sessSel.delete(s.name); else sessSel.add(s.name); selAnchor = s.name; };
      li.addEventListener("click", (ev) => {
        // Vale a tecla que estava apertada ao pressionar o botão do mouse (soltar o Cmd antes de soltar o
        // botão não vira um clique simples)
        const e = sessDownMods && sessDownMods.name === s.name && Date.now() - sessDownMods.t < 2000 ? sessDownMods : ev;
        sessDownMods = null;
        if (e.metaKey || e.ctrlKey) {
          // A aberta entra na seleção junto (como no Finder)
          const open = currentSession && currentSession.name;
          if (!sessSel.size && open && open !== s.name) sessSel.add(open);
          toggle();
          // Nunca fica uma seleção "invisível" de uma sessão só: sobrando uma, ela é a aberta
          if (sessSel.size === 1) {
            const only = [...sessSel][0];
            sessSel.clear();
            const o = sessions.find((x) => x.name === only);
            if (o && only !== open) { showSession(o); return; }
          } else if (sessSel.size > 1 && !sessSel.has(open)) {
            // A aberta saiu da seleção: abre a primeira das que ficaram marcadas
            const next = sessions.find((x) => sessSel.has(x.name));
            if (next) { showSession(next); return; }
          }
          renderSessionList(); return;
        }
        if (e.shiftKey) { selectRange(selAnchor || (currentSession && currentSession.name) || s.name, s.name); renderSessionList(); return; }
        sessSel.clear(); selAnchor = s.name; photoKeys = false;
        showSession(s);
      });
      // Teclado: o Tab passa só por uma sessão (a aberta, ou a primeira); ↑ ↓ trocam de sessão;
      // Shift+↑ ↓ marcam um intervalo; Delete apaga (a seleção, ou esta); Esc desfaz a seleção
      li.tabIndex = -1;
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault(); e.stopPropagation();
          showSession(s);
          return;
        }
        if (e.key === "Delete" || e.key === "Backspace") {
          if (photoKeys && sessSel.size < 2) return;  // o teclado está nas fotos: o Delete é delas (tratador geral)
          e.preventDefault(); e.stopPropagation();
          if (sessSel.size > 1) deleteMany([...sessSel]); else deleteSessionAsk(s);
          return;
        }
        if (e.key === "Escape" && selectionActive()) { e.preventDefault(); e.stopPropagation(); clearSelection(); focusRow(s.name); return; }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault(); e.stopPropagation();
        photoKeys = false;  // de volta às sessões
        const rows = [...ui.sessionList.querySelectorAll("li.folder")].filter((x) => x.getClientRects().length > 0);
        const next = rows[rows.indexOf(li) + (e.key === "ArrowDown" ? 1 : -1)];
        if (!next) return;
        if (e.shiftKey) {
          if (!selAnchor || !sessSel.size) selAnchor = s.name;
          selectRange(selAnchor, next.dataset.name);
          renderSessionList(); focusRow(next.dataset.name);
          return;
        }
        sessSel.clear();
        const target = sessions.find((z) => z.name === next.dataset.name);
        if (target) showSession(target);
        focusRow(next.dataset.name);
      });
      ui.sessionList.appendChild(li);
    });
    if (projectOpen) addDivider();  // também sem sessões fora: é o alvo para tirar do projeto arrastando
    // Uma sessão só no Tab: a aberta (ou a primeira visível)
    const rowsNow = [...ui.sessionList.querySelectorAll("li.folder")].filter((x) => !x.classList.contains("hidden"));
    const tabRow = rowsNow.find((x) => x.classList.contains("active")) || rowsNow[0];
    if (tabRow) tabRow.tabIndex = 0;
  }

  // Uma foto por câmera: o RAW e o JPEG da mesma câmera ficam juntos (a prévia
  // usa o JPEG quando existe). Nome: o modelo da câmera, quando ela é conhecida.
  function sessionItems(session) {
    const items = [];
    const byGroup = {};
    session.photos.forEach((p) => {
      const group = p.camera ? pad(p.order) + "_" + p.camera : p.file;
      let item = byGroup[group];
      if (!item) {
        const cam = cameras.find((c) => c.name === p.camera);
        item = byGroup[group] = {
          group: group, movable: !!p.camera,
          session: session.name, order: p.order, files: [],
          title: cam ? shortModel(cam.model) : p.camera || p.file,
          subtitle: cam ? p.camera : "",
        };
        items.push(item);
      }
      item.files.push(p);
    });
    items.forEach((item) => {
      const pick = item.files.find((f) => /\.jpe?g$/i.test(f.file)) || item.files.find((f) => f.previewable) || item.files[0];
      item.file = pick.file;
      item.previewable = pick.previewable;
    });
    return items;
  }
  let sessionTitles = "";

  function sessionHead(session) {
    const label = sessionLabel(session.name);
    const r = ratioInfoCached(session.name);
    const mixed = r && r.mixed;
    sessionGallery.setHead(label.date,  // a data já tem os segundos
      editing.on ? "Drag the photos, or select and use the arrows (Shift+click or " + (upd.info && upd.info.os === "windows" ? "Ctrl" : "Cmd") + "+click selects several). Then save the order."
                 : [mixed ? ratioShortText(r) : "", label.detail].filter(Boolean).join(" · "),
      headTags(session, r));
  }
  function headTags(session, r) {
    const f = document.createDocumentFragment();
    if (r && r.mixed) f.appendChild(mixedTag(session.name, r));
    if (deletedBySession[session.name]) f.appendChild(deletedTag(deletedBySession[session.name]));
    if (editTagFor(session.name)) f.appendChild(editTagFor(session.name));
    return f.childNodes.length ? f : null;
  }

  // =================== Proporções misturadas numa sessão (Parte 3 da Proporção) ===================
  // O app mede a proporção de cada foto na prévia (como o Test shot) e compara entre as câmeras da sessão.
  // Fotos fora da proporção mais comum ganham a marca; a sessão ganha a etiqueta "Mixed ratios" (lista,
  // cabeçalho, barra de ícones) e, no primeiro disparo com mistura, uma janela com o que fazer.
  const RATIOS = { "3:2": 3 / 2, "4:3": 4 / 3, "16:9": 16 / 9, "1:1": 1 };
  const RATIO_ORDER = ["3:2", "4:3", "16:9", "1:1"];
  const ratioInfo = {};          // sessão → { key, byGroup, mixed, common, marked, keep, suggest, counts }
  const ratioPending = {};       // sessão → Promise da medida em andamento
  let ratioWarned = {};          // sessão → assinatura já avisada (só em memória: ao reabrir o app avisa de novo)
  const ratioLogged = new Set(); // sessões já anotadas na Activity neste uso do app
  let sessionCrop = {};          // sessão → proporção escolhida para o Export ("Crop on export")
  try { sessionCrop = JSON.parse(localStorage.getItem("stillpoint.sessionCrop") || "{}") || {}; } catch (e) {}
  function saveSessionCrop() { try { localStorage.setItem("stillpoint.sessionCrop", JSON.stringify(sessionCrop)); } catch (e) {} }
  function ratioKey(session) { return session.photos.map((p) => p.file).join("|"); }
  function ratioInfoCached(name) { const r = ratioInfo[name]; return r && r.done ? r : null; }
  // Quanto da foto sobra ao recortar da proporção a para a b (fração da área)
  function keepFraction(a, b) { const ra = RATIOS[a], rb = RATIOS[b]; if (!ra || !rb) return 1; return rb < ra ? rb / ra : ra / rb; }
  function measureSessionRatios(session) {
    const key = ratioKey(session);
    const have = ratioInfo[session.name];
    if (have && have.key === key) return ratioPending[session.name] || Promise.resolve(have);
    const items = sessionItems(session);
    const found = {};
    let tall = 0;  // fotos em pé
    const probes = items.filter((i) => i.file && i.previewable).map((item) => sessionPhoto(session.name, item.file, 320).then((url) => new Promise((done) => {
      if (!url) return done();
      const probe = new Image();
      probe.onload = () => { found[item.group] = ratioName(probe.naturalWidth, probe.naturalHeight); if (probe.naturalHeight > probe.naturalWidth) tall++; done(); };
      probe.onerror = () => done();
      probe.src = url;
    })));
    const pending = Promise.all(probes).then(() => {
      delete ratioPending[session.name];
      const groups = Object.keys(found);
      const counts = {};
      groups.forEach((g) => { counts[found[g]] = (counts[found[g]] || 0) + 1; });
      const present = Object.keys(counts);
      // Proporção mais comum; em empate, a de menor área (decisão do dono, 2026-11-02)
      // (a "comum" em empate é a de maior área num sensor 3:2, ex.: 3 em 3:2 e 3 em 16:9 → comum 3:2, marcadas as 16:9)
      const common = present.slice().sort((a, b) => counts[b] - counts[a] || keepFraction("3:2", b) - keepFraction("3:2", a) || RATIO_ORDER.indexOf(a) - RATIO_ORDER.indexOf(b))[0] || "";
      const marked = groups.filter((g) => found[g] !== common);
      // Quanto sobra, em média por foto, ao recortar tudo para cada proporção
      const keep = {};
      RATIO_ORDER.forEach((t) => { keep[t] = groups.length ? Math.round(groups.reduce((sum, g) => sum + keepFraction(found[g], t), 0) / groups.length * 100) : 100; });
      // Sugestão: a proporção presente na sessão que perde menos pixels
      const suggest = present.slice().sort((a, b) => keep[b] - keep[a] || counts[b] - counts[a])[0] || common;
      // Orientação do Aspect ratio (pedido do dono, 2026-11-10): a das fotos (a maioria) e quanto sobra, em média, ao
      // recortar para cada proporção na orientação contrária (foto deitada, recorte em pé: 1 / (foto × recorte))
      const natural = tall > groups.length / 2 ? "v" : "h";
      const keepTurned = {};
      RATIO_ORDER.forEach((t) => { keepTurned[t] = groups.length ? Math.round(groups.reduce((sum, g) => sum + 1 / ((RATIOS[found[g]] || 1) * RATIOS[t]), 0) / groups.length * 100) : 100; });
      const info = { key, done: true, byGroup: found, counts, present, common, marked, keep, keepTurned, natural, suggest, mixed: present.length > 1 };
      ratioInfo[session.name] = info;
      if (info.mixed && !ratioLogged.has(session.name)) { ratioLogged.add(session.name); log("Mixed ratios: " + ratioText(info, session), "warn", "Open Camera settings to match the cameras, or crop on export."); }
      // Na tela: miniaturas, cabeçalho e lista
      if (currentSession && currentSession.name === session.name) { sessionGallery.refreshMarks(); if (!playTimer) sessionHead(session); }
      renderSessionListSoon();
      if (!$("projectOverlay").classList.contains("hidden") && !(document.activeElement && document.activeElement.closest && document.activeElement.closest("#projectList input[type=text]"))) renderProjectWindow();  // (não no meio de digitar um rótulo)
      return info;
    });
    ratioInfo[session.name] = { key, done: false };
    ratioPending[session.name] = pending;
    return pending;
  }
  // Mede as sessões ainda sem medida, uma de cada vez (as etiquetas da lista aparecem conforme ficam prontas)
  let ratioQueueRunning = false;
  function measureAllSessions() {
    if (ratioQueueRunning) return;
    const next = sessions.find((s) => { const r = ratioInfo[s.name]; return !r || r.key !== ratioKey(s); });
    if (!next) return;
    ratioQueueRunning = true;
    measureSessionRatios(next).then(() => { ratioQueueRunning = false; measureAllSessions(); }, () => { ratioQueueRunning = false; });
  }
  // Número da câmera na sessão ("02"), a partir do grupo "02_T7_1"
  function groupNumber(g) { return g.replace(/_.*$/, ""); }
  // "Cameras 02 and 04 shot 16:9; the others 3:2." (três proporções: "Camera 02 shot 16:9, camera 04 shot 4:3; the others 3:2.")
  function ratioText(info) {
    const parts = info.present.filter((r) => r !== info.common).map((r) => {
      const cams = Object.keys(info.byGroup).filter((g) => info.byGroup[g] === r).map(groupNumber).sort();
      const who = cams.length === 1 ? cams[0] : cams.slice(0, -1).join(", ") + " and " + cams[cams.length - 1];
      return { plural: cams.length > 1, text: who + " shot " + r };
    });
    const list = parts.map((p, i) => (i === 0 ? (p.plural ? "Cameras " : "Camera ") : (p.plural ? "cameras " : "camera ")) + p.text).join(", ");
    return list + "; the others " + info.common + ".";
  }
  // "2 shot 16:9" (subtítulo da sessão)
  function ratioShortText(info) {
    return info.present.filter((r) => r !== info.common).map((r) => Object.keys(info.byGroup).filter((g) => info.byGroup[g] === r).length + " shot " + r).join(", ");
  }
  // A orientação escolhida no Export (sessão → "h" / "v"; sem escolha, a das fotos) vale também nos avisos da janela
  // principal: em pé, 3:2 aparece como 2:3 e o "keeps" é o da orientação (pedido do dono, 2026-11-11)
  const sessionOrient = {};
  function mainOrient(name, info) { return (name && sessionOrient[name]) || (info && info.natural) || "h"; }
  function mainRatioName(name, r, info) { return mainOrient(name, info) === "v" ? RATIO_TURNED[r] || r : r; }
  function mainKeep(name, r, info) { return mainOrient(name, info) !== ((info && info.natural) || "h") && info.keepTurned ? info.keepTurned[r] : info.keep[r]; }
  function mixedTipText(name, info) {
    const r = sessionCrop[name];
    return ratioText(info) + (r ? " Crop on export: " + mainRatioName(name, r, info) + " (keeps " + mainKeep(name, r, info) + "%)." : "");
  }
  function mixedTag(name, info) {
    const t = el("span", "missing-tag mixed-tag", "Mixed ratios");
    t.dataset.itip = mixedTipText(name, info);
    return t;
  }
  function ratioButtonLabel(r, info) { return "Crop on export to " + mainRatioName("", r, info) + " (keeps " + info.keep[r] + "%)"; }
  function chooseSessionCrop(name, r, info) {
    sessionCrop[name] = r;
    delete sessionOrient[name];
    saveSessionCrop();
    const s = sessions.find((x) => x.name === name);
    if (s) { s.crop = r + "|0.500|0.500"; if (typeof window.setSessionCrop === "function") window.setSessionCrop(name, s.crop); }
    if (exp.settings[name]) exp.settings[name].crop.loaded = false;  // o Export relê a escolha
    log("Crop on export: " + mainRatioName(name, r, info) + " for " + sessionLabel(name).date, "ok", "Keeps " + info.keep[r] + "% of the photos on average. The photos are not changed; Export sessions will use it.");
    if (currentSession && currentSession.name === name) sessionHead(currentSession);
  }
  // Aviso (janela), uma vez por combinação de câmeras/proporções por uso do app
  // batch: as sessões do mesmo disparo ("Sessions" > 1); a escolha feita na janela vale para todas as misturadas
  function maybeWarnMixed(session, info, batch) {
    if (!info.mixed) return;
    // Com as câmeras alinhadas a janela não abre (decisão M1 do dono, 2026-11-26): a proporção foi escolhida no Align
    // cameras e a sessão já nasceu com ela. Ficam a etiqueta na lista e a linha do disparo em âmbar.
    if (rigOf(session)) {
      if (/^Done/.test(ui.progress.textContent) && !/Mixed ratios/.test(ui.progress.textContent)) { ui.progress.textContent += " · Mixed ratios"; ui.progress.classList.add("warn"); }
      return;
    }
    const names = batch && batch.length ? batch : [session.name];
    let memo = null;
    const chooseAll = (r) => { if (memo) memo.choice = r; names.forEach((n) => {
      const s2 = sessions.find((x) => x.name === n);
      if (!s2) return;
      measureSessionRatios(s2).then((i2) => { if (i2 && i2.mixed && !sessionCrop[n]) chooseSessionCrop(n, r, i2); });
    }); };
    const sig = Object.keys(info.byGroup).sort().map((g) => g + "=" + info.byGroup[g]).join(",");
    // Já avisado nesta combinação: a escolha feita na janela vale também para os disparos seguintes (até mudar o
    // Camera settings, que faz o aviso voltar). "Keep as shot" não guarda nada.
    if (ratioWarned[sig]) { const c = ratioWarned[sig].choice; if (c && !sessionCrop[session.name]) chooseSessionCrop(session.name, c, info); return; }
    memo = ratioWarned[sig] = { choice: null };
    // Linha do disparo em âmbar
    if (/^Done/.test(ui.progress.textContent) && !/Mixed ratios/.test(ui.progress.textContent)) { ui.progress.textContent += " · Mixed ratios"; ui.progress.classList.add("warn"); }
    const others = el("div", "ratio-others");
    others.appendChild(el("span", "ratio-others-label", "Other ratios on export"));
    RATIO_ORDER.filter((r) => r !== info.suggest).forEach((r) => {
      const b = el("button", "btn btn-secondary btn-small ratio-chip"); b.type = "button";
      b.appendChild(document.createTextNode(r + " "));
      b.appendChild(el("span", "dim", "· keeps " + info.keep[r] + "%"));
      b.addEventListener("click", () => { ui.dialogOverlay.classList.add("hidden"); chooseAll(r); });
      others.appendChild(b);
    });
    dialog("Mixed ratios",
      ratioText(info) + "\n\nThe photos in " + (names.length > 1 ? "the " + names.length + " sessions of this shoot" : "this session") + " do not all have the same shape. You can match the cameras, or crop every photo to one ratio when you export (the photos are not changed).",
      [{ label: "Keep as shot", link: true, left: true },
       { label: "Open Camera settings", onClick: () => $("camSettingsBtn").click() },
       { label: ratioButtonLabel(info.suggest, info), primary: true, onClick: () => chooseAll(info.suggest) }],
      others);
  }

  function showSession(session, keepIndex) {
    // Tela cheia tocando: a sessão seguinte continua tocando (pausada, fica pausada)
    const resume = !!playTimer && isFullscreen();
    stopPlay();
    if (editing.on) setEditing(false);
    currentSession = session;
    if ($("exportOverlay").classList.contains("hidden")) photoHurry(session && session.name);
    renderSessionList();
    ui.viewerEmpty.classList.toggle("hidden", !!session);
    ui.sessionGallery.classList.toggle("hidden", !session);
    if (!session) {
      if (isFullscreen()) setFullscreen(false);
      return;
    }

    sessionHead(session);
    const items = sessionItems(session);
    sessionTitles = items.map((i) => i.title).join("|");
    sessionGallery.setItems(items, keepIndex ? sessionGallery.index : 0);
    measureSessionRatios(session);  // (as marcas de proporção aparecem quando a medida fica pronta)
    if (resume && isFullscreen() && !editing.on) togglePlay();
  }

  // As câmeras podem conectar depois que a sessão já está na tela: atualiza os nomes
  function refreshSessionTitles() {
    if (!currentSession || playTimer || editing.on) return;
    const titles = sessionItems(currentSession).map((i) => i.title).join("|");
    if (titles !== sessionTitles) showSession(currentSession, true);
  }

  // ----- Reordenar as fotos de uma sessão -----
  function setEditing(on) {
    editing.on = on;
    sessionGallery.setDraggable(on);
    sessionGallery.setActions(currentActions());
    ui.sessionGallery.classList.toggle("editing", on);
    updateButtons();
  }

  function startReorder() {
    if (!currentSession) return;
    stopPlay();
    setEditing(true);
    sessionHead(currentSession);
  }

  function stopReorder(save) {
    const session = currentSession;
    const groups = sessionGallery.items.filter((i) => i.movable).map((i) => i.group);
    const changed = groups.join("|") !== sessionItems(session).filter((i) => i.movable).map((i) => i.group).join("|");
    // Números novos já na tela, enquanto os arquivos são renomeados
    if (save && changed) sessionGallery.items.forEach((item, i) => { item.order = i + 1; });
    setEditing(false);
    if (save && changed) saveOrder(session);
    else showSession(session, true);
  }
  // Os arquivos de uma sessão vão ser renumerados na ordem "groups" ("NN_câmera"): as prévias já
  // carregadas passam para os nomes novos (o app renomeia as prévias dele do mesmo jeito)
  function remapPhotoCache(sessionName, groups) {
    const prefix = "sessions/" + sessionName + "/";
    const moved = {};
    Object.keys(photoCache).filter((k) => k.startsWith(prefix)).forEach((k) => {
      const rest = k.slice(prefix.length), cut = rest.lastIndexOf("/");
      const file = rest.slice(0, cut), size = rest.slice(cut);
      const at = groups.findIndex((g) => file.startsWith(g + "_"));
      const renamed = at < 0 ? file : pad(at + 1) + file.slice(groups[at].indexOf("_"));
      moved[prefix + renamed + size] = photoCache[k];
      delete photoCache[k];
    });
    Object.assign(photoCache, moved);
  }
  // Grava a ordem que está na galeria (modo Reorder ou arraste direto); um passo no Desfazer
  function saveOrder(session) {
    if (!session) return;
    const groups = sessionGallery.items.filter((i) => i.movable).map((i) => i.group);
    // As prévias guardadas usam os nomes antigos dos arquivos
    const before = sessionItems(session).filter((i) => i.movable).map((i) => i.group);
    if (before.join("|") === groups.join("|")) return;
    // As miniaturas já carregadas passam para os nomes novos dos arquivos (não precisam ser lidas de novo)
    const clearCache = (order) => remapPhotoCache(session.name, order);
    clearCache(groups);
    window.reorderSession(session.name, ...groups);
    log("Photo order changed in the session from " + sessionLabel(session.name).date, "ok");
    // Desfazer: a ordem anterior, pelos nomes de grupo que os arquivos têm depois de renumerados
    // (o grupo é "NN_câmera"; depois do rename o número muda, então refaz pelo nome da câmera)
    const camOf = (g) => g.replace(/^\d+_/, "");
    const currentGroupsFor = (camOrder) => { const now = sessionItems(sessions.find((x) => x.name === session.name) || session).filter((i) => i.movable); return camOrder.map((c) => (now.find((i) => camOf(i.group) === c) || {}).group).filter(Boolean); };
    recordAction({ label: "Photo order in " + sessionLabel(session.name).date,
      undo: () => { const g = currentGroupsFor(before.map(camOf)); clearCache(g); window.reorderSession(session.name, ...g); },
      redo: () => { const g = currentGroupsFor(groups.map(camOf)); clearCache(g); window.reorderSession(session.name, ...g); } });
  }

  // ----- Tela cheia -----
  const sessionsPanel = document.querySelector(".sessions-panel");
  function setFullscreen(on) {
    if (on && !currentSession) return;
    if (!on) {
      stopPlay();
      if (editing.on) stopReorder(false);
    }
    const entering = on && !isFullscreen();
    sessionsPanel.classList.toggle("fullscreen", on);
    if (!on) setSideWide(false);
    hideRailTip();
    sessionGallery.setActions(currentActions());
    queueHeadFit();
    if (entering) showStageCtrls(CTRLS_REVEAL_MS);  // os controles sobre a foto já aparecem ao entrar
    // Entrar na tela cheia já toca a sessão
    if (entering && !playTimer && !editing.on) togglePlay();
  }
  function isFullscreen() {
    return sessionsPanel.classList.contains("fullscreen");
  }
  // Na tela cheia o Activity fica abaixo da borda e sobe quando o mouse chega embaixo (decisão do dono, 2026-11-11):
  // entra com o mouse na faixa de baixo da janela e sai quando ele se afasta da barra (aberto, fica até ser fechado)
  document.addEventListener("mousemove", (e) => {
    if (!isFullscreen()) { ui.log.classList.remove("peek"); return; }
    const up = ui.log.classList.contains("peek");
    const from = window.innerHeight - (up ? ui.log.getBoundingClientRect().height + 10 : 8);
    ui.log.classList.toggle("peek", e.clientY >= from);
  });
  document.documentElement.addEventListener("mouseleave", () => ui.log.classList.remove("peek"));
  // Barra das sessões na tela cheia: sempre à vista, só com ícones
  const sideAside = ui.sessionList.parentElement;
  // Botão de cima da barra: mostra os nomes (barra larga, fica aberta) ou volta aos ícones
  function setSideWide(on) {
    sessionsPanel.classList.toggle("side-wide", !!on && isFullscreen());
    const b = $("sideWideBtn"), wide = sessionsPanel.classList.contains("side-wide");
    b.title = wide ? "Hide the session names" : "Show the session names";
    b.setAttribute("aria-label", b.title);
    b.setAttribute("aria-pressed", wide ? "true" : "false");
    hideRailTip();
  }
  $("sideWideBtn").addEventListener("click", () => setSideWide(!sessionsPanel.classList.contains("side-wide")));
  // Legenda da barra só de ícones: aparece na hora, ao lado do ícone, no visual do app (no lugar da
  // legenda do sistema, que demora); nos outros lugares fica a do sistema
  const railTip = el("div", "rail-tip hidden");
  document.body.appendChild(railTip);
  let railTipOn = null;
  function railMode() { return isFullscreen() && !sessionsPanel.classList.contains("side-wide"); }
  function hideRailTip() {
    railTip.classList.add("hidden");
    if (railTipOn && railTipOn.dataset.savedTitle !== undefined) { railTipOn.title = railTipOn.dataset.savedTitle; delete railTipOn.dataset.savedTitle; }
    railTipOn = null;
  }
  sideAside.addEventListener("pointerover", (e) => {
    if (!railMode() || sessDrag || e.pointerType === "touch") return;
    const t = e.target.closest("[data-tip], [title]");
    if (!t || !sideAside.contains(t) || t === railTipOn) return;
    hideRailTip();
    const text = t.dataset.tip || t.title;
    if (!text) return;
    // Sem a legenda do sistema por cima desta
    if (t.hasAttribute("title")) { t.dataset.savedTitle = t.title; t.removeAttribute("title"); }
    railTipOn = t;
    railTip.textContent = text;
    // A parte do aviso (data-tip-warn) em âmbar
    if (t.dataset.tipWarn) { railTip.appendChild(document.createTextNode(" · ")); railTip.appendChild(el("span", "warn", t.dataset.tipWarn)); }
    const r = t.getBoundingClientRect();
    railTip.style.left = (sideAside.getBoundingClientRect().right + 8) + "px";
    railTip.style.top = (r.top + r.height / 2) + "px";
    railTip.classList.remove("hidden");
  });
  sideAside.addEventListener("pointerout", (e) => { if (railTipOn && !(e.relatedTarget && railTipOn.contains(e.relatedTarget))) hideRailTip(); });
  sideAside.addEventListener("pointerdown", hideRailTip);
  sideAside.addEventListener("scroll", hideRailTip);
  // A mesma legenda na lista de sessões do Export quando ela está só com miniaturas (tela "Align photos")
  {
    const list = $("exportList");
    list.addEventListener("pointerover", (e) => {
      if (!list.closest(".export-body").classList.contains("aligning") || e.pointerType === "touch") return;
      const t = e.target.closest(".export-item");
      if (!t || t === railTipOn || !t.dataset.tip) return;
      hideRailTip();
      if (t.hasAttribute("title")) { t.dataset.savedTitle = t.title; t.removeAttribute("title"); }
      railTipOn = t;
      railTip.textContent = t.dataset.tip;
      if (t.dataset.tipWarn) { railTip.appendChild(document.createTextNode(" · ")); railTip.appendChild(el("span", "warn", t.dataset.tipWarn)); }
      const r = t.getBoundingClientRect();
      railTip.style.left = (list.getBoundingClientRect().right + 8) + "px";
      railTip.style.top = (r.top + r.height / 2) + "px";
      railTip.classList.remove("hidden");
    });
    list.addEventListener("pointerout", (e) => { if (railTipOn && list.contains(railTipOn) && !(e.relatedTarget && railTipOn.contains(e.relatedTarget))) hideRailTip(); });
    list.addEventListener("pointerdown", hideRailTip);
    list.addEventListener("scroll", hideRailTip);
  }
  // Explicação instantânea ([data-itip]): uma caixa no visual do app, sem a espera da legenda do sistema.
  // PADRÃO (dono, 2026-11-26): todo elemento em que o mouse vira "?" mostra a explicação na mesma caixa e no mesmo
  // lugar do "?" das opções (à direita do elemento; sem espaço, à esquerda). Um elemento com cursor de ajuda e só
  // a legenda do sistema (title) também cai aqui, para nenhum ficar de fora.
  const itip = el("div", "itip hidden");
  document.body.appendChild(itip);
  let itipOn = null, itipTitles = [];
  function hideItip() {
    itip.classList.add("hidden"); itipOn = null;
    itipTitles.forEach(([n, title]) => n.setAttribute("title", title)); itipTitles = [];
  }
  function showItip(t) {
    if (!t || t === itipOn) return;
    hideItip();
    const text = t.dataset.itip || t.getAttribute("title") || "";
    if (!text) return;
    itipOn = t;
    // Sem a legenda do sistema (ex.: o nome da câmera na miniatura) por cima da caixa
    for (let n = t; n && n.nodeType === 1; n = n.parentElement) if (n.hasAttribute("title")) { itipTitles.push([n, n.getAttribute("title")]); n.removeAttribute("title"); }
    itip.textContent = text;
    itip.classList.remove("hidden");
    const r = t.getBoundingClientRect();
    const w = itip.offsetWidth, h = itip.offsetHeight;
    let left = r.right + 8, top = r.top - 8;  // (a mesma conta de placeTip, a do "?")
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 8);
    if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
    itip.style.left = left + "px";
    itip.style.top = Math.max(8, top) + "px";
  }
  // O elemento com explicação: o que tem data-itip ou, sem ele, o que tem legenda do sistema e cursor de ajuda
  function itipTarget(node) {
    if (!node || !node.closest) return null;
    const own = node.closest("[data-itip]");
    if (own) return own;
    const titled = node.closest("[title]");
    return titled && !titled.closest(".info-tip") && getComputedStyle(titled).cursor === "help" ? titled : null;
  }
  document.addEventListener("pointerover", (e) => { if (e.pointerType !== "touch") showItip(itipTarget(e.target)); });
  document.addEventListener("pointerout", (e) => { if (itipOn && !(e.relatedTarget && itipOn.contains(e.relatedTarget))) hideItip(); });
  document.addEventListener("focusin", (e) => showItip(itipTarget(e.target)));
  document.addEventListener("focusout", hideItip);
  document.addEventListener("pointerdown", hideItip, true);
  document.addEventListener("scroll", hideItip, true);
  // Teclas de seleção apertadas: o botão "Add to project" não reage ao ponteiro (o clique só marca)
  const modKeys = (e) => document.body.classList.toggle("mod-keys", e.metaKey || e.ctrlKey || e.shiftKey);
  document.addEventListener("keydown", modKeys, true);
  document.addEventListener("keyup", modKeys, true);
  window.addEventListener("blur", () => document.body.classList.remove("mod-keys"));
  document.addEventListener("mousemove", (e) => { if (document.body.classList.contains("mod-keys") !== (e.metaKey || e.ctrlKey || e.shiftKey)) modKeys(e); });
  function toggleFullscreen() {
    setFullscreen(!isFullscreen());
  }

  // ----- Apagar uma foto -----
  function deleteCurrentPhoto() {
    if (!currentSession || editing.on) return;
    const picked = sessionGallery.selection.map((k) => sessionGallery.items[k]).filter(Boolean);
    if (!picked.length) return;
    stopPlay();
    const session = currentSession.name;
    const one = picked.length === 1, item = picked[0];
    const groups = picked.map((x) => x.group);
    const files = picked.reduce((t, x) => t + x.files.length, 0);
    const what = one ? item.title + (item.subtitle ? " (" + item.subtitle + ")" : "") + ". " : picked.map((x) => pad(x.order || 0)).join(", ") + ". ";
    dialog(one ? "Delete photo " + pad(item.order || sessionGallery.index + 1) + "?" : "Delete " + picked.length + " photos?",
      what + (one ? (item.files.length > 1 ? "Its RAW and JPEG files go" : "The file goes") : plural(files, "file goes", "files go")) + " to the Trash (top bar), where " + (files > 1 ? "they stay" : "it stays") + " for " + trash.days + " days.", [
        { label: "Cancel" },
        { label: "Delete", danger: true, onClick: () => deletePhotosNow(sessionGallery.selection, false) },
      ]);
  }
  // Apaga as fotos (posições na galeria). dropped: soltas em cima da lixeira (a cópia já está lá)
  function deletePhotosNow(indices, dropped) {
    if (!currentSession || editing.on) return;
    const picked = indices.map((k) => sessionGallery.items[k]).filter(Boolean);
    if (!picked.length) return;
    stopPlay();
    const session = currentSession.name;
    const one = picked.length === 1, item = picked[0];
    const groups = picked.map((x) => x.group);
    // As miniaturas encolhem e somem, a foto grande se apaga; só então os arquivos vão embora
    const frames = [...ui.sessionGallery.querySelectorAll(".carousel .frame")];
    const thumbs = indices.map((k) => frames[k]).filter(Boolean);
    const big = ui.sessionGallery.querySelector(".stage img");
    if (dropped) {
      const t = trashTarget();
      if (t && t.animate) t.animate([{ transform: "scale(1)" }, { transform: "scale(1.25)" }, { transform: "scale(1)" }], { duration: 240, easing: "ease-out" });
    } else flyNodesToTrash(thumbs);  // as miniaturas voam até o ícone da lixeira
    thumbs.forEach((t) => t.animate && t.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: "ease-in", fill: "forwards" }));
    if (big && big.animate && big.getAttribute("src")) big.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.85)" }], { duration: 260, easing: "ease-in", fill: "forwards" });
    // A foto grande volta a aparecer quando a próxima carregar (ou, se nada mudar, em 1,5 s)
    const reveal = () => { if (big) big.getAnimations().forEach((a) => a.cancel()); thumbs.forEach((t) => t.isConnected && t.getAnimations().forEach((a) => a.cancel())); };
    const mark = { order: "" }, marked = trashMark(mark);
    setTimeout(() => {
      marked.then(() => window.deletePhotos(session, ...groups));
      if (big) big.addEventListener("load", reveal, { once: true });
      setTimeout(reveal, 1500);
    }, 270);
    const label = one ? "Photo " + pad(item.order || 0) : plural(picked.length, "photo", "photos");
    toast(label + " deleted from the session of " + sessionLabel(session).date);
    recordAction({ trash: { sessions: [session] }, label: "Delete " + (one ? "photo " + pad(item.order || 0) : plural(picked.length, "photo", "photos")) + " from " + sessionLabel(session).date,
      undo: () => restoreSession(session, mark.order), redo: () => trashMark(mark).then(() => window.deletePhotos(session, ...groups)) });
  }

  // Mostra uma sessão que acabou de voltar (relê a lista antes, para ela já estar lá)
  function reopenSession(name, full) {
    return Promise.resolve(window.listSessions()).then((list) => {
      if (Array.isArray(list)) setSessions(list);
      const s = sessions.find((x) => x.name === name);
      if (!s) return;
      showSession(s);
      if (full) setFullscreen(true);
    });
  }
  function deleteCurrentSession() { if (currentSession) deleteSessionAsk(currentSession); }
  // Traz de volta da lixeira do app (sessão inteira ou as fotos apagadas); false se não deu
  // after (opcional): a ordem da lixeira lida antes de apagar (trashMark); traz só o que aquela ação apagou
  function restoreSession(name, after) {
    if (typeof window.restoreSession !== "function") { toast("This build cannot restore deleted sessions yet. Build the app again.", 8000); return false; }
    return Promise.resolve(after ? window.restoreSession(name, String(after)) : window.restoreSession(name)).then((r) => {
      if (r && r.ok) return true;
      toast((r && r.error) || "Could not restore the session.", 8000);
      return false;
    });
  }
  // Apagar sessão: uma cópia da linha voa até o botão da lixeira (encolhendo e sumindo), a linha
  // fecha no lugar e a lixeira dá um pulo; só então a sessão é apagada
  function trashTarget() {
    // Na tela cheia, o botão da lixeira dela; fora, o da barra de cima (o Export não tem lixeira: decisão L1 do dono,
    // 2026-11-10)
    if (isFullscreen() && fullTrashOpenBtn.offsetParent) return fullTrashOpenBtn;
    const b = $("trashBtn");
    return b && b.offsetParent && b.getBoundingClientRect().width ? b : null;
  }
  // Cópias de elementos (miniaturas de fotos) voam até o ícone da lixeira
  function flyNodesToTrash(nodes) {
    const trash = trashTarget();
    const to = trash ? trash.getBoundingClientRect() : null;
    nodes.forEach((node, k) => {
      if (!node || !node.animate) return;
      const from = node.getBoundingClientRect();
      if (!from.width) return;
      const ghost = node.cloneNode(true);
      ghost.classList.add("trash-ghost");
      Object.assign(ghost.style, { left: from.left + "px", top: from.top + "px", width: from.width + "px", height: from.height + "px", margin: "0" });
      document.body.appendChild(ghost);
      const dx = to ? to.left + to.width / 2 - (from.left + from.width / 2) : 0;
      const dy = to ? to.top + to.height / 2 - (from.top + from.height / 2) : -60;
      const a = ghost.animate([{ transform: "translate(0, 0) scale(1)", opacity: 1 },
                               { transform: "translate(" + dx * 0.5 + "px, " + (dy * 0.5 - 30) + "px) scale(.55)", opacity: .9, offset: .5 },
                               { transform: "translate(" + dx + "px, " + dy + "px) scale(.08)", opacity: 0 }],
                              { duration: 520, delay: k * 40, easing: "cubic-bezier(.5, 0, .7, 1)", fill: "forwards" });
      a.onfinish = () => ghost.remove();
      setTimeout(() => ghost.remove(), 1200 + k * 40);
    });
    if (trash && trash.animate) setTimeout(() => trash.animate([{ transform: "scale(1)" }, { transform: "scale(1.25)" }, { transform: "scale(1)" }], { duration: 240, easing: "ease-out" }), 470 + (nodes.length - 1) * 40);
  }
  function flyToTrash(name, done) {
    const inExport = !$("exportOverlay").classList.contains("hidden");
    const full = !inExport && isFullscreen() && currentSession && currentSession.name === name;
    // Tela cheia: a área da foto (miniaturas + foto grande) vai até o ícone da lixeira da tela cheia; Export: a linha
    // da lista dele
    const li = inExport ? [...$("exportList").querySelectorAll("li.export-item")].find((x) => x.dataset.name === name)
      : full ? ui.sessionGallery.querySelector(".stage")
      : [...ui.sessionList.querySelectorAll("li.folder")].find((x) => x.dataset.name === name);
    // Vai para o ícone da lixeira da barra de cima (na tela cheia, para onde ele fica)
    const trash = trashTarget() || (full ? fullTrashBtn : compactActions[0]);
    const from = li && !li.classList.contains("hidden") ? li.getBoundingClientRect() : null;
    const to = trash && trash.offsetParent ? trash.getBoundingClientRect() : null;
    if (!from || !from.width || !li.animate) { done(); return; }
    const ghost = li.cloneNode(true);
    if (full) ghost.classList.add("stage-ghost");
    ghost.classList.add("trash-ghost");
    Object.assign(ghost.style, { left: from.left + "px", top: from.top + "px", width: from.width + "px", height: from.height + "px" });
    document.body.appendChild(ghost);
    const dx = to ? to.left + to.width / 2 - (from.left + from.width / 2) : 0;
    const dy = to ? to.top + to.height / 2 - (from.top + from.height / 2) : 40;
    ghost.animate([{ transform: "translate(0, 0) scale(1)", opacity: 1 },
                   { transform: "translate(" + dx * 0.5 + "px, " + (dy * 0.5 - 30) + "px) scale(.55)", opacity: .9, offset: .5 },
                   { transform: "translate(" + dx + "px, " + dy + "px) scale(.08)", opacity: 0 }],
                  { duration: 520, easing: "cubic-bezier(.5, 0, .7, 1)", fill: "forwards" });
    if (full) {
      // Na tela cheia a foto e as miniaturas se apagam no lugar enquanto a cópia voa
      [li, ui.sessionGallery.querySelector(".carousel-wrap")].forEach((n) => n && n.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, easing: "ease", fill: "forwards" }));
      setTimeout(() => [li, ui.sessionGallery.querySelector(".carousel-wrap")].forEach((n) => n && n.getAnimations().forEach((a) => a.cancel())), 900);
    } else {
      li.animate([{ height: from.height + "px", opacity: 1 }, { height: "0px", opacity: 0, marginTop: "0px", marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px" }],
                 { duration: 360, delay: 120, easing: "ease", fill: "forwards" });
    }
    setTimeout(() => { if (to && trash.animate) trash.animate([{ transform: "scale(1)" }, { transform: "scale(1.25)" }, { transform: "scale(1)" }], { duration: 240, easing: "ease-out" }); }, 470);
    setTimeout(() => { ghost.remove(); done(); }, 540);
  }
  // Soltar no botão da lixeira já é a confirmação: apaga sem perguntar (Cmd+Z ou a Trash trazem de volta)
  function deleteSessionsNow(names) {
    const list = names.map((n) => sessions.find((x) => x.name === n)).filter(Boolean);
    if (!list.length || busy) return;
    const ns = list.map((x) => x.name);
    const wasFull = isFullscreen() && currentSession && ns.includes(currentSession.name);
    const openName = currentSession && currentSession.name;
    sessSel.clear();
    toast(ns.length === 1 ? "Session deleted: " + sessionLabel(ns[0]).date + (list[0].inProject ? " (from the project folder)" : "") : plural(ns.length, "session", "sessions") + " deleted");
    log("Deleted " + (ns.length === 1 ? "session " + sessionLabel(ns[0]).date : plural(ns.length, "session", "sessions") + ": " + ns.map((n) => sessionLabel(n).date).join(", ")), "ok");
    ns.forEach((n) => flyToTrash(n, () => window.deleteSession(n)));
    recordAction({ trash: { sessions: ns.slice() }, label: "Delete " + (ns.length === 1 ? "session " + sessionLabel(ns[0]).date : plural(ns.length, "session", "sessions")),
      undo: () => Promise.all(ns.map((n) => restoreSession(n))).then((r) => {
        const ok = r.some(Boolean);
        // A que estava aberta volta aberta (na tela cheia, se foi apagada nela)
        if (ok && ns.includes(openName)) reopenSession(openName, wasFull);
        return ok;
      }),
      redo: () => { ns.forEach((n) => window.deleteSession(n)); } });
  }
  function deleteSessionAsk(s) {
    const label = sessionLabel(s.name);
    dialog("Delete this session?", "The photos from " + label.date + " go to the Trash (top bar, next to the project), where they stay for " + trash.days + " days" +
      (s.inProject ? ". They leave the session list and the project's Originals folder; the project keeps them in its own trash." : "."), [
      { label: "Cancel" },
      { label: "Delete", danger: true, onClick: () => {
        toast("Session deleted: " + label.date + (s.inProject ? " (from the project folder)" : ""));
        const wasFull = isFullscreen() && currentSession && currentSession.name === s.name;
        flyToTrash(s.name, () => window.deleteSession(s.name));
        // Desfazer: a sessão volta e fica aberta (na tela cheia, se foi apagada nela)
        recordAction({ trash: { sessions: [s.name] }, label: "Delete session " + label.date, undo: () => Promise.resolve(restoreSession(s.name)).then((ok) => { if (ok) reopenSession(s.name, wasFull); return ok; }),
                       redo: () => window.deleteSession(s.name) });
      } },
    ]);
  }

  let playDirection = 1;
  function playStep() {
    const count = sessionGallery.items.length;
    if (count < 2 || !reverseLoop.checked) return sessionGallery.next(false);
    let i = sessionGallery.index + playDirection;
    if (i >= count) { playDirection = -1; i = count - 2; }
    else if (i < 0) { playDirection = 1; i = 1; }
    sessionGallery.select(i, false);  // sem rolar a fileira: só a marca da miniatura anda
  }

  function stopPlay() {
    clearInterval(playTimer);
    playTimer = null;
    playBtn.innerHTML = icon("play");
  }

  function togglePlay() {
    if (playTimer) return stopPlay();
    if (!currentSession || editing.on) return;
    playBtn.innerHTML = icon("pause");
    // (o sentido do vai-e-volta continua o de antes da pausa; pedido do dono, 2026-11-27)
    playTimer = setInterval(playStep, playInterval());
  }

  // =================== Reordenar por foto ===================
  const order = { open: false, capturing: false, session: null };
  const orderGallery = Gallery(ui.orderGallery, {
    draggable: true,
    // Cada mudança de ordem (arrastar ou setas) é um passo no Desfazer, mesmo antes de "Save";
    // esses passos somem quando a janela fecha
    onReorder: (items, before) => {
      const after = items.slice();
      recordAction({ label: "Photo order in Reorder by photo", orderWindow: true,
        undo: () => (order.open ? orderGallery.setOrder(before) : false),
        redo: () => (order.open ? orderGallery.setOrder(after) : false) });
    },
    load: (item, size) => orderPhoto(item.session, item.file, size),
  });
  // Teste rápido do Camera settings (fotos temporárias, as mesmas do "Reorder by photo")
  const csGallery = Gallery($("csGallery"), {
    draggable: false,
    fitThumbs: true,
    // Foto que saiu numa proporção diferente da que a câmera informa (medida pelo Match): seleção âmbar tracejada
    warnItem: (item) => !!(csTest.ratios[item.name] && csTest.ratios[item.name].differs),
    warnTip: (item) => ratioWhy(csTest.ratios[item.name]),
    load: (item, size) => orderPhoto(item.session, item.file, size),
  });
  // Só a fileira de miniaturas (maiores); clicar numa abre a foto grande por cima da
  // janela, com ← → e Esc. "Hide photos" recolhe a fileira.
  let csZoom = false, csCollapsed = false;
  const csHideBtn = button("Hide photos", () => csSetCollapsed(!csCollapsed), { kind: "btn-link" });
  csGallery.setStageTools([
    button("", () => csGallery.prev(), { icon: "left", title: "Previous camera" }),
    button("", () => csGallery.next(), { icon: "right", title: "Next camera" }),
    button("Close", () => csSetZoom(false), { title: "Close (Esc)" }),
  ]);
  function csSetZoom(on) {
    csZoom = !!on && csTest.has;
    $("csTestBox").classList.toggle("zoom", csZoom);
  }
  function csSetCollapsed(on) {
    const wrap = $("csTestBox").querySelector(".carousel-wrap");
    if (on && !csCollapsed && wrap && !wrap.classList.contains("hidden") && wrap.offsetHeight) {
      // Recolhe deslizando; no fim esconde de fato
      csCollapsed = true;
      csHideBtn.textContent = "Show photos";
      csSetZoom(false);
      slideClosed(wrap, () => { if (csCollapsed) $("csTestBox").classList.add("collapsed"); });
      return;
    }
    const opening = !on && csCollapsed;
    csCollapsed = !!on;
    $("csTestBox").classList.toggle("collapsed", csCollapsed);
    if (opening && wrap) slideOpen(wrap);
    csHideBtn.textContent = csCollapsed ? "Show photos" : "Hide photos";
    if (csCollapsed) csSetZoom(false);
  }
  $("csGallery").querySelector(".carousel").addEventListener("click", (e) => { if (e.target.closest(".frame")) csSetZoom(true); });
  $("csGallery").querySelector(".stage").addEventListener("click", (e) => { if (e.target === e.currentTarget) csSetZoom(false); });
  // =================== Alinhamento das câmeras (etapa 21, parte 3; desenho aprovado pelo dono em 2026-11-14) ===================
  // Test shot › Align cameras: 1 Prepare (objetos e instruções, Fire), 2 Mark and aim (forma A: lista de câmeras à
  // esquerda, a câmera escolhida grande à direita, com setas e instruções), 3 Save (as fotos já alinhadas e os valores).
  // A conta (achar as marcas, a receita, as instruções) é do programa: alignMark, alignFind, alignSolve, alignSave.
  const al = { open: false, step: 0, firing: false, session: "", photos: [], data: {}, sel: "", clicks: null, ref: "",
               solved: {}, aim: null, saved: null, busy: false, msg: "" };
  // Guided aim (parte 6): a janela, a câmera da vez e o Live aim
  const ga = { open: false, cam: "", want: true, liveOn: false, none: false, lost: false, wasBad: false, okSince: 0, sig: "" };
  const alEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const alNum = (cam) => pad(cam.order);
  const AL_SUB2 = "Fix what you can on each camera, then fire again. What you cannot fix (for example, the height) the app corrects in the photos when you save.";
  const alTape = (x, y, w) => '<rect x="' + (x - w / 2) + '" y="' + y + '" width="' + w + '" height="9" fill="#ff7a00"/>';
  // Passo Prepare (decisão do dono, 2026-11-17: layout B): três objetos e, embaixo, uma linha com o PDF das faixas,
  // que servem em qualquer um deles.
  const AL_OBJ = [
    ["Stick or pole", "A broom handle, a curtain rod or a pipe. Three tapes.", '<line x1="60" y1="18" x2="60" y2="186" stroke="#ddd" stroke-width="7"/>' + alTape(60, 52, 15) + alTape(60, 98, 15) + alTape(60, 144, 15) + '<line x1="34" y1="186" x2="86" y2="186" stroke="#777" stroke-width="2"/>'],
    ["Light stand", "The stand of a light, without the light. Three tapes on the pole.", '<line x1="60" y1="14" x2="60" y2="150" stroke="#ccc" stroke-width="5"/><line x1="60" y1="150" x2="28" y2="186" stroke="#ccc" stroke-width="4"/><line x1="60" y1="150" x2="92" y2="186" stroke="#ccc" stroke-width="4"/><line x1="60" y1="150" x2="60" y2="186" stroke="#ccc" stroke-width="4"/>' + alTape(60, 36, 12) + alTape(60, 78, 12) + alTape(60, 120, 12)],
    ["Three balls", "Three balls of the same color, stuck on a pole.", '<line x1="60" y1="18" x2="60" y2="186" stroke="#ddd" stroke-width="4"/><circle cx="60" cy="56" r="11" fill="#ff7a00"/><circle cx="60" cy="102" r="11" fill="#ff7a00"/><circle cx="60" cy="148" r="11" fill="#ff7a00"/><line x1="34" y1="186" x2="86" y2="186" stroke="#777" stroke-width="2"/>'],
  ];
  // "Nov 14, 13:22"
  function alWhen(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
    return m + " " + d.getDate() + ", " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  // As ações do Test shot: "Align cameras" e, com alinhamento guardado, a nota "Cameras aligned · data"
  // Faixa âmbar acima das fotos do Test shot (forma N4, escolha do dono em 2026-11-25): etiqueta, a explicação
  // inteira e o botão que abre o Align cameras
  const alNote = document.createElement("div");
  alNote.className = "al-again al-saved hidden";
  alNote.innerHTML = '<span class="al-again-kind">Align again</span><span class="al-again-text"></span><button class="btn btn-small al-again-btn" type="button">Align cameras</button>';
  alNote.querySelector(".al-again-btn").addEventListener("click", () => {
    if (busy || al.open) return;
    al.fromMain = false;
    alAskOpen();
  });
  // O botão é sempre "Align cameras". Com um alinhamento já guardado no projeto, uma janela avisa antes de abrir
  // (pedido do dono, 2026-11-24; antes o botão virava "Align again" e abria direto)
  function alAskOpen() {
    const sv = al.saved;
    if (!sv || !sv.savedAt) { alOpen(); return; }
    const changes = alChanges();
    dialog("This project already has an alignment",
      "The cameras were aligned on " + alWhen(sv.savedAt) + ". " +
      (changes.length ? "Since then: " + changes.join(" · ") + ". " : "") +
      "If you align again, the new alignment replaces that one when you save it. Until you save, nothing changes.",
      [{ label: "Cancel", onClick: () => { al.fromMain = false; } }, { label: "Align cameras", primary: true, onClick: () => alOpen() }]);
  }
  // Align cameras pela janela principal (painel Cameras, forma P3): abre direto a janela do alinhamento, sem passar pelo
  // Test shot (ela tem o próprio Fire). Ao sair (Cancel ou Save alignment) volta para a janela principal.
  $("alignBtn").addEventListener("click", () => {
    if (busy || al.open) return;
    Promise.resolve(window.alignInfo && window.alignInfo()).catch(() => null).then((info) => {
      al.saved = info || null;
      al.fromMain = true;
      alAskOpen();  // (a janela de aviso aparece em cima da janela principal; o Camera settings só abre, por baixo do alinhamento, em alOpen)
    });
  });
  // Parte 5: o que mudou nas câmeras desde o alinhamento (o programa confere: câmera que saiu, mudou de posição,
  // mudou o zoom, ou câmera nova). Com mudança, o aviso fica âmbar e pede para alinhar de novo.
  function alChanges() {
    const sv = al.saved;
    if (!sv || !sv.savedAt) return [];
    const words = { missing: "not connected", order: "moved", zoom: "zoom changed" };
    const out = (sv.changes || []).map((c) => c.camera + " " + (words[c.reason] || "changed"));
    const added = (sv.added || []).length;
    if (added) out.push(plural(added, "new camera", "new cameras"));
    return out;
  }
  function alRenderEntry() {
    const saved = al.saved && al.saved.savedAt;
    const changes = alChanges();
    // Só o aviso de que as câmeras mudaram. "Cameras aligned · data" saiu daqui: o Align cameras não
    // é mais desta janela (pedido do dono, 2026-11-25)
    const on = !!(saved && changes.length);
    alNote.querySelector(".al-again-text").textContent = !on ? "" : changes.join(" · ") + " since the alignment of " + alWhen(al.saved.savedAt) + ". "
      + (changes.length === 1 ? "It gets" : "Those that changed get") + " no automatic alignment until you align again; the others stay aligned.";
    alNote.classList.toggle("hidden", !on);
    alNote.classList.toggle("warn", on);
  }
  // Depois de um Test shot: o programa lê o zoom das fotos novas e diz se o alinhamento ainda vale
  function alCheck(list) {
    const session = (list || [])[0];
    if (!session || typeof window.alignCheck !== "function") return;
    const photos = [];
    placedCameras().forEach((cam) => {
      const mine = session.photos.filter((p) => p.camera === cam.name);
      const pick = mine.find((p) => /\.jpe?g$/i.test(p.file)) || mine[0];
      if (pick) photos.push({ camera: cam.name, file: pick.file });
    });
    Promise.resolve(window.alignCheck(JSON.stringify({ session: session.name, photos }))).then((info) => { al.saved = info || null; alRenderEntry(); }).catch(() => {});
  }
  // (o botão Align cameras do Test shot saiu: o caminho é o da janela principal; decisão do dono, 2026-11-25. Aqui
  // fica só o estado do alinhamento, que o Test shot confere)
  csGallery.setActions([csHideBtn]);
  csHideBtn.closest(".gallery-head").after(alNote);
  function alLoadSaved() {
    Promise.resolve(window.alignInfo && window.alignInfo()).then((info) => { al.saved = info || null; alRenderEntry(); }).catch(() => {});
  }

  function alShow(on) {
    al.open = on;
    const sheet = $("camSettingsOverlay").querySelector(".cs-sheet");
    sheet.classList.toggle("aligning", on);
    $("csAlign").classList.toggle("hidden", !on);
  }
  function alOpen() {
    if (busy || csTest.capturing) return;
    // A janela do alinhamento mora dentro da do Camera settings: abre-a só agora (antes ela aparecia por trás da
    // janela de aviso; retorno do dono, 2026-11-25)
    if ($("camSettingsOverlay").classList.contains("hidden")) $("camSettingsBtn").click();
    csSetZoom(false);
    Object.assign(al, { edit: null, known: {}, liveSig: "", undo: null, step: 1, firing: false, session: "", photos: [], data: {}, sel: "", clicks: null, ref: "", solved: {}, busy: false, msg: "" });
    // Câmeras do rig que não estão conectadas (decisão do dono, 2026-11-23: avisar, sem bloquear): as que tiraram
    // foto nesta janela e sumiram num "Fire again". As do alinhamento guardado que não estão ligadas NÃO entram: no
    // teste do dono apareciam câmeras de um alinhamento antigo, de outro rig, que ele nem tinha ligado
    al.gone = [];
    // Your marks (decisão do dono, 2026-11-25): a pessoa diz se as marcas estão a distâncias iguais; fica guardado com o
    // projeto. Sem resposta guardada vale "even" (é o que as instruções pedem).
    if (!al.marks) al.marks = "even";
    Promise.resolve(typeof window.alignMarks === "function" ? window.alignMarks("") : "").then((v) => { if (v === "even" || v === "uneven") { al.marks = v; if (al.open && al.step === 1) alRender(); } }).catch(() => {});
    alShow(true);
    alRender();
  }
  function alSetMarks(v) {
    if (al.marks === v) return;
    al.marks = v;
    if (typeof window.alignMarks === "function") window.alignMarks(v);
    alRender();
  }
  const AL_MARKS = [["even", "Equal distances", "The complete alignment: aim, level, size and the height of each camera."],
    ["uneven", "Not equal", "The photos are matched by the length of the pole. The height is not estimated."]];
  const alMarksPole = (even) => '<svg viewBox="0 0 40 70" aria-hidden="true"><path d="M20 4v62" stroke="#cfd8cf" stroke-width="3"/><path d="M10 66h20" stroke="#cfd8cf" stroke-width="2"/>' +
    [12, even ? 34 : 27, 56].map((y) => '<rect x="14" y="' + (y - 3) + '" width="12" height="6" fill="#ff7a00"/>').join("") + "</svg>";
  // Cancel com trabalho feito (marcas clicadas ou achadas, ajustes do passo 3): pergunta antes de sair e perder
  // (pedido do dono, 2026-11-26). Sem nada feito ainda, sai direto.
  function alCancel() {
    const work = al.step >= 2 && al.photos.some((p) => (al.data[p.camera] || {}).tried);
    if (!work) { alClose(); return; }
    dialog("Leave without saving?",
      "The marks and the adjustments made here are not saved yet. If you leave now they are lost, and the alignment the project had stays as it was.",
      [{ label: "Keep aligning", primary: true, cancel: true }, { label: "Leave without saving", onClick: () => alClose() }]);  // (o verde é o que não perde nada: pedido do dono, 2026-11-26)
  }
  function alClose() {
    if (!al.open) return;
    if (al.firing && csTest.capturing && !csTest.cancelling) csTakeTest();  // cancela as fotos em andamento
    al.firing = false;
    gaClose();
    alEditOff(); al.edit = null;
    // Os passos do passo 3 só valem com a janela aberta: saem do desfazer ao fechar (senão o próximo ⌘Z gastava um
    // passo que não faz nada, sem avisar)
    history.undo = history.undo.filter((a) => !a.alignWin);
    history.redo = history.redo.filter((a) => !a.alignWin);
    alShow(false);
    if (al.fromMain) { al.fromMain = false; closeCamSettingsNow(); }  // veio da janela principal: volta para ela
  }
  function alHead(title, sub, step) {
    $("csAlignTitle").textContent = title;
    $("csAlignSub").textContent = sub;
    ["1 Prepare", "2 Mark and aim", "3 Save"].forEach((t, k) => { const s = $("csAlignStep" + (k + 1)); s.textContent = t; s.classList.toggle("on", k + 1 === step); });
  }
  function alFoot(note, buttons) {
    const f = $("csAlignFoot");
    f.innerHTML = "";
    const n = document.createElement("span");
    n.className = "ts-note";
    n.id = "csAlignNote";
    n.textContent = note;
    f.appendChild(n);
    const sp = document.createElement("span");
    sp.className = "spacer";
    f.appendChild(sp);
    buttons.forEach(([label, kind, fn, opts]) => {
      const b = document.createElement("button");
      b.className = "btn " + kind;
      b.textContent = label;
      if (opts && opts.disabled) b.disabled = true;
      if (opts && opts.title) b.title = opts.title;
      b.addEventListener("click", fn);
      f.appendChild(b);
    });
  }
  const alConnected = () => placedCameras().filter((c) => c.connected);
  // ----- Câmeras que caem com a janela aberta (formas D2, E2 e T2; escolha do dono em 2026-11-25) -----
  // A janela mostra na hora: a câmera fica apagada na lista, uma faixa âmbar no alto diz qual foi, e, sem nenhuma
  // ligada, o Fire fica apagado. Ao religar, volta ao normal sozinha (as fotos e as marcas dela continuam valendo).
  const alIsOff = (name) => !alConnected().some((c) => c.name === name);
  const alLive = () => al.photos.filter((p) => !alIsOff(p.camera));
  // As que ficam fora do alinhamento: as que sumiram num Fire again (al.gone) e as que caíram depois da foto
  function alGoneAll() {
    const off = al.photos.filter((p) => alIsOff(p.camera)).map((p) => { const d = al.data[p.camera] || {}; return { camera: p.camera, order: p.order, url: d.url || "", ratio: d.w && d.h ? d.w / d.h : d.ratio || 0, live: true }; });
    return (al.gone || []).concat(off).sort((a, b) => a.order - b.order);
  }
  // Todas as câmeras que esta janela já viu ligadas (para dizer quais caíram, também no passo 1)
  function alKnow() {
    al.known = al.known || {};
    alConnected().forEach((c) => { al.known[c.name] = { camera: c.name, order: c.order }; });
  }
  function alOffList() {
    const seen = Object.assign({}, al.known || {});
    (al.gone || []).forEach((g) => { seen[g.camera] = seen[g.camera] || { camera: g.camera, order: g.order }; });
    return Object.keys(seen).map((k) => seen[k]).filter((c) => alIsOff(c.camera)).sort((a, b) => a.order - b.order);
  }
  function alOffBand() {
    const bar = $("csAlignOff");
    if (!bar) return;
    const off = alOffList(), none = alConnected().length === 0;
    bar.classList.toggle("hidden", !off.length);
    if (!off.length) return;
    const one = off.length === 1;
    bar.querySelector(".al-again-kind").textContent = none ? "No camera connected" : "Not connected";
    bar.querySelector(".al-again-text").textContent = none && !one
      ? "All " + off.length + " cameras turned off or disconnected. Turn them on to reconnect: they come back by themselves."
      : (one ? "Camera " + alNum(off[0]) + " (" + off[0].camera + ")" : "Cameras " + off.map((c) => alNum(c)).join(", ")) + " turned off or disconnected. Turn " + (one ? "it" : "them") +
        " on to reconnect: " + (one ? "it comes back by itself" : "they come back by themselves") + ". Until then " + (one ? "it is" : "they are") + " left out of the alignment.";
  }
  // Chamado quando a lista de câmeras muda: só redesenha se mudou quem está ligada
  function alCamerasChanged() {
    if (!al.open) return;
    const sig = alConnected().map((c) => c.name).sort().join("|");
    if (sig === al.liveSig) return;
    alRender();
  }
  // Rodapé: "No camera connected" em âmbar quando não há nenhuma ligada
  function alFootWarn() {
    const n = $("csAlignNote");
    if (n && !alConnected().length && !al.firing) { n.textContent = "No camera connected"; n.classList.add("warn"); }
  }
  let alSoon = 0;
  function alRenderSoon() { if (!alSoon) alSoon = setTimeout(() => { alSoon = 0; alRender(); }, 80); }
  function alRender() {
    if (!al.open) return;
    alKnow();
    al.liveSig = alConnected().map((c) => c.name).sort().join("|");
    alOffBand();
    if (al.step !== 3) alEditOff();
    if (ga.open) { if (al.step === 2) gaSync(); else gaClose(); }
    const main = $("csAlignMain");
    if (al.step === 1) {
      alHead("Align cameras", "Line the cameras up each time you set up the rig. Stand a stick with three marks where the subject will be, then fire.", 1);
      main.className = "ts-main";
      {
        main.innerHTML = '<div class="al-cols"><div><div class="al-title">Use any of these</div><div class="al-objs al-objs-3">' +
          AL_OBJ.map(([t, s, g]) => '<div class="al-obj"><svg viewBox="0 0 120 200" aria-hidden="true">' + g + "</svg><b>" + t + "</b><span>" + s + "</span></div>").join("") +
          '</div><div class="al-bands"><span>No tape or balls? Print three orange bands and a spacing ruler, and wrap them around any of these.</span><button type="button" class="btn btn-secondary btn-small" id="csAlignBands">Save bands (PDF)</button></div>' +
          '</div><div><div class="al-title">How</div><ol class="al-steps"><li>Put three marks on it, <b>at the same distance</b> from each other (about 30 cm), in a color that stands out.</li><li>Stand it <b>upright where the subject will be</b>.</li><li>Fire. Then click the three marks in one photo: the app finds them in the others and tells you what to change on each camera.</li></ol><div class="al-title al-marks-title">Your marks</div><div class="al-marks" role="radiogroup" aria-label="Your marks">' +
          AL_MARKS.map(([v, t, x]) => '<button type="button" class="al-mark' + (al.marks === v ? " on" : "") + '" data-marks="' + v + '" role="radio" aria-checked="' + (al.marks === v) + '">' + alMarksPole(v === "even") +
            '<span class="al-mark-t"><b><i></i>' + t + "</b><span>" + x + "</span></span></button>").join("") +
          '</div><p class="al-hint dim al-marks-note">Kept with the project. Pale marks still make the alignment wrong.</p></div></div>';
      }
      main.querySelectorAll(".al-mark").forEach((b) => b.addEventListener("click", () => alSetMarks(b.dataset.marks)));
      const bands = $("csAlignBands");
      if (bands) bands.addEventListener("click", () => {
        bands.disabled = true;
        Promise.resolve(window.alignBands && window.alignBands()).then((r) => {
          bands.disabled = false;
          if (r && !r.ok && !r.cancelled) toast("The bands could not be saved there. Choose another folder.");
        }).catch(() => { bands.disabled = false; });
      });
      if (al.firing) alWait(main);
      const n = alConnected().length;
      const offN = alOffList().length;
      alFoot(plural(n, "camera", "cameras") + (offN ? " · " + offN + " not connected" : ""), al.firing ? [["Cancel", "btn-secondary", alCancelFire]] :
        // Com fotos do Test shot na tela, dá para usar essas e não fotografar de novo (decisão do dono, 2026-11-16, opção C)
        [["Cancel", "btn-secondary", alClose]].concat([],  // ("Use the Test shot photos" saiu junto com o caminho pelo Test shot: daqui só o Fire)
          [["Fire", "btn-primary", alFire, { disabled: !n || busy }]]));
      alFootWarn();
      return;
    }
    if (al.step === 2) { alRenderAim(); return; }
    if (al.step === 3) { alRenderSave(); return; }
  }
  // ----- Disparo (Fire, Fire again): as fotos do Test shot de sempre (não são guardadas) -----
  function alFire() {
    if (busy || csTest.capturing || !alConnected().length) return;
    al.firing = true;
    al.msg = "Taking a photo with each camera";
    alRender();
    csTakeTest();
  }
  // As fotos do Test shot que estão na tela (null se não houver)
  function alTestPhotos() { return csTest.has && !csTest.capturing && csTest.sessions && csTest.sessions.length ? csTest.sessions : null; }
  function alUseTest() {
    const list = alTestPhotos();
    if (!list) return;
    al.firing = true;
    alGotPhotos(list);
  }
  function alCancelFire() {
    if (csTest.capturing && !csTest.cancelling) csTakeTest();
  }
  // O Test shot terminou: com fotos (list) ou sem (list nulo)
  // Uma foto nova só de uma câmera (Fire again da janela Guided aim; pedido do dono, 2026-11-24): as fotos e as
  // marcas das outras câmeras ficam como estão; nesta, a foto é trocada e as marcas são procuradas de novo.
  function alFireOne(camera) {
    const p = alPhotoOf(camera);
    if (!p || busy || al.busy || al.firing || al.firingOne || csTest.capturing || typeof window.takeOrderPhotoOf !== "function") return;
    if (!alConnected().some((c) => c.name === camera)) { toast("Camera " + alNum(p) + " is not connected.", 0, { warn: true }); return; }
    al.firingOne = camera;
    gaPush();
    window.takeOrderPhotoOf(String(intValue(ui.downloadWait, 1, 10)), camera, al.session);
  }
  function alGotOne(e) {
    const camera = al.firingOne;
    al.firingOne = "";
    if (!al.open || !camera || e.camera !== camera) { gaPush(); return; }
    const session = (e.sessions || []).find((x) => x.name === al.session), p = alPhotoOf(camera);
    const photos = session ? session.photos.filter((q) => q.camera === camera) : [];
    const pick = photos.find((q) => /\.jpe?g$/i.test(q.file)) || photos.find((q) => q.previewable) || photos[0];
    if (!e.ok || !pick || !p) { gaPush(); toast("The photo could not be taken. Try again when the camera is ready.", 0, { warn: true }); return; }
    csTest.sessions = e.sessions;
    p.file = pick.file; p.previewable = pick.previewable;
    const old = al.data[camera] || {};
    al.data[camera] = { marks: null, found: false, tried: false, w: 0, h: 0, url: "", ratio: old.ratio || 0, manual: false };
    al.drags = (al.drags || []).filter((x) => x.camera !== camera); al.redos = [];
    if (al.view && al.view.camera === camera) al.view = null;
    if (al.clicks && al.clicks.camera === camera) al.clicks = null;
    if (p.previewable) orderPhoto(al.session, p.file, 480).then((url) => { const d = al.data[camera]; if (d && url) { d.url = url; alRenderSoon(); } });
    // com uma foto de referência, o app procura as marcas só nesta foto
    if (al.ref) alFindAll(al.photos.filter((q) => q.camera !== camera).map((q) => q.camera));
    else { alSolve(); alRender(); }
    gaPush();
  }
  function alGotPhotos(list) {
    if (!al.open || !al.firing) return;
    al.firing = false;
    const session = (list || [])[0];
    if (!session) {
      al.msg = "";
      if (al.step === 1) { alRender(); toast("The photos could not be taken. Try again when all cameras are ready."); }
      else alRender();
      return;
    }
    al.session = session.name;
    const before = al.photos.map((p) => { const d = al.data[p.camera] || {}; return { camera: p.camera, order: p.order, url: d.url || "", ratio: d.w && d.h ? d.w / d.h : d.ratio || 0 }; });
    al.photos = alConnected().map((cam) => {
      const photos = session.photos.filter((p) => p.camera === cam.name);
      const pick = photos.find((p) => /\.jpe?g$/i.test(p.file)) || photos.find((p) => p.previewable) || photos[0];
      return { camera: cam.name, order: cam.order, model: cam.model, file: pick ? pick.file : "", previewable: pick ? pick.previewable : false };
    });
    // As que tiraram foto antes e agora não estão conectadas ficam à vista, com a última foto; a que voltou sai
    al.gone = (al.gone || []).filter((g) => !before.some((b) => b.camera === g.camera)).concat(before)
      .filter((g) => !al.photos.some((p) => p.camera === g.camera)).sort((a, b) => a.order - b.order);
    // Fotos novas: as marcas antigas não valem mais; com uma referência, o app procura de novo em todas
    al.data = {};
    al.check = "";
    al.solved = {};
    al.photos.forEach((p) => { al.data[p.camera] = { marks: null, found: false, tried: false, w: 0, h: 0, url: "", manual: false }; });
    if (!al.sel || !al.photos.some((p) => p.camera === al.sel)) al.sel = al.photos.length ? al.photos[0].camera : "";
    al.clicks = null;
    al.undo = null;
    al.view = null;
    al.step = 2;
    al.photos.forEach((p) => {
      if (!p.file || !p.previewable) return;
      // Na lista vai uma foto pequena (com muitas câmeras, fotos grandes em todas as linhas travavam a janela); a
      // grande só é pedida para a câmera escolhida (alPhotoEl). As fotos chegam uma a uma: a tela é redesenhada de
      // uma vez para as que chegaram juntas (alRenderSoon).
      orderPhoto(al.session, p.file, 480).then((url) => {
        const d = al.data[p.camera];
        if (!d || !url) return;
        d.url = url;
        const probe = new Image();
        probe.onload = () => {
          const before = d.ratio;
          if (!d.w) d.ratio = probe.naturalWidth / probe.naturalHeight;
          // No passo 2 só a linha desta câmera é atualizada: redesenhar a tela a cada foto que chega fazia um clique
          // dado nesse meio tempo se perder (teste do dono, 2026-11-22: clicar logo ao abrir não marcava)
          const item = al.open && al.step === 2 ? Array.from($("csAlignMain").querySelectorAll(".ma-item")).find((it) => it.dataset.camera === p.camera) : null;
          const thumb = item && item.querySelector(".al-photo");
          if (thumb) {
            thumb.style.backgroundImage = 'url("' + url + '")';
            thumb.style.aspectRatio = String(d.w && d.h ? d.w / d.h : d.ratio || 1.5);
            // (a foto grande pede a dela sozinha; só muda se a proporção for outra)
            if (p.camera === al.sel && before !== d.ratio && !(al.clicks && al.clicks.camera === p.camera)) alRenderSoon();
          } else alRenderSoon();
        };
        probe.src = url;
      });
    });
    if (al.ref) alFindAll([]);
    else alRender();
    // Câmeras de verdade: o disparo desliga a imagem ao vivo (o processo da câmera faz isso antes de cada foto);
    // com as fotos novas em mãos, o Live aim volta sozinho
    if (ga.open && ga.want && ga.real) gaLiveSet();
  }
  // ----- As marcas -----
  function alPhotoOf(camera) { return al.photos.find((p) => p.camera === camera); }
  // A pessoa clicou as três marcas numa foto: o programa leva ao centro; se for a primeira, procura nas outras
  function alMarked(camera, clicks) {
    const p = alPhotoOf(camera);
    if (!p || !p.file) return;
    if (al.check) { al.check = ""; al.ref = ""; }  // clicou de novo em vez de usar os botões do aviso
    const first = !al.ref;
    const isRef = first || al.ref === camera;
    al.busy = true;
    al.progress = null;
    al.msg = "Finding the marks";
    alRender();
    Promise.resolve(window.alignMark(JSON.stringify({ session: al.session, file: p.file, clicks, reference: isRef }))).then((r) => {
      al.busy = false;
      const d = al.data[camera];
      if (!r || !r.ok || !d) { al.msg = ""; alRender(); toast("The marks could not be read in this photo. Click them again."); return; }
      d.marks = r.marks; d.w = r.width; d.h = r.height; d.found = true; d.tried = true; d.manual = true;
      d.auto = JSON.parse(JSON.stringify(r.marks)); d.adjusted = false; al.drags = []; al.redos = [];
      if (isRef) { al.ref = camera; al.refPlain = r.distinct === false; }
      // Conferir antes de procurar (decisão do dono, 2026-11-23): se os pontos clicados não têm cor própria, a
      // procura nas outras fotos seria lenta e poderia falhar; a pessoa clica de novo ou manda procurar assim mesmo
      al.check = first && r.distinct === false && al.photos.some((q) => q.file && q.camera !== camera) ? camera : "";
      if (al.check) { al.msg = ""; alRender(); }
      else if (first) alFindAll([camera]);
      else { alSolve(); alRender(); }
    });
  }
  // Procura as marcas da foto de referência nas outras (skip: as que não precisam)
  function alFindAll(skip) {
    const photos = al.photos.filter((p) => p.file && skip.indexOf(p.camera) < 0).map((p) => ({ camera: p.camera, file: p.file }));
    if (!photos.length) { alSolve(); alRender(); return; }
    al.busy = true;
    al.progress = { done: 0, total: photos.length, since: Date.now() };
    al.msg = "Finding the marks in " + plural(photos.length, "photo", "photos");
    alRender();
    const run = (al.findRun = (al.findRun || 0) + 1);
    clearInterval(al.slowTimer);
    al.slowTimer = setInterval(() => { if (al.busy && al.findRun === run) alWaitShow(); else clearInterval(al.slowTimer); }, 1000);
    Promise.resolve(window.alignFind(JSON.stringify({ session: al.session, photos }))).then((list) => {
      clearInterval(al.slowTimer);
      if (al.findRun !== run || al.stopped) { al.stopped = false; return; }  // procura cancelada: alFindStop já arrumou a tela
      al.busy = false;
      al.msg = "";
      (list || []).forEach((r) => {
        const d = al.data[r.camera];
        if (!d) return;
        d.tried = true;
        d.w = r.width || d.w; d.h = r.height || d.h;
        d.found = !!r.ok && !!r.marks;
        d.marks = d.found ? r.marks : null;
        d.manual = false;
        d.auto = d.found ? JSON.parse(JSON.stringify(r.marks)) : null; d.adjusted = false;
      });
      al.drags = [];
      alSolve();
      alRender();
    });
  }
  // A conta: al.solved sai das marcas das fotos (é o que vai para o Save); al.aim, só com Live aim, sai das marcas
  // da imagem ao vivo nas câmeras que a pessoa mexeu depois da foto (é o que as instruções mostram).
  // quiet: veio um quadro ao vivo; só refaz al.aim e não redesenha a tela se nada mudou no texto.
  const alMoved = (camera) => { const d = al.data[camera]; return !!(d && d.live && d.live.moved); };
  const alAim = (camera) => (al.aim && al.aim[camera]) || al.solved[camera];
  // A tela de espera (decisão do dono, 2026-11-22, forma B): cobre o passo enquanto o app procura as marcas, com a
  // barra e a contagem (aviso alignProgress, uma vez por foto) e uma estimativa do tempo que falta
  function alWait(main) {
    main.style.position = "relative";
    const o = document.createElement("div");
    o.className = "al-wait";
    o.id = "csAlignWait";
    o.innerHTML = '<span class="big" id="csAlignWaitTitle"></span><div class="al-wait-bar"><i id="csAlignWaitBar"></i></div><span class="al-wait-line" id="csAlignWaitLine"></span>' +
      '<span class="slow hidden" id="csAlignSlow">This is taking longer than usual. The three clicks may be off the marks.</span>' +
      '<div class="wbtns hidden" id="csAlignSlowBtns"><button type="button" class="btn btn-primary btn-small" id="csAlignSlowAgain">Click the marks again</button><button type="button" class="btn btn-secondary btn-small" id="csAlignSlowKeep">Keep waiting</button></div>';
    main.appendChild(o);
    $("csAlignSlowAgain").addEventListener("click", alFindStop);
    $("csAlignSlowKeep").addEventListener("click", () => { if (al.progress) al.progress.keep = true; alWaitShow(); });
    alWaitShow();
  }
  // Aviso de demora (decisão do dono, 2026-11-23). Aparece em dois casos:
  //   - a procura é a lenta (os pontos clicados não têm cor própria e a pessoa escolheu Search anyway) e já passou
  //     de 3 s. Não depende da velocidade do computador: num Mac rápido a conta por fotos por segundo não disparava
  //     (teste do dono, 2026-11-23);
  //   - a procura é a normal, mas depois de 6 s anda a menos de 2 fotos por segundo.
  function alSlow() {
    const g = al.progress;
    if (!al.busy || !g || !g.total || g.keep || g.done >= g.total) return false;
    const s = (Date.now() - g.since) / 1000;
    return al.refPlain ? s >= 3 : s >= 6 && g.done / s < 2;
  }
  // Click the marks again: para a procura e desfaz as marcas clicadas
  function alFindStop() {
    if (typeof window.alignStop === "function") window.alignStop();
    clearInterval(al.slowTimer);
    al.stopped = true;
    al.busy = false; al.msg = ""; al.progress = null;
    alMarksAgain();
  }
  // Volta ao começo do passo 2: nenhuma marca, pronto para os três cliques
  function alMarksAgain() {
    al.check = ""; al.ref = ""; al.clicks = null;
    al.photos.forEach((p) => { const d = al.data[p.camera]; if (d) { d.found = false; d.marks = null; d.tried = false; d.manual = false; d.live = null; d.auto = null; d.adjusted = false; } });
    al.drags = [];
    al.solved = {}; al.aim = null;
    alRender();
  }
  // A mesma tela de espera vale para as fotos (Fire, Fire again): "Taking a photo with each camera" e, quando as
  // fotos começam a chegar, "Receiving photos" com a barra e a contagem (avisos waitingDownloads e downloadProgress)
  function waitFill(title, bar, line, text, g) {
    if (!title || !bar || !line) return;
    title.textContent = text;
    if (!g || !g.total) { bar.style.width = "0"; line.textContent = ""; return; }
    bar.style.width = (g.done / g.total * 100) + "%";
    const left = g.done > 0 && g.done < g.total ? Math.round((Date.now() - g.since) / g.done * (g.total - g.done) / 1000) : 0;
    line.innerHTML = "<b>" + g.done + " of " + g.total + "</b> " + (g.total === 1 ? "photo" : "photos") + (left >= 2 ? " · about " + left + " seconds left" : "");
  }
  function alWaitShow() {
    const finding = al.busy;
    const slow = finding && alSlow();
    if ($("csAlignSlow")) { $("csAlignSlow").classList.toggle("hidden", !slow); $("csAlignSlowBtns").classList.toggle("hidden", !slow); }
    waitFill($("csAlignWaitTitle"), $("csAlignWaitBar"), $("csAlignWaitLine"),
      finding ? "Finding the marks" : csTest.wait && csTest.wait.title || "Taking a photo with each camera", finding ? al.progress : csTest.wait);
  }
  // O andamento das fotos do Test shot (também o do Fire e do Fire again do Align cameras)
  function csWaitSet(title, done, total) {
    if (!csTest.capturing) return;
    const w = csTest.wait || (csTest.wait = { title: "", done: 0, total: 0, since: 0 });
    w.title = title;
    if (total) { if (!w.since) w.since = Date.now(); w.done = done; w.total = total; }
    waitFill($("csWaitTitle"), $("csWaitBar"), $("csWaitLine"), w.title, w);
    if (al.open && al.firing && !al.busy) alWaitShow();
  }
  function alProgress(event) {
    if (!al.busy || !al.progress) return;
    al.progress.done = Math.max(al.progress.done, event.done | 0);
    al.progress.total = event.total | 0;
    alWaitShow();
  }
  function alSolve(quiet) {
    const has = (p) => { const d = al.data[p.camera]; return d && d.found && d.marks && d.w; };
    const photo = (p) => ({ camera: p.camera, width: al.data[p.camera].w, height: al.data[p.camera].h, marks: al.data[p.camera].marks });
    // (a imagem ao vivo é menor que a foto: a conta compara tamanhos em pixels, então vai na largura da foto)
    const live = (p) => { const d = al.data[p.camera], L = d.live, W = d.w || L.w; return { camera: p.camera, width: W, height: Math.round(W * L.h / L.w), marks: L.marks }; };
    const fromPhotos = al.photos.filter(has).map(photo);
    const anyMoved = al.photos.some((p) => alMoved(p.camera));
    const fromLive = anyMoved ? al.photos.filter((p) => has(p) || alMoved(p.camera)).map((p) => (alMoved(p.camera) ? live(p) : photo(p))) : [];
    if (!quiet) { al.solved = {}; al.aim = null; }
    const run = (al.solveRun = (al.solveRun || 0) + 1);
    // Uma conta "quiet" (quadro ao vivo) que chega enquanto a conta das fotos ainda não voltou toma o lugar dela: então
    // ela também refaz a das fotos. Sem isso a das fotos era descartada e as instruções ficavam vazias (corrida vista
    // no teste automático do Fire again de uma câmera, 2026-11-24).
    const full = !quiet || !!al.solveOwed;
    al.solveOwed = full;
    if (!fromPhotos.length && !fromLive.length) { al.solveOwed = false; return; }
    const call = (cams) => { try { return Promise.resolve(window.alignSolve(JSON.stringify({ cameras: cams, spacing: al.marks === "uneven" ? "uneven" : "even" }))); } catch (e) { return Promise.resolve(null); } };
    Promise.all([full && fromPhotos.length ? call(fromPhotos) : null, anyMoved ? call(fromLive) : null]).then(([a, b]) => {
      if (run !== al.solveRun) return;
      al.solveOwed = false;
      if (a) { al.solved = {}; a.forEach((r) => { al.solved[r.camera] = r; }); }
      al.aim = null;
      if (b) { al.aim = {}; b.forEach((r) => { al.aim[r.camera] = r; }); }
      if (full) alRender(); else gaAfterLive();
    });
  }
  // As três marcas não estão a distâncias iguais (a mesma regra de AlignMarks::EvenlySpaced: em alguma câmera a do
  // meio está a mais de 6% do meio)? Devolve onde ela está, em % do caminho, na câmera em que mais foge; senão null.
  // As marcas são desiguais? É o que a pessoa disse no passo 1 (Your marks); o programa não decide mais sozinho.
  function alUneven() { return al.marks === "uneven"; }
  function alMiddlePct() {
    let worst = null;
    al.photos.forEach((p) => {
      const d = al.data[p.camera];
      if (!d || !d.found || !d.marks || !d.w || !d.h) return;
      const m = d.marks.map((q) => [q[0] * d.w, q[1] * d.h]);
      const vx = m[2][0] - m[0][0], vy = m[2][1] - m[0][1], len2 = vx * vx + vy * vy;
      if (len2 < 1) return;
      const t = ((m[1][0] - m[0][0]) * vx + (m[1][1] - m[0][1]) * vy) / len2;
      if (Math.abs(t - 0.5) > 0.06 && (worst === null || Math.abs(t - 0.5) > Math.abs(worst - 0.5))) worst = t;
    });
    return worst === null ? null : Math.round(worst * 100);
  }
  // O aviso de marcas desiguais (faixa âmbar, forma A, decisão do dono em 2026-11-24): não impede nada
  function alUnevenNote(full) {
    const pct = alMiddlePct();
    if (!alUneven() && pct === null) return null;
    // Uma etiqueta âmbar curta; a explicação inteira fica ao parar o mouse em cima (pedido do dono, 2026-11-26: o
    // aviso em faixa ocupava espaço demais). No passo 2 fica embaixo da dica dos pontos; no passo 3, ao lado do Keeps.
    const w = document.createElement("span");
    w.className = "al-chip al-uneven";
    w.id = "csAlignUneven";
    // Disse "Not equal": a etiqueta lembra o que isso muda. Disse "Equal distances" mas as fotos mostram a marca do
    // meio longe do meio: avisa que a resposta não combina com as fotos, sem trocar a conta (o programa não adivinha).
    w.textContent = alUneven() ? "Marks not at equal distances" : "Marks do not look evenly spaced";
    w.dataset.itip = alUneven()
      ? "Marks not at equal distances (your choice in step 1). The photos are matched by the length of the pole each camera sees, and the height of each camera is not estimated." + (full ? " For the complete alignment, use three marks at equal distances." : "")
      : "These marks do not look evenly spaced. The middle one is at " + pct + "% of the way, and you chose Equal distances in step 1. If they are not at the same distance, go back to step 1 and choose Not equal: otherwise the photos come out in different sizes.";
    if (!alUneven()) w.dataset.mismatch = "1";
    return w;
  }
  // As instruções de uma câmera: [classe, texto]; fix = falta mexer, ok = bom, info = só informa
  function alLines(camera) {
    const d = al.data[camera], n = alAim(camera);
    if (!d || !d.tried) return [];
    if (ga.open && ga.cam === camera && ga.lost) return [["fix", "Marks not found in the live image"]];
    if (!d.found && !alMoved(camera)) return [["fix", "Marks not found: click the three marks in this photo, from top to bottom"]];
    if (!n) return [];
    const out = [];
    const ph = Math.abs(n.pan) >= 1, pv = Math.abs(n.tilt) >= 1;
    if (ph || pv) out.push(["fix", "Turn " + [ph ? Math.abs(n.pan).toFixed(0) + "° " + (n.pan < 0 ? "left" : "right") : "", pv ? Math.abs(n.tilt).toFixed(0) + "° " + (n.tilt > 0 ? "up" : "down") : ""].filter(Boolean).join(", ")]);
    else out.push(["ok", "Aim: on the middle mark"]);
    // roll: a haste tombada para a direita na foto = a câmera inclinada para a esquerda
    out.push(Math.abs(n.roll) >= 1 ? ["fix", "Level it: " + Math.abs(n.roll).toFixed(1) + "° tilted to the " + (n.roll > 0 ? "left" : "right")] : ["ok", "Level"]);
    out.push(Math.abs(n.sizePct) >= 2 ? ["fix", "Sees it " + Math.abs(n.sizePct).toFixed(0) + "% " + (n.sizePct > 0 ? "bigger: step back or zoom out" : "smaller: step closer or zoom in")] : ["ok", "Size: same as the others"]);
    if (Math.abs(n.height) >= 0.33) out.push(["info", (n.height > 0 ? "Higher" : "Lower") + " than the others (the app corrects the photo)"]);
    return out;
  }
  const alBad = (camera) => alLines(camera).some(([c]) => c === "fix");
  // Os mesmos ajustes do alLines, com os números, para os instrumentos (alLines continua sendo o texto, para quem
  // lê a tela por voz e para os testes). A altura aparece sempre: igual, mais alta/baixa, ou "Not estimated" quando
  // as marcas não têm distâncias iguais.
  function alInst(camera) {
    const d = al.data[camera], n = alAim(camera);
    if (!d || !d.tried) return [];
    if (ga.open && ga.cam === camera && ga.lost) return [{ k: "warn", cls: "fix", text: "Not found in the live image" }];
    if (!d.found && !alMoved(camera)) return [{ k: "warn", cls: "fix", text: "Not found", sub: "click the three marks in this photo" }];
    if (!n) return [];
    const ph = Math.abs(n.pan) >= 1, pv = Math.abs(n.tilt) >= 1, out = [];
    out.push(ph || pv ? { k: "aim", cls: "fix", text: [ph ? Math.abs(n.pan).toFixed(0) + "° " + (n.pan < 0 ? "left" : "right") : "", pv ? Math.abs(n.tilt).toFixed(0) + "° " + (n.tilt > 0 ? "up" : "down") : ""].filter(Boolean).join(" · "), v: { pan: n.pan, tilt: n.tilt } }
      : { k: "aim", cls: "ok", text: "On the middle mark", v: { pan: n.pan, tilt: n.tilt } });
    out.push(Math.abs(n.roll) >= 1 ? { k: "level", cls: "fix", text: Math.abs(n.roll).toFixed(1) + "° to the " + (n.roll > 0 ? "left" : "right"), v: { roll: n.roll } } : { k: "level", cls: "ok", text: "Level", v: { roll: n.roll } });
    out.push(Math.abs(n.sizePct) >= 2 ? { k: "size", cls: "fix", text: Math.abs(n.sizePct).toFixed(0) + "% " + (n.sizePct > 0 ? "bigger" : "smaller"), sub: n.sizePct > 0 ? "step back or zoom out" : "step closer or zoom in", v: { sizePct: n.sizePct } }
      : { k: "size", cls: "ok", text: "Same as the others", v: { sizePct: n.sizePct } });
    out.push(alUneven() ? { k: "height", cls: "info", text: "Not estimated", sub: "marks not at equal distances", v: { unknown: true } }
      : Math.abs(n.height) >= 0.33 ? { k: "height", cls: "info", text: (n.height > 0 ? "Higher" : "Lower") + " than the others", sub: "the app corrects the photo", v: { height: n.height } }
      : { k: "height", cls: "ok", text: "Same as the others", v: { height: n.height } });
    return out;
  }
  // Instrumentos (forma G2a / U2, escolhidas pelo dono em 2026-11-24): um desenho por ajuste, que se mexe com a câmera.
  // O MESMO código está em app.js (passo 2 do Align cameras) e em aim.js (janela Guided aim): mudar nos dois.
  //   aim: o quadrado mostra onde a marca do meio está em relação ao centro;  level: a linha inclina com a câmera;
  //   size: o traço anda para a direita (vê maior) ou para a esquerda (vê menor);  height: mais alta ou mais baixa.
  function instSvg(it) {
    const w = 86, h = 64, AM = "#ffb000", GR = "#39ff6a", DK = "#1f6b33", IN = "#7fae86";
    const col = it.cls === "fix" ? AM : it.cls === "ok" ? GR : IN, v = it.v || {};
    const clamp = (x) => Math.max(-1, Math.min(1, x || 0));
    let body = '<rect x=".5" y=".5" width="' + (w - 1) + '" height="' + (h - 1) + '" fill="none" stroke="' + DK + '"/>';
    if (it.k === "aim") {
      const x = w / 2 + clamp(v.pan / 8) * (w / 2 - 9), y = h / 2 - clamp(v.tilt / 8) * (h / 2 - 9);
      body += '<path d="M' + w / 2 + " 4v" + (h - 8) + "M4 " + h / 2 + "h" + (w - 8) + '" stroke="' + DK + '"/><rect x="' + (w / 2 - 8) + '" y="' + (h / 2 - 8) + '" width="16" height="16" fill="none" stroke="' + GR + '"/>' +
        (it.cls === "fix" ? '<path d="M' + x + " " + y + "L" + w / 2 + " " + h / 2 + '" stroke="' + AM + '" stroke-dasharray="2 2"/>' : "") + '<rect x="' + (x - 4.5) + '" y="' + (y - 4.5) + '" width="9" height="9" fill="' + col + '"/>';
    } else if (it.k === "level") {
      body += '<path d="M6 ' + h / 2 + "h" + (w - 12) + '" stroke="' + DK + '" stroke-dasharray="3 3"/><g transform="rotate(' + (-clamp(v.roll / 10) * 30) + " " + w / 2 + " " + h / 2 + ')"><path d="M8 ' + h / 2 + "h" + (w - 16) + "M" + w / 2 + " " + (h / 2 - 6) + 'v12" stroke="' + col + '" stroke-width="2"/></g>';
    } else if (it.k === "size") {
      body += '<rect x="10" y="' + (h / 2 - 3) + '" width="' + (w - 20) + '" height="6" fill="' + DK + '"/><rect x="' + (w / 2 - 5) + '" y="' + (h / 2 - 7) + '" width="10" height="14" fill="none" stroke="' + GR + '"/><rect x="' + (w / 2 + clamp(v.sizePct / 25) * (w / 2 - 14) - 3) + '" y="' + (h / 2 - 10) + '" width="6" height="20" fill="' + col + '"/>';
    } else if (it.k === "height") {
      body += '<path d="M' + w / 2 + " 8v" + (h - 16) + '" stroke="' + DK + '" stroke-width="2"/><path d="M' + (w / 2 - 12) + " " + h / 2 + 'h24" stroke="' + DK + '" stroke-dasharray="2 2"/>' +
        (v.unknown ? "" : '<rect x="' + (w / 2 - 7) + '" y="' + (h / 2 - clamp(v.height / 2) * (h / 2 - 11) - 3) + '" width="14" height="6" fill="' + col + '"/>');
    } else {
      body += '<path d="M' + w / 2 + " " + (h / 2 - 14) + 'v16" stroke="' + AM + '" stroke-width="3"/><rect x="' + (w / 2 - 1.5) + '" y="' + (h / 2 + 8) + '" width="3" height="3" fill="' + AM + '"/>';
    }
    return '<svg viewBox="0 0 ' + w + " " + h + '" aria-hidden="true">' + body + "</svg>";
  }
  function instHtml(list, esc) {
    const NAMES = { aim: "Aim", level: "Level", size: "Size", height: "Height", warn: "Marks" };
    return (list || []).map((it) => '<div class="inst ' + it.cls + '" data-k="' + it.k + '">' + instSvg(it) + '<div class="inst-t"><span class="inst-k">' + NAMES[it.k] + '</span><span class="inst-v">' + esc(it.text) + "</span>" +
      (it.sub ? '<span class="inst-s">' + esc(it.sub) + "</span>" : "") + "</div></div>").join("");
  }

  // =================== Guided aim (etapa 21, parte 6; desenho aprovado pelo dono em 2026-11-14) ===================
  // Uma janela própria (assets/ui/aim.html), como a Live: uma câmera por vez, com a imagem ao vivo (Live aim), as
  // setas e as instruções em letra grande. O estado é desta página: ela manda o que a janela mostra (aimPush) e
  // recebe o que a pessoa faz lá (window.aimAction). Live aim: uma câmera por vez, a da vez; o programa manda os
  // quadros (aviso aimFrame) com as marcas achadas, e as instruções mudam enquanto a pessoa mexe na câmera.
  // Passa sozinha para a próxima câmera que precisa de ajuste quando a da vez fica boa por um instante.
  function gaList() { return al.photos.slice().sort((a, b) => a.order - b.order); }
  // A próxima câmera que ainda precisa de ajuste, depois da da vez (dando a volta)
  function gaCandidate() {
    const list = gaList(), i = list.findIndex((p) => p.camera === ga.cam);
    for (let k = 1; k < list.length; ++k) {
      const p = list[(i + k + list.length) % list.length];
      if (p.file && alBad(p.camera)) return p.camera;
    }
    return "";
  }
  // O estado de uma câmera na aba dela: done (boa), needs (precisa de ajuste) ou "" (ainda sem marcas)
  const gaTab = (camera) => (alBad(camera) ? "needs" : alAim(camera) ? "done" : "");
  function gaState() {
    const p = ga.open && al.open && al.step === 2 ? alPhotoOf(ga.cam) : null;
    if (!p) return { camera: "" };
    const list = gaList(), d = al.data[p.camera] || {}, n = alAim(p.camera);
    const L = ga.liveOn && d.live && !ga.lost ? d.live : null;
    const known = (d.found || alMoved(p.camera)) && !ga.lost;
    return {
      camera: p.camera, order: p.order, index: list.findIndex((q) => q.camera === p.camera) + 1, total: list.length,
      session: al.session, file: p.previewable ? p.file : "",
      ratio: L ? L.w / L.h : d.w && d.h ? d.w / d.h : d.ratio || 1.5,
      marks: L ? L.marks : !ga.liveOn && d.found ? d.marks : null,
      arrows: n && known ? { pan: Math.abs(n.pan) >= 1 ? n.pan : 0, tilt: Math.abs(n.tilt) >= 1 ? n.tilt : 0 } : {},
      lines: alLines(p.camera),
      inst: alInst(p.camera),
      firing: !!al.firing || !!al.firingOne || !!csTest.capturing,
      flashN: ga.flashN || 0,
      tabs: list.map((q) => ({ camera: q.camera, order: q.order, state: gaTab(q.camera) })),
      ready: list.length > 0 && list.every((q) => gaTab(q.camera) === "done"),
      live: { want: ga.want, on: ga.liveOn, none: ga.none, starting: !!ga.starting },
    };
  }
  function gaPush() { if (typeof window.aimPush === "function") window.aimPush(JSON.stringify(gaState())); }
  // O texto que a tela principal mostra (para não redesenhar a cada quadro ao vivo se nada mudou)
  function gaSig() { return JSON.stringify([ga.cam, al.sel, al.photos.map((p) => alLines(p.camera))]); }
  function gaSync() { ga.sig = gaSig(); gaPush(); }
  function gaAfterLive() {
    if (!ga.open) return;
    if (gaSig() !== ga.sig) alRender(); else gaPush();
    gaAuto();
  }
  // Liga a imagem ao vivo da câmera da vez (ou desliga); o programa diz se essa câmera tem imagem ao vivo
  function gaLiveSet() {
    const cam = ga.open && ga.want ? ga.cam : "";
    ga.liveOn = false; ga.starting = false;
    if (typeof window.aimLive !== "function") return;
    Promise.resolve(window.aimLive(cam)).then((r) => {
      if (!ga.open) { if (cam) window.aimLive(""); return; }
      if (!cam || ga.cam !== cam) return;
      // Câmera de verdade: a resposta diz só que o pedido foi feito ("starting"); se ligou mesmo vem depois, no
      // aviso aimLiveResult, e a imagem conta como ligada no primeiro quadro (gaFrame)
      ga.starting = !!(r && r.ok && r.starting);
      if (ga.starting) ga.real = true;
      ga.liveOn = !!(r && r.ok) && !ga.starting;
      ga.none = !(r && r.ok);
      gaPush();
    }).catch(() => {});
  }
  function gaGo(camera) {
    ga.cam = camera;
    ga.okSince = 0; ga.lost = false; ga.none = false;
    ga.wasBad = alBad(camera);  // só passa sozinha de uma câmera que precisava de ajuste (não de uma que a pessoa veio conferir)
    al.sel = camera;
    if (al.clicks && al.clicks.camera !== camera) al.clicks = null;
    gaLiveSet();
    alRender();
  }
  function gaOpen() {
    if (!al.open || al.step !== 2 || !al.ref || typeof window.aimOpen !== "function") return;
    const first = gaList().find((p) => p.file && alBad(p.camera));
    Object.assign(ga, { open: true, want: true, okSince: 0, lost: false, none: false, cam: alBad(al.sel) || !first ? al.sel : first.camera });
    window.aimOpen();
    gaGo(ga.cam);
  }
  function gaClose() {
    if (!ga.open) return;
    ga.open = false; ga.liveOn = false;
    if (typeof window.aimHide === "function") window.aimHide();
  }
  // Previous camera / Next camera (decisão do dono, 2026-11-22): passam por todas as câmeras, na ordem, dando a volta,
  // a qualquer momento (também depois que todas ficaram boas, para conferir). Um clique na aba leva direto à câmera.
  function gaStep(dir) {
    if (!ga.open) return;
    const list = gaList().filter((p) => p.file), i = list.findIndex((p) => p.camera === ga.cam);
    if (list.length < 2) return;
    gaGo(list[(Math.max(0, i) + dir + list.length) % list.length].camera);
  }
  // A câmera da vez ficou boa (ao vivo) por um instante: passa sozinha para a próxima
  function gaAuto() {
    if (!ga.open || !ga.liveOn) return;
    const good = !!alAim(ga.cam) && !ga.lost && !alBad(ga.cam);
    if (!good) { ga.okSince = 0; ga.wasBad = true; return; }
    if (!ga.wasBad) return;
    if (!ga.okSince) { ga.okSince = Date.now(); return; }
    if (Date.now() - ga.okSince < 1200) return;
    const next = gaCandidate();
    if (next) gaGo(next);
  }
  // Um quadro da imagem ao vivo (aviso aimFrame): as marcas achadas nele
  function gaFrame(event) {
    if (!ga.open || event.camera !== ga.cam || !ga.want) return;
    const d = al.data[event.camera];
    if (!d) return;
    ga.liveOn = true; ga.none = false; ga.starting = false;
    if (!event.ok || !event.marks) { const was = ga.lost; ga.lost = true; ga.okSince = 0; if (!was) gaAfterLive(); return; }
    const was = ga.lost;
    ga.lost = false;
    // A câmera só conta como mexida quando as marcas da imagem ao vivo saem de onde estão na foto (sem isso, as marcas
    // da foto, que tem mais definição, continuam valendo). A imagem ao vivo pode ter outra proporção (foto 16:9, visor
    // 3:2): a largura é a mesma, então a altura é convertida antes de comparar.
    const L = d.live || (d.live = { moved: false });
    // A imagem ao vivo tem ruído, e as marcas achadas tremem um ou dois pixels de um quadro para o outro mesmo com
    // a câmera parada: enquanto o ponto não sai do lugar (até 1,2% da largura) vale a média com os quadros de antes;
    // quando a câmera se mexe de verdade, o ponto novo vale na hora (teste do dono com câmeras reais, 2026-11-23)
    let marks = event.marks;
    if (L.marks && L.w === event.width && L.h === event.height && marks.every((m, i) => Math.hypot(m[0] - L.marks[i][0], (m[1] - L.marks[i][1]) * event.height / event.width) < 0.012))
      marks = marks.map((m, i) => [L.marks[i][0] * 0.65 + m[0] * 0.35, L.marks[i][1] * 0.65 + m[1] * 0.35]);
    L.marks = marks; L.w = event.width; L.h = event.height;
    if (!L.moved && d.tried) {  // (logo depois de um Fire again as marcas da foto ainda estão sendo procuradas: espera)
      const k = d.w && d.h ? (L.h / L.w) / (d.h / d.w) : 1;
      const far = (list, limit) => list.some((m, i) => Math.hypot(m[0] - d.marks[i][0], 0.5 + (m[1] - 0.5) * k - d.marks[i][1]) > limit);
      if (!d.found || !d.marks) L.moved = true;
      else if (!ga.real) L.moved = far(marks, 0.006);
      else {
        // Câmera de verdade: a imagem ao vivo e a foto nunca dão as marcas exatamente no mesmo ponto (outra
        // definição, outro ruído), e comparar uma com a outra fazia toda câmera contar como mexida para sempre: o
        // "Review alignment" não abria nem depois do "Fire again" (teste do dono, 2026-11-23). Então a comparação é
        // da imagem ao vivo com ela mesma: os primeiros quadros depois da foto viram o ponto de partida, e a câmera
        // conta como mexida quando as marcas saem dali. Um ponto de partida já longe da foto (mais de 3% da
        // largura) também conta: a câmera foi mexida entre a foto e a imagem ao vivo.
        L.seen = (L.seen || 0) + 1;
        if (L.seen === 3) L.base = marks.map((m) => [m[0], m[1]]);
        if (L.base) L.moved = far(L.base, 0.03) || marks.some((m, i) => Math.hypot(m[0] - L.base[i][0], (m[1] - L.base[i][1]) * L.h / L.w) > 0.008);
      }
    }
    if (L.moved) alSolve(true); else if (was) gaAfterLive(); else { gaPush(); gaAuto(); }
  }
  // A imagem ao vivo de uma câmera de verdade não ligou (ou parou de vir): o botão da janela diz que não há
  function gaLiveResult(event) {
    if (!ga.open || event.camera !== ga.cam || event.ok) return;
    ga.starting = false; ga.liveOn = false; ga.none = true;
    log("Live aim: camera " + event.camera + " has no live image" + (event.error ? " · " + event.error : ""), "warn");
    gaPush();
  }
  window.aimAction = function (text) {
    let a = null;
    try { a = JSON.parse(text); } catch (e) { a = null; }
    if (!a || !ga.open) return;
    if (a.type === "next") gaStep(1);
    else if (a.type === "prev") gaStep(-1);
    else if (a.type === "nextchange") { const next = gaCandidate(); if (next) gaGo(next); }
    else if (a.type === "go") { if (a.camera !== ga.cam && alPhotoOf(a.camera)) gaGo(a.camera); }
    else if (a.type === "fire") alFireOne(ga.cam);  // Fire again pela janela: só a câmera que está na tela
    else if (a.type === "live") { ga.want = !ga.want; ga.lost = false; ga.okSince = 0; gaLiveSet(); gaPush(); }
  };
  // A janela foi fechada (ou aberta) do lado de lá
  function gaWindow(open) {
    if (open || !ga.open) return;
    ga.open = false; ga.liveOn = false;
    // (uma troca de câmera no mesmo instante pode ter ligado a imagem ao vivo de novo: desliga)
    if (typeof window.aimLive === "function") window.aimLive("");
    if (al.open) alRender();
  }
  // Uma foto com as marcas (dots) e, na grande, a mira no centro e as setas
  function alPhotoEl(p, big) {
    const d = al.data[p.camera] || {};
    const el = document.createElement("div");
    el.className = "al-photo";
    if (d.url) el.style.backgroundImage = 'url("' + d.url + '")';
    const ratio = d.w && d.h ? d.w / d.h : d.ratio || 1.5;
    el.style.aspectRatio = String(ratio);
    el.insertAdjacentHTML("beforeend", '<span class="al-num">' + alNum(p) + "</span>");
    const pts = big && al.clicks && al.clicks.camera === p.camera ? al.clicks.points : d.found && d.marks ? d.marks : null;
    if (pts && pts.length === 3 && !(big && al.clicks && al.clicks.camera === p.camera)) {
      const a = pts[0], b = pts[2];
      const line = document.createElement("span");
      line.className = "al-seg";
      const ax = a[0] * 100, ay = a[1] * 100, bx = b[0] * 100, by = b[1] * 100;
      line.style.left = ax + "%"; line.style.top = ay + "%";
      // a linha de cima a baixo (a haste pode estar torta): comprimento e ângulo em pixels da foto na tela
      line.dataset.ax = a[0]; line.dataset.ay = a[1]; line.dataset.bx = b[0]; line.dataset.by = b[1];
      el.appendChild(line);
    }
    const clicking = big && al.clicks && al.clicks.camera === p.camera;
    const handPts = big && !clicking ? alHandPoints(p.camera) : [];
    (pts || []).forEach((m, k) => { el.insertAdjacentHTML("beforeend", '<span class="al-dot' + (clicking ? " num" : "") + (handPts[k] && d.found ? " hand" : "") + '" style="left:' + (m[0] * 100) + "%;top:" + (m[1] * 100) + '%">' + (clicking ? k + 1 : "") + "</span>"); });
    if (big) {
      const n = alAim(p.camera);
      if (d.urlBig || d.urlMid) el.style.backgroundImage = 'url("' + (d.urlBig || d.urlMid) + '")';
      else if (!d.midAsked && p.file && p.previewable) {
        d.midAsked = true;
        orderPhoto(al.session, p.file, 1600).then((url) => {
          if (!url || al.data[p.camera] !== d) return;
          d.urlMid = url;
          if (d.urlBig) return;
          // A tela pode ter sido redesenhada enquanto a foto vinha (acontece depois do Fire again, quando o app
          // procura as marcas): a foto vai para a moldura que está na tela agora, não para a antiga (teste do dono
          // com câmeras reais, 2026-11-23: a foto grande ficava preta até clicar numa miniatura)
          const now = el.isConnected ? el : al.open && al.step === 2 && al.sel === p.camera ? $("csAlignMain").querySelector(".ma-row .al-zoom") : null;
          if (now) now.style.backgroundImage = 'url("' + url + '")';
        });
      }
      el.insertAdjacentHTML("beforeend", '<span class="al-aim"></span>');
      if (n && d.found && !(al.clicks && al.clicks.camera === p.camera)) {
        // (as setas laranjas em cima da foto saíram: atrapalhavam e os instrumentos já dizem para que lado; dono, 2026-11-24)
      }
      // A moldura (tamanho fixo) e, dentro, a foto com as marcas, que aproxima e desloca (zoom): a roda aproxima em
      // volta do mouse (100% a 800%); espaço + arrastar desloca. O mesmo jeito do Align photos do Export.
      const frame = document.createElement("div");
      frame.className = "al-photo al-click al-frame";
      frame.style.aspectRatio = el.style.aspectRatio;
      el.className = "al-zoom";
      el.style.aspectRatio = "";
      frame.appendChild(el);
      frame.appendChild(el.querySelector(".al-num"));
      frame.insertAdjacentHTML("beforeend", '<span class="al-ztag hidden"></span>');
      if (!al.view || al.view.camera !== p.camera) al.view = { camera: p.camera, z: 1, px: 0, py: 0 };
      const view = al.view;
      const apply = () => {
        const W = frame.clientWidth, H = frame.clientHeight;
        view.px = Math.min(0, Math.max(W * (1 - view.z), view.px)); view.py = Math.min(0, Math.max(H * (1 - view.z), view.py));
        el.style.transform = "translate(" + view.px + "px," + view.py + "px) scale(" + view.z + ")";
        el.style.setProperty("--iz", String(1 / view.z));
        const tag = frame.querySelector(".al-ztag");
        tag.textContent = "zoom " + Math.round(view.z * 100) + "%";
        tag.classList.toggle("hidden", view.z < 1.005);
        // Bem aproximada: troca pela foto maior (uma vez)
        if (view.z > 1.6 && !d.urlBig && !d.bigAsked && p.file) {
          d.bigAsked = true;
          orderPhoto(al.session, p.file, 4000).then((url) => { if (url && al.data[p.camera] === d) { d.urlBig = url; el.style.backgroundImage = 'url("' + url + '")'; } });
        }
      };
      frame._alApply = apply;
      frame.addEventListener("wheel", (e) => {
        e.preventDefault();
        const r = frame.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
        const fx = (mx - view.px) / view.z, fy = (my - view.py) / view.z;
        view.z = Math.max(1, Math.min(8, view.z * Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.004)));
        view.px = mx - fx * view.z; view.py = my - fy * view.z;
        apply();
      }, { passive: false });
      // Arrastar desloca a foto: com zoom, direto; com espaço seguro, sempre. Um clique parado marca.
      // Enquanto arrasta, uma folha transparente cobre a janela: o mouse fica sempre sobre ela (mão fechada, sem
      // piscar quando passa por outras partes da tela) e nada é selecionado.
      let panned = false;
      // Qual ponto está sob o mouse (a até 14 px na tela)? Só quando há marcas achadas e nada em curso
      const dotAt = (e) => {
        if (al.busy || al.space || !d.found || !d.marks || (al.clicks && al.clicks.camera === p.camera)) return -1;
        const r = el.getBoundingClientRect();
        let best = -1, bestD = 14;
        d.marks.forEach((m, k) => { const dist = Math.hypot(e.clientX - (r.left + m[0] * r.width), e.clientY - (r.top + m[1] * r.height)); if (dist < bestD) { bestD = dist; best = k; } });
        return best;
      };
      frame.addEventListener("mousemove", (e) => { if (!frame.classList.contains("dot-drag")) frame.classList.toggle("on-dot", dotAt(e) >= 0); });
      frame.addEventListener("mouseleave", () => frame.classList.remove("on-dot"));
      frame.addEventListener("mousedown", (e) => {
        if (e.button !== 0 || e.target.closest(".al-zbtns")) return;
        e.preventDefault();
        const k = dotAt(e);
        if (k >= 0) {
          // Arrastar um ponto: ele acompanha o mouse (mantendo a distância de onde foi pego) e vale ao soltar
          const r0 = el.getBoundingClientRect(), from = d.marks[k].slice();
          const grab = { x: e.clientX - (r0.left + from[0] * r0.width), y: e.clientY - (r0.top + from[1] * r0.height) };
          const dot = el.querySelectorAll(".al-dot")[k];
          let to = null;
          panned = true;  // (o clique que fecha este gesto não é uma marca nova)
          frame.classList.add("dot-drag");
          const shield = document.createElement("div");
          shield.className = "al-shield dot";
          document.body.appendChild(shield);
          const move = (ev) => {
            const r = el.getBoundingClientRect();
            to = [Math.max(0, Math.min(1, (ev.clientX - grab.x - r.left) / r.width)), Math.max(0, Math.min(1, (ev.clientY - grab.y - r.top) / r.height))];
            if (dot) { dot.style.left = (to[0] * 100) + "%"; dot.style.top = (to[1] * 100) + "%"; }
            el.querySelectorAll(".al-seg").forEach((x) => { x.style.visibility = "hidden"; });
          };
          const up = () => {
            window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up);
            shield.remove(); frame.classList.remove("dot-drag");
            setTimeout(() => { panned = false; }, 0);
            if (to && (Math.abs(to[0] - from[0]) > 1e-6 || Math.abs(to[1] - from[1]) > 1e-6)) alDotMoved(p.camera, k, to, from);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
          return;
        }
        const start = { x: e.clientX, y: e.clientY, px: view.px, py: view.py };
        let shield = null;
        const move = (ev) => {
          if (!shield) {
            if (!(al.space || view.z > 1.005) || Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
            shield = document.createElement("div");
            shield.className = "al-shield";
            document.body.appendChild(shield);
            panned = true;
          }
          view.px = start.px + ev.clientX - start.x; view.py = start.py + ev.clientY - start.y;
          apply();
        };
        const up = () => {
          window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up);
          if (shield) shield.remove();
          setTimeout(() => { panned = false; }, 0);
        };
        window.addEventListener("mousemove", move);
        window.addEventListener("mouseup", up);
      });
      frame.addEventListener("click", (e) => { if (panned || al.space || e.target.closest(".al-zbtns")) return; alClickPhoto(p.camera, e, el); });
      // Clique duplo: volta à foto inteira (e não marca nada)
      frame.addEventListener("dblclick", (e) => {
        if (e.target.closest(".al-zbtns")) return;
        alDropLastClick();
        view.z = 1; view.px = 0; view.py = 0;
        apply();
      });
      // Botões de zoom no canto: − + e Fit (a foto inteira), em volta do centro
      const zb = document.createElement("span");
      zb.className = "al-zbtns";
      const zoomBy = (k) => {
        const W = frame.clientWidth, H = frame.clientHeight, fx = (W / 2 - view.px) / view.z, fy = (H / 2 - view.py) / view.z;
        view.z = k ? Math.max(1, Math.min(8, view.z * k)) : 1;
        view.px = W / 2 - fx * view.z; view.py = H / 2 - fy * view.z;
        apply();
      };
      [["−", "Zoom out", 1 / 1.5], ["+", "Zoom in", 1.5], ["Fit", "Show the whole photo", 0]].forEach(([t, title, k]) => {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = t; b.title = title; b.setAttribute("aria-label", title);
        b.addEventListener("click", (e) => { e.stopPropagation(); zoomBy(k); });
        b.addEventListener("dblclick", (e) => e.stopPropagation());
        zb.appendChild(b);
      });
      frame.appendChild(zb);
      return frame;
    }
    return el;
  }
  // Espaço seguro no passo 2: o mouse vira a mão de arrastar e o clique não marca
  document.addEventListener("keydown", (e) => {
    if (e.key !== " " || !alUndoActive() || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    e.preventDefault();
    if (!al.space) alSpace(true);
  }, true);
  // (Mac: as repetições da tecla segurada escondiam o cursor e ele piscava durante o arrasto; o mesmo conserto do
  // Align photos: o programa engole as repetições e pede o cursor de volta)
  function alSpace(on) {
    al.space = on; $("csAlignMain").classList.toggle("space-pan", on);
    if (typeof window.spaceHold === "function") window.spaceHold(on ? "1" : "0");
    if (on && typeof window.cursorShow === "function") { window.cursorShow(); [30, 90, 200].forEach((ms) => setTimeout(() => window.cursorShow(), ms)); }
  }
  document.addEventListener("keyup", (e) => { if (e.key === " " && al.space) alSpace(false); }, true);
  window.addEventListener("blur", () => { if (al.space) alSpace(false); });
  // A linha da haste: posta depois que a foto tem tamanho na tela
  function alPlaceLines(root) {
    // A foto grande no tamanho que cabe (largura até 640 px e altura do que sobra), sem deformar
    const view = root.querySelector(".ma-view2"), big = view && view.querySelector(".ma-row > .al-photo");
    if (big) {
      const under = view.querySelector(".ma-under"), side = view.querySelector(".ma-side");
      const ratio = parseFloat(big.style.aspectRatio) || 1.5;
      // A linha de baixo (nome, instruções e Guided aim) tem a largura da foto: o botão termina na borda direita dela.
      // Duas voltas: a largura muda a quebra das instruções, que muda a altura que sobra para a foto.
      for (let pass = 0; pass < 2; ++pass) {
        const h = view.clientHeight - (under ? under.offsetHeight : 0) - 10;
        big.style.width = Math.max(120, Math.min(640, view.clientWidth - (side ? side.offsetWidth + 18 : 0), h * ratio)) + "px";
        if (under) under.style.width = big.style.width;
      }
      if (big._alApply) big._alApply();
    }
    root.querySelectorAll(".al-seg").forEach((s) => {
      const box = { width: s.parentElement.offsetWidth, height: s.parentElement.offsetHeight };  // sem o zoom
      const ax = s.dataset.ax * box.width, ay = s.dataset.ay * box.height, bx = s.dataset.bx * box.width, by = s.dataset.by * box.height;
      s.style.height = Math.hypot(bx - ax, by - ay) + "px";
      s.style.transform = "rotate(" + (-Math.atan2(bx - ax, by - ay) * 180 / Math.PI) + "deg)";
    });
  }
  function alClickPhoto(camera, e, el) {
    if (al.busy) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return;
    // O segundo clique de um clique duplo (mesmo lugar, logo em seguida) não é uma marca
    const now = Date.now(), last = al.lastClick;
    if (last && now - last.t < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 6) return;
    al.lastClick = { t: now, x: e.clientX, y: e.clientY };
    if (!al.clicks || al.clicks.camera !== camera) al.clicks = { camera, points: [] };
    al.clicks.points.push([x, y]);
    if (al.clicks.points.length === 3) {
      // A terceira marca espera um instante antes de valer: pode ser o começo de um clique duplo (zoom)
      alRender();
      clearTimeout(al.commit);
      al.commit = setTimeout(() => alCommitClicks(camera), 320);
      return;
    }
    alRender();
  }
  // Ajuste fino (decisão do dono, 2026-11-24): cada ponto que o programa achou pode ser arrastado na foto grande. O
  // ponto fica exatamente onde foi solto (sem encaixe automático) e só a conta daquela câmera muda: a foto de
  // referência da procura e as outras fotos não são tocadas. "Back to automatic" devolve os pontos achados pelo
  // programa (ficam guardados em d.auto). Uma procura nova (Fire again, marcar de novo) substitui o ajuste.
  function alDotMoved(camera, k, to, from) {
    const d = al.data[camera];
    if (!d || !d.marks) return;
    d.marks[k] = [Math.max(0, Math.min(1, to[0])), Math.max(0, Math.min(1, to[1]))];
    if (from) { (al.drags = al.drags || []).push({ camera, k, from }); al.redos = []; }
    d.adjusted = !d.auto || d.marks.some((m, i) => Math.abs(m[0] - d.auto[i][0]) > 1e-6 || Math.abs(m[1] - d.auto[i][1]) > 1e-6);
    alSolve();
    alRender();
  }
  // Refazer (Ctrl+Shift+Z ou Ctrl+Y): o último arrasto desfeito volta
  function alRedo() {
    if (al.busy || al.firing || !al.redos || !al.redos.length) return;
    const g = al.redos.pop(), d = al.data[g.camera];
    if (!d || !d.marks) return;
    al.sel = g.camera;
    const from = d.marks[g.k].slice();
    (al.drags = al.drags || []).push({ camera: g.camera, k: g.k, from });
    alDotMoved(g.camera, g.k, g.to, null);
  }
  // Quais dos três pontos desta foto foram postos à mão (estão fora de onde o programa achou)
  function alHandPoints(camera) {
    const d = al.data[camera];
    if (!d || !d.marks) return [false, false, false];
    return d.marks.map((m, i) => !d.auto || Math.abs(m[0] - d.auto[i][0]) > 1e-6 || Math.abs(m[1] - d.auto[i][1]) > 1e-6);
  }
  // Um ponto só de volta para onde o programa achou (entra no desfazer, como um arrasto)
  function alDotAuto(camera, k) {
    const d = al.data[camera];
    if (!d || !d.auto || !d.marks) return;
    alDotMoved(camera, k, d.auto[k].slice(), d.marks[k].slice());
  }
  function alDotsAuto(camera) {
    const d = al.data[camera];
    if (!d || !d.auto) return;
    d.marks = JSON.parse(JSON.stringify(d.auto)); d.adjusted = false;
    al.drags = (al.drags || []).filter((x) => x.camera !== camera); al.redos = [];
    alSolve();
    alRender();
  }
  // Clique duplo: o primeiro clique dele não vale como marca
  function alDropLastClick() {
    if (!al.lastClick || Date.now() - al.lastClick.t > 600 || !al.clicks || !al.clicks.points.length) return;
    clearTimeout(al.commit);
    al.clicks.points.pop();
    if (!al.clicks.points.length) al.clicks = null;
    al.lastClick = null;
    alRender();
  }
  function alCommitClicks(camera) {
    if (!al.open || al.step !== 2 || !al.clicks || al.clicks.camera !== camera || al.clicks.points.length !== 3) return;
    {
      const raw = al.clicks.points.slice();
      const pts = raw.slice().sort((a, b) => a[1] - b[1]);  // de cima para baixo
      // Para o Ctrl+Z: como estava antes desta marcação, e os dois primeiros cliques
      al.undo = { camera, clicks: raw.slice(0, 2), ref: al.ref, data: JSON.parse(JSON.stringify(al.data)), session: al.session };
      al.clicks = null;
      alMarked(camera, pts);
    }
  }
  // Ctrl+Z (Cmd+Z no Mac) no passo 2: tira o último clique; logo depois do terceiro clique, desfaz a marcação
  // inteira (volta ao que estava, com os dois primeiros cliques de volta na foto)
  function alUndoActive() { return al.open && al.step === 2; }
  function alUndo() {
    if (al.busy || al.firing) return;
    if (al.clicks && al.clicks.points.length) {
      clearTimeout(al.commit);
      al.clicks.points.pop();
      if (!al.clicks.points.length) al.clicks = null;
      alRender();
      return;
    }
    if (al.drags && al.drags.length) {  // o último ponto arrastado volta para onde estava
      const g = al.drags.pop();
      al.sel = g.camera;
      (al.redos = al.redos || []).push({ camera: g.camera, k: g.k, to: al.data[g.camera].marks[g.k].slice() });
      alDotMoved(g.camera, g.k, g.from, null);
      return;
    }
    const u = al.undo;
    if (!u || u.session !== al.session) return;
    al.undo = null;
    al.data = u.data;
    al.sel = u.camera;
    al.clicks = { camera: u.camera, points: u.clicks };
    const wasRef = al.ref === u.camera;
    al.ref = u.ref;
    // A foto de referência do programa volta às marcas de antes (se era esta e já tinha marcas)
    const d = al.data[u.camera], p = alPhotoOf(u.camera);
    if (wasRef && u.ref === u.camera && d && d.marks && p) {
      al.busy = true;
      Promise.resolve(window.alignMark(JSON.stringify({ session: al.session, file: p.file, clicks: d.marks, reference: true })))
        .then(() => { al.busy = false; alSolve(); alRender(); });
    } else alSolve();
    alRender();
  }
  function alRenderAim() {
    alHead("Align cameras · aim", AL_SUB2, 2);
    const main = $("csAlignMain");
    main.className = "ts-main";
    main.innerHTML = "";
    const w = document.createElement("div");
    w.className = "ma";
    const list = document.createElement("div");
    list.className = "ma-list";
    // A lista fica sempre na ordem do rig. Antes vinham primeiro as câmeras com mais ajustes a fazer, e com o Live aim
    // a lista se reordenava sozinha enquanto a pessoa mexia na câmera (retorno do dono, 2026-11-24)
    const order = al.photos.slice().sort((a, b) => a.order - b.order);
    const marked = al.photos.some((p) => (al.data[p.camera] || {}).tried);
    // A câmera escolhida caiu: a escolha passa para a primeira que continua ligada
    if (al.sel && alIsOff(al.sel) && alLive().length) { al.sel = alLive().slice().sort((a, b) => a.order - b.order)[0].camera; if (al.clicks && al.clicks.camera !== al.sel) al.clicks = null; }
    (marked ? order : al.photos).filter((p) => !alIsOff(p.camera)).forEach((p) => {
      // Abaixo do nome: a situação numa etiqueta (âmbar = falta algo; verde = pronta) e o primeiro ajuste
      const d = al.data[p.camera] || {};
      const fixes = alLines(p.camera).filter(([c]) => c === "fix").map(([, t]) => t);
      let tag = "", text = "";
      if (!p.file) { tag = '<span class="cs-tag diff">No photo</span>'; }
      else if (d.tried && !d.found) { tag = '<span class="cs-tag diff">Marks not found</span>'; text = "Click its three marks"; }
      else if ((d.found || alMoved(p.camera)) && alAim(p.camera)) {
        tag = fixes.length ? '<span class="cs-tag diff">' + plural(fixes.length, "fix needed", "fixes needed") + "</span>" : '<span class="cs-tag ok">Ready</span>';  // (texto do dono, 2026-11-27: "changes" não dizia de quê)
        text = fixes[0] || "";
      } else if (!marked) text = "Click the three marks";
      const it = document.createElement("div");
      it.className = "ma-item" + (p.camera === al.sel ? " sel" : "") + (fixes.length || (d.tried && !d.found) ? " needs" : d.found ? " ready" : "");
      it.dataset.camera = p.camera;
      it.appendChild(alPhotoEl(p, false));
      // Lista estreita (janela abaixo de 1240px, layout C aprovado pelo dono, 2026-11-28): o estado numa faixa na base
      // da miniatura, em poucas palavras, no lugar da etiqueta embaixo do nome
      const strip = !p.file ? ["diff", "No photo"] : d.tried && !d.found ? ["diff", "No marks"]
        : (d.found || alMoved(p.camera)) && alAim(p.camera) ? (fixes.length ? ["diff", plural(fixes.length, "fix", "fixes")] : ["ok", "Ready"]) : null;
      if (strip) it.firstElementChild.insertAdjacentHTML("beforeend", '<span class="ma-strip ' + strip[0] + '">' + strip[1] + "</span>");
      it.insertAdjacentHTML("beforeend", "<div><b>Camera " + alNum(p) + "</b>" + tag + (text ? '<span class="t">' + alEsc(text) + "</span>" : "") + "</div>");
      it.addEventListener("click", () => { al.sel = p.camera; if (al.clicks && al.clicks.camera !== p.camera) al.clicks = null; alRender(); });
      // O Tab para uma vez só na coluna (na câmera escolhida) e ↑ ↓ andam entre as câmeras (pedido do dono, 2026-11-27)
      it.tabIndex = p.camera === al.sel ? 0 : -1; it.setAttribute("role", "button");
      // (keyAct: chamado pelo tratador de teclas da janela, focusKeys; dentro do Camera settings as teclas não chegam aqui)
      it.keyAct = (key) => {
        if (key !== "ArrowUp" && key !== "ArrowDown") return false;
        const all = [...list.querySelectorAll(".ma-item:not(.gone)")], to = all[all.indexOf(it) + (key === "ArrowDown" ? 1 : -1)];
        if (!to) return true;
        const cam = to.dataset.camera;
        to.click();
        const again = document.querySelector('#csAlignMain .ma-item[data-camera="' + cam + '"]');
        if (again) { again.focus(); again.scrollIntoView({ block: "nearest" }); }
        return true;
      };
      it.dataset.order = String(p.order);
      list.appendChild(it);
    });
    // A câmera que não está conectada continua na lista, apagada, no lugar do número dela
    alGoneAll().forEach((g) => {
      const it = document.createElement("div");
      it.className = "ma-item gone needs";
      it.dataset.camera = g.camera;
      it.title = g.camera + " is not connected";
      const ph = document.createElement("div");
      ph.className = "al-photo";
      if (g.url) ph.style.backgroundImage = 'url("' + g.url + '")';
      ph.style.aspectRatio = String(g.ratio || 1.5);
      ph.insertAdjacentHTML("beforeend", '<span class="al-num">' + alNum(g) + "</span>");
      it.appendChild(ph);
      // (caiu depois da foto: basta religar; sumiu num Fire again e já voltou: falta a foto nova dela)
      const back = !g.live && !alIsOff(g.camera);
      ph.insertAdjacentHTML("beforeend", '<span class="ma-strip diff">' + (back ? "No new photo" : "Not connected") + "</span>");
      it.insertAdjacentHTML("beforeend", "<div><b>Camera " + alNum(g) + '</b><span class="cs-tag diff">' + (back ? "No new photo" : "Not connected") + '</span><span class="t">' +
        (back ? "Connected again: fire again to include it" : g.live ? "Turn it on to reconnect" : g.url ? "No new photo: this is the last one it took" : "No photo") + "</span></div>");
      if (back) it.title = g.camera + " has no new photo";
      const next = Array.from(list.children).find((x) => !x.classList.contains("gone") && Number(x.dataset.order) > g.order);
      list.insertBefore(it, next || null);
    });
    w.appendChild(list);
    const view = document.createElement("div");
    view.className = "ma-view2";
    const sel = alPhotoOf(al.sel);
    if (sel) {
      // A foto grande e, à direita dela, as instruções de marcação (a ordem dos cliques); embaixo, o que mexer na câmera
      const row = document.createElement("div");
      row.className = "ma-row";
      row.appendChild(alPhotoEl(sel, true));
      const side = document.createElement("div");
      side.className = "ma-side";
      const under = document.createElement("div");
      under.className = "ma-under";
      const d = al.data[sel.camera] || {};
      // O nome da câmera e o Guided aim na mesma linha; embaixo, a largura toda da foto para os instrumentos
      // (o botão ficava solto ao lado do texto: retorno do dono, 2026-11-24)
      let html = '<div><div class="ma-head"><h4>Camera ' + alNum(sel) + " · " + alEsc(sel.camera) + '</h4><button type="button" class="btn btn-small btn-secondary" id="csAlignGuided"' + (al.ref && !al.busy && !al.check ? "" : ' disabled title="Click the three marks in one photo first"') + ">Guided aim</button></div>", sideHtml = "";
      if (al.busy) html += "";  // (a tela de espera cobre o passo: alWait)
      else if (al.check === sel.camera) {
        const others = al.photos.filter((q) => q.file && q.camera !== sel.camera).length;
        html += '<div class="al-check"><b>These do not look like the three marks</b><p>The three points you clicked have no clear color or shape of their own, so the search in the other ' +
          plural(others, "photo", "photos") + " would be slow and may fail. Click the middle of each mark, from top to bottom.</p>" +
          '<div><button type="button" class="btn btn-primary btn-small" id="csAlignCheckAgain">Click again</button><button type="button" class="btn btn-secondary btn-small" id="csAlignCheckGo">Search anyway</button></div></div>';
      }
      else if ((al.clicks && al.clicks.camera === sel.camera) || !d.found) {
        // A ordem dos cliques, de cima para baixo: feito (✓), o da vez (aceso) e os que faltam
        const done = al.clicks && al.clicks.camera === sel.camera ? al.clicks.points.length : 0;
        if (!d.found && d.tried && !done) html += '<div class="al-warn">The app did not find the marks in this photo. Click the three marks, from top to bottom.</div>';
        sideHtml = '<div class="al-title">Click the marks</div><div class="al-order" id="csAlignOrder">' + ["Top", "Middle", "Bottom"].map((t, k) =>
          '<span class="al-ord ' + (k < done ? "done" : k === done ? "on" : "") + '"><i>' + (k < done ? "✓" : k + 1) + "</i>" + t + " mark</span>").join("") + "</div>" +
          '<p class="al-hint dim">' + (done < 3 ? "Click the " + ["top", "middle", "bottom"][done] + " mark in the photo." : "Finding the marks") + (done ? " " + (navigator.platform.indexOf("Mac") >= 0 ? "Cmd" : "Ctrl") + "+Z takes back the last click." : "") + '</p><p class="al-hint dim">Scroll to zoom · drag to move · double-click for the whole photo.</p>';
      }
      else {
        // Os instrumentos (forma U2); a lista em texto continua na página, fora da vista
        html += '<div class="inst-grid" id="csAlignInst">' + instHtml(alInst(sel.camera), alEsc) + '</div><ul class="in-list inst-text">' + alLines(sel.camera).map(([c, t]) => '<li class="' + c + '">' + alEsc(t) + "</li>").join("") + "</ul>";
        // Ajuste fino dos pontos: painel ao lado da foto, uma linha por ponto (forma F3, escolhida pelo dono em 2026-11-24)
        const hand = alHandPoints(sel.camera), nHand = hand.filter(Boolean).length;
        sideHtml = '<div class="al-points"><div class="al-points-head"><span>Points</span>' + (nHand ? '<span class="by-hand" id="csAlignAdjusted">' + nHand + " by hand</span>" : "") + "</div>" +
          ["Top", "Middle", "Bottom"].map((name, k) => '<div class="al-point' + (hand[k] ? " hand" : "") + '"><i></i><span class="n">' + name + '</span><span class="s">' + (hand[k] ? "By hand" : "Automatic") + "</span>" +
            '<button type="button" class="al-point-back" data-k="' + k + '"' + (hand[k] ? "" : " disabled") + ' title="Puts this point back where the app found it" aria-label="' + name + ' point back to automatic">↺</button></div>').join("") +
          '<button type="button" class="btn btn-small btn-secondary" id="csAlignDotsAuto"' + (nHand ? "" : " disabled") + ' title="Puts the three points of this photo back where the app found them">Back to automatic</button></div>' +
          '<p class="al-hint dim">Drag a point to put it exactly on its mark. Scroll to zoom in first.</p>';
      }
      html += "</div>";
      // (Guided aim: uma câmera por vez, numa janela própria, com a imagem ao vivo; o botão está no cabeçalho acima)
      under.innerHTML = html;
      under.querySelector("#csAlignGuided").addEventListener("click", gaOpen);
      const again = under.querySelector("#csAlignCheckAgain");
      if (again) {
        again.addEventListener("click", alMarksAgain);
        under.querySelector("#csAlignCheckGo").addEventListener("click", () => { const cam = al.check; al.check = ""; alFindAll([cam]); });
      }
      side.innerHTML = sideHtml;
      { const auto = side.querySelector("#csAlignDotsAuto"); if (auto) auto.addEventListener("click", () => alDotsAuto(sel.camera)); }
      side.querySelectorAll(".al-point-back").forEach((b) => b.addEventListener("click", () => alDotAuto(sel.camera, +b.dataset.k)));
      row.appendChild(side);
      view.appendChild(row);
      view.appendChild(under);
    }
    w.appendChild(view);
    main.appendChild(w);
    const uneven = marked ? alUnevenNote(true) : null;
    if (uneven) { const hint = main.querySelector(".al-hint"); if (hint) hint.after(uneven); else main.insertBefore(uneven, main.firstChild); }
    if (al.busy || al.firing) alWait(main);
    requestAnimationFrame(() => alPlaceLines(main));
    const livePhotos = alLive();
    const need = livePhotos.filter((p) => alBad(p.camera)).length;
    const allMarked = livePhotos.length > 0 && livePhotos.every((p) => (al.data[p.camera] || {}).found && al.solved[p.camera]);
    // Com Live aim, uma câmera mexida depois da foto: as fotos não valem mais para guardar o alinhamento
    const moved = livePhotos.some((p) => alMoved(p.camera));
    const goneN = alGoneAll().length;
    alFoot((marked ? need + " of " + livePhotos.length + " cameras need a change" : "") + (goneN ? (marked ? " · " : "") + goneN + " not connected" : ""),
      [["← Back", "btn-secondary", () => { al.step = 1; alRender(); }],
       ["Cancel", "btn-secondary", alCancel],
       ["Fire again", "btn-secondary", alFire, { disabled: al.busy || busy || csTest.capturing || !alConnected().length }],
       ["Review alignment", "btn-primary", () => { al.step = 3; alRender(); }, { disabled: !allMarked || al.busy || moved, title: !allMarked ? "Every photo needs its three marks first" : moved ? "The cameras moved since these photos. Fire again first." : "" }]]);
    if (al.firing) { const n = $("csAlignNote"); if (n) n.textContent = "Taking a photo with each camera"; }
    alFootWarn();
  }
  // ----- Passo 3 (forma B, decisão do dono em 2026-11-22): a tela do Align photos com os valores da haste -----
  // As fotos do alinhamento entram no mesmo editor do Export (alignScreen), já com os valores calculados pela haste;
  // a pessoa ajusta por cima e toca a sequência para conferir. "Back to the stick values" desfaz os ajustes. Ao
  // salvar, cada ajuste volta a ser a receita da câmera (mover e tamanho em frações da foto, e o giro).
  function alEditSig() {
    return al.session + "|" + alLive().filter((p) => al.solved[p.camera]).map((p) => { const n = al.solved[p.camera]; return p.camera + ":" + p.file + ":" + [n.dx, n.dy, n.rot, n.scale].map((v) => (+v).toFixed(6)).join(","); }).join(";");
  }
  function alEditOff() {
    if (!al.editOn) return;
    al.editOn = false;
    if (al.edit) { clearTimeout(al.edit.timer); al.edit.timer = 0; }
    exp.keyNav = null; exp.keyMove = null; exp.alignToolKey = null; exp.alignAlt = null; exp.alignQuiet = null; exp.alignLayout = null; exp.alignView = null; exp.alignStartPan = null;
    $("csAlignMain").classList.remove("space-pan", "rig-edit");
  }
  const alEditTouched = (ed, f) => { const a = ed.st.align.byFile[f], s0 = ed.stick[f]; return !!a && !!s0 && rigEntryText(a) !== rigEntryText(s0); };
  const alEditHand = (ed) => ed.items.filter((it) => alEditTouched(ed, it.file)).length;
  function alEditEnsure() {
    const sig = alEditSig();
    if (al.edit && al.edit.sig === sig) return al.edit;
    if (al.edit) clearTimeout(al.edit.timer);
    const photos = alLive().filter((p) => al.solved[p.camera]).slice().sort((a, b) => a.order - b.order);
    const st = defaultSettings(), sizes = {}, items = [];
    photos.forEach((p) => {
      const d = al.data[p.camera];
      sizes[p.file] = { w: d.w, h: d.h };
      items.push({ group: pad(p.order) + "_" + p.camera, order: p.order, file: p.file, previewable: true, session: al.session, files: [{ camera: p.camera, file: p.file, order: p.order }], title: p.camera, subtitle: "" });
    });
    const session = { name: al.session, photos: [], rigDraft: { savedAt: "draft", cameras: photos.map((p) => { const n = al.solved[p.camera], d = al.data[p.camera]; return { camera: p.camera, dx: n.dx, dy: n.dy, rot: n.rot, scale: n.scale, width: d.w, height: d.h }; }) } };
    const ed = al.edit = { sig, session, items, st, sizes, ready: false, failed: false, playing: false, paused: false, speed: PLAY_SPEEDS.indexOf(1), reverse: true, pos: 0, stick: {}, snap: "", timer: 0, unit: "camera" };
    ed.alive = () => al.edit === ed; ed.render = () => alRender();
    // A proporção das sessões novas (decisão do dono, 2026-11-26, alternativa B): começa na que foi salva com o
    // alinhamento anterior; com as câmeras em formas diferentes, "As shot" não vale (S4) e a pessoa tem de escolher
    {
      const sv = al.saved || {}, mixed = alRatioInfo().mixed;
      if (RATIOS[sv.ratio]) { st.crop.ratio = sv.ratio; st.crop.orient = sv.orient === "h" || sv.orient === "v" ? sv.orient : ""; }
      st.crop.res = sv.res === "low" ? "low" : "high";
      st.crop.loaded = true;
      ed.ratioOpen = mixed && st.crop.ratio === "asshot";  // falta escolher
    }
    st.rigStep = {
      items, sizes,
      photo: (file, size) => orderPhoto(al.session, file, size),
      changed: () => alEditChanged(ed),
      stickOf: (f) => Object.assign({}, ed.stick[f]),
      anchorOf: (f) => { const ph = photos.find((x) => x.file === f), d = ph && al.data[ph.camera], m = d && d.marks && d.marks[1]; return m ? { x: m[0], y: m[1] } : null; },
      touched: (f) => alEditTouched(ed, f),
      top: (box) => alEditTop(ed, box),
      transport: (bar) => alEditTransport(ed, bar),
      gone: () => alGoneAll(),
      playing: () => ed.playing,
      // (o editor terminou de montar as camadas: mostra a foto da vez e segue tocando)
      attach: (view) => { ed.view = view; const o = alPlayOrder(ed); ed.pos = Math.min(ed.pos, o.length - 1); view.show(o[ed.pos]); alPlayTick(ed); },
      playStep: (d) => alPlayStep(ed, d),
      playStop: () => alPlayStop(ed),
      mixed: () => alRatioInfo().mixed,
      ratio: (ratio, orient) => alEditRatio(ed, ratio, orient),
      res: (res) => alEditRatio(ed, ed.st.crop.ratio, ed.st.crop.orient, res),
    };
    exp.photo = 0; exp.alignView = null; alignPrefs.tool = "pointer"; exp.alignAll = false; exp.alignAllAnchor = null; exp.alignCanvasMode = false;
    rigApply(session, st, true).then(() => {
      if (al.edit !== ed) return;
      items.forEach((it) => { if (st.align.byFile[it.file]) ed.stick[it.file] = Object.assign({}, st.align.byFile[it.file]); });
      ed.failed = !items.length || items.some((it) => !ed.stick[it.file]);
      ed.snap = JSON.stringify(st.align.byFile);
      ed.ready = true;
      alRender();
    });
    return ed;
  }
  // As formas das fotos do alinhamento (como ratioInfo das sessões): { byGroup, present, common, mixed }
  function alRatioInfo() {
    const byGroup = {}, counts = {};
    alLive().filter((p) => al.solved[p.camera]).forEach((p) => { const d = al.data[p.camera], r = d && ratioName(d.w, d.h); if (r) { byGroup[pad(p.order) + "_" + p.camera] = r; counts[r] = (counts[r] || 0) + 1; } });
    const present = Object.keys(counts);
    const common = present.slice().sort((a, b) => counts[b] - counts[a] || keepFraction("3:2", b) - keepFraction("3:2", a) || RATIO_ORDER.indexOf(a) - RATIO_ORDER.indexOf(b))[0] || "";
    return { byGroup, present, common, mixed: present.length > 1 };
  }
  // Trocar a proporção das sessões novas no passo 3: os valores da haste são refeitos para o quadro novo (o fator
  // comum de tamanho muda com ele) e os ajustes feitos à mão acompanham na mesma medida. Um passo do ⌘Z.
  // res ("high" ou "low"): a troca é da resolução; a proporção fica como está (mesmo ainda por escolher)
  function alEditRatio(ed, ratio, orient, res) {
    if (al.edit !== ed || !ed.ready || !(ratio === "asshot" || RATIOS[ratio])) return;
    if (!res && ratio === "asshot" && alRatioInfo().mixed) return;  // (S4)
    if (res && res === (ed.st.crop.res === "low" ? "low" : "high")) return;
    if (ed.playing) { clearTimeout(ed.timer); ed.playing = false; }
    const st = ed.st;
    const state = () => ({ ratio: st.crop.ratio, orient: st.crop.orient, res: st.crop.res === "low" ? "low" : "high", open: ed.ratioOpen, by: JSON.stringify(st.align.byFile), stick: JSON.stringify(ed.stick) });
    const put = (q) => { if (!al.open || al.step !== 3 || al.edit !== ed) return false; st.crop.ratio = q.ratio; st.crop.orient = q.orient; st.crop.res = q.res; ed.ratioOpen = q.open; st.align.byFile = JSON.parse(q.by); ed.stick = JSON.parse(q.stick); ed.snap = q.by; if (ed.playing) { clearTimeout(ed.timer); ed.playing = false; } alRender(); };
    const before = state(), prev = JSON.parse(before.by), old = JSON.parse(before.stick);
    const touched = ed.items.filter((it) => alEditTouched(ed, it.file)).map((it) => it.file);
    if (res) st.crop.res = res;
    else { st.crop.ratio = ratio; st.crop.orient = ratio === "asshot" || ratio === "1:1" ? "" : orient || ""; ed.ratioOpen = false; }
    ed.ready = false;  // (a entrada dos valores novos não é um passo à parte)
    rigApply(ed.session, st, true).then(() => {
      if (al.edit !== ed) return;
      ed.items.forEach((it) => {
        const f = it.file, s1 = st.align.byFile[f];
        if (!s1) return;
        ed.stick[f] = Object.assign({}, s1);
        if (touched.includes(f) && prev[f] && old[f] && old[f].scale > 0) {
          const k = s1.scale / old[f].scale, a = prev[f];
          st.align.byFile[f] = Object.assign({}, a, { dx: a.dx * k, dy: a.dy * k, scale: a.scale * k, base: (a.base || a.scale) * k });
        }
      });
      ed.snap = JSON.stringify(st.align.byFile);
      ed.ready = true;
      const after = state();
      recordAction({ label: res ? "Align cameras · resolution" : "Align cameras · aspect ratio", alignWin: true, undo: () => put(before), redo: () => put(after) });
      alRender();
    });
  }
  // Uma mudança terminou (o editor chama no lugar de gravar na sessão): vira um passo do ⌘Z e atualiza o rodapé
  function alEditChanged(ed) {
    if (al.edit !== ed || !ed.ready) return;  // (a entrada dos valores da haste não é um passo do ⌘Z)
    const now = JSON.stringify(ed.st.align.byFile);
    if (now !== ed.snap) {
      const before = ed.snap, at = exp.photo || 0;
      // (como no Export: desfazer e refazer voltam para a foto em que a mudança foi feita)
      const go = (snap) => { if (!al.open || al.step !== 3 || al.edit !== ed) return false; ed.st.align.byFile = JSON.parse(snap); ed.snap = snap; if (ed.playing) { clearTimeout(ed.timer); ed.playing = false; } exp.photo = at; alRender(); };
      recordAction({ label: "Align cameras · photo adjustment", alignWin: true, undo: () => go(before), redo: () => go(now) });
      ed.snap = now;
    }
    const back = $("alignBackStick"); if (back) back.disabled = !alEditHand(ed);
    alEditFootNote(ed);
    alignKeepsShow(ed.session, ed.st);
  }
  function alEditFootNote(ed) {
    const n = $("csAlignNote"); if (!n || n.classList.contains("warn")) return;
    const k = alEditHand(ed);
    n.textContent = "Values from the stick · " + k + (k === 1 ? " photo" : " photos") + " adjusted by hand";
    n.classList.add("rig-note");
  }
  // Tocar a sequência, na própria tela (pedido do dono, 2026-11-25): o editor monta uma camada por foto e entrega
  // "show(k)"; daqui saem o relógio e os controles (‹ pausa ›, Speed, Reverse loop; 1x = 220 ms por foto, como no
  // tocador da janela principal). Parar deixa na tela a foto que estava passando.
  function alPlayOrder(ed) { return cycleOrder(ed.items.length, ed.reverse); }
  function alPlayTick(ed) {
    clearTimeout(ed.timer); ed.timer = 0;
    if (!ed.alive() || !ed.playing || ed.paused || !ed.view || ed.items.length < 2) return;
    ed.timer = setTimeout(() => { const o = alPlayOrder(ed); ed.pos = (ed.pos + 1) % o.length; ed.view.show(o[ed.pos]); alPlayTick(ed); }, 220 / PLAY_SPEEDS[ed.speed]);
  }
  function alPlayStep(ed, d) {
    if (!ed.view) return;
    ed.paused = true; if (ed.paint) ed.paint();
    const o = alPlayOrder(ed); ed.pos = (ed.pos + d + o.length) % o.length; ed.view.show(o[ed.pos]);
    alPlayTick(ed);
  }
  function alPlayStop(ed) {
    clearTimeout(ed.timer); ed.timer = 0;
    if (ed.view) exp.photo = ed.view.at();
    ed.playing = false; ed.view = null; ed.paint = null;
    ed.render();
  }
  // O mesmo tocador no Align photos do Export (pedido do dono, 2026-11-26): o estado fica em exp.play, por sessão
  function expPlayOff() { if (exp.play) { clearTimeout(exp.play.timer); exp.play = null; } }
  function expPlay(session, items, rerender) {
    let ed = exp.play;
    if (!ed || ed.name !== session.name) { expPlayOff(); ed = exp.play = { name: session.name, playing: false, paused: false, speed: PLAY_SPEEDS.indexOf(1), reverse: true, pos: 0, timer: 0, view: null, paint: null, unit: "photo" }; }
    clearTimeout(ed.timer); ed.timer = 0; ed.view = null;
    ed.items = items; ed.render = rerender;
    ed.alive = () => exp.play === ed && !!exp.aligning && !$("exportOverlay").classList.contains("hidden");
    return {
      playing: () => ed.playing,
      attach: (view) => { ed.view = view; const o = alPlayOrder(ed); ed.pos = Math.min(ed.pos, o.length - 1); view.show(o[ed.pos]); alPlayTick(ed); },
      playStep: (d) => alPlayStep(ed, d),
      playStop: () => alPlayStop(ed),
      transport: (bar) => alEditTransport(ed, bar),
    };
  }
  // Linha de cima: só a volta aos valores da haste (o Keeps entra antes, pelo editor). Fica igual tocando ou não:
  // nada muda de lugar ao entrar e sair do modo de tocar (pedido do dono, 2026-11-25)
  function alEditTop(ed, box) {
    const uneven = alUnevenNote(false);
    if (uneven) box.insertBefore(uneven, box.firstChild);  // (a etiqueta das marcas, junto do Keeps)
    // As câmeras fotografaram em formas diferentes: o aviso fica aqui (com o rig alinhado, a janela "Mixed ratios"
    // não abre depois do disparo: decisão M1 do dono, 2026-11-26)
    const info = alRatioInfo();
    if (info.mixed) {
      const m = el("span", "al-chip", "Mixed ratios"); m.id = "csAlignMixed";
      m.dataset.itip = ratioText(info) + (ed.ratioOpen ? " Choose an aspect ratio in New sessions, on the right: with different shapes, As shot is not available."
        : " New sessions are cropped to " + ratioShown(ed.session.name, ed.st) + ". To keep every photo whole, set the cameras to the same ratio in Camera settings and fire again.");
      box.insertBefore(m, box.firstChild);
    }
    const back = button("Back to the stick values", () => {
      ed.items.forEach((it) => { ed.st.align.byFile[it.file] = Object.assign({}, ed.stick[it.file]); });
      alEditChanged(ed); alRender();
    }, { kind: "btn-link", title: "Drops the adjustments made by hand and goes back to the values worked out from the stick" });
    back.id = "alignBackStick";
    back.disabled = !alEditHand(ed);
    box.append(back);
    // A etiqueta da ampliação, ao lado do Keeps (protótipo S1, escolha do dono em 2026-11-27)
    { const tag = enlargedTag(ed.session, ed.st, () => setTimeout(alCompactTop, 0)), k = box.querySelector("#alignKeeps"); if (k) k.after(tag); else box.insertBefore(tag, back); }
    alCompactTop();  // (já neste desenho, se a linha estiver na tela)
  }
  // Janela estreita (protótipo K3, escolha do dono em 2026-11-26): quando a linha de cima do passo 3 não cabe numa
  // linha só, os avisos viram uma etiqueta com a contagem (a lista abre com o mouse em cima, como o triângulo do
  // Camera settings) e o Keeps encurta. Com largura de sobra, tudo volta ao texto inteiro.
  function alCompactTop() {
    const top = document.querySelector("#csAlignMain .rig-top");
    if (!top) { alWarnPopOff(); return; }
    const auto = top.querySelector(".align-auto"), keeps = top.querySelector("#alignKeeps");
    if (!auto) return;
    const old = top.querySelector("#csAlignWarns"); if (old) old.remove();
    alWarnPopOff();
    const chips = [...auto.querySelectorAll(".al-chip")];
    chips.forEach((c) => c.classList.remove("hidden"));
    if (keeps && keeps.dataset.full) keeps.textContent = keeps.dataset.full;
    top.classList.remove("compact");
    top.classList.add("fit-probe");
    const over = top.scrollWidth > top.clientWidth + 1;
    top.classList.remove("fit-probe");
    if (!over) return;
    top.classList.add("compact");
    if (keeps && keeps.dataset.short) keeps.textContent = keeps.dataset.short;
    if (chips.length < 2) return;
    chips.forEach((c) => c.classList.add("hidden"));
    const w = el("span", "al-chip al-warns"); w.id = "csAlignWarns"; w.tabIndex = 0;
    w.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M8 2.2 14.2 13H1.8z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.4v3.2M8 11.2v.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
    w.appendChild(document.createTextNode(chips.length + " warnings"));
    const show = () => {
      alWarnPopOff();
      const pop = el("div", "al-warn-pop"); pop.id = "csAlignWarnPop";
      pop.appendChild(el("b", "", chips.length + " warnings"));
      const grid = el("div", "al-warn-rows");
      chips.forEach((c) => { grid.append(el("span", "al-chip", c.id === "csAlignUneven" ? "Uneven marks" : c.id === "csAlignEnlarged" ? "Enlarged" : c.textContent), el("span", "", c.dataset.itip || c.textContent)); });
      pop.appendChild(grid);
      document.body.appendChild(pop);
      const r = w.getBoundingClientRect();
      pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8)) + "px";
      pop.style.top = Math.max(8, Math.min(r.bottom + 6, window.innerHeight - pop.offsetHeight - 8)) + "px";
    };
    w.addEventListener("pointerenter", show); w.addEventListener("focus", show);
    w.addEventListener("pointerleave", alWarnPopOff); w.addEventListener("blur", alWarnPopOff);
    auto.insertBefore(w, auto.firstChild);
  }
  function alWarnPopOff() { const p = $("csAlignWarnPop"); if (p) p.remove(); }
  window.addEventListener("resize", () => { if (al.open && al.step === 3) alCompactTop(); });
  // Os controles de tocar, sobre a foto: ‹ ▶ › Speed − 1.0x + Reverse loop; tocando, o ▶ vira pausa e entra o Stop.
  // Parado, ‹ › trocam de câmera.
  function alEditTransport(ed, bar) {
    const start = () => { ed.playing = true; ed.paused = false; ed.pos = Math.max(0, Math.min(ed.items.length - 1, exp.photo || 0)); ed.render(); };
    const prev = button("", () => { if (ed.playing) alPlayStep(ed, -1); else if (exp.keyNav) exp.keyNav(-1); }, { icon: "left", title: ed.playing || ed.unit === "photo" ? "Previous photo" : "Previous camera" });
    const play = button("", () => { if (!ed.playing) { start(); return; } ed.paused = !ed.paused; ed.paint(); alPlayTick(ed); }, { icon: "play", title: "Play the sequence" });
    const next = button("", () => { if (ed.playing) alPlayStep(ed, 1); else if (exp.keyNav) exp.keyNav(1); }, { icon: "right", title: ed.playing || ed.unit === "photo" ? "Next photo" : "Next camera" });
    play.id = ed.playing ? "alignPlayPause" : "alignPlay";
    const speedVal = el("span", "play-speed", "");
    const slower = button("", () => { ed.speed = Math.max(0, ed.speed - 1); ed.paint(); alPlayTick(ed); }, { icon: "minus", title: "Slower" });
    const faster = button("", () => { ed.speed = Math.min(PLAY_SPEEDS.length - 1, ed.speed + 1); ed.paint(); alPlayTick(ed); }, { icon: "plus", title: "Faster" });
    const rev = checkOption("Reverse loop", ed.reverse, (v) => { const k = ed.view ? ed.view.at() : 0; ed.reverse = v; if (ed.playing) { ed.pos = k; alPlayTick(ed); } });
    rev.title = "Play back and forth (1, 2, 3, 2, 1...)";
    ed.paint = () => {
      const pausedIcon = !ed.playing || ed.paused;
      play.innerHTML = icon(pausedIcon ? "play" : "pause"); play.title = !ed.playing ? (ed.unit === "photo" ? "Play the sequence, as it is aligned now" : "Play the sequence, as the photos will be after the alignment") : ed.paused ? "Play" : "Pause";
      speedVal.textContent = PLAY_SPEEDS[ed.speed].toFixed(2).replace(/0$/, "") + "x";
      slower.disabled = ed.speed === 0; faster.disabled = ed.speed === PLAY_SPEEDS.length - 1;
    };
    const ctl = el("span", "rig-play-ctl");
    ctl.append(prev, play, next, el("span", "align-auto-label", "Speed"), slower, speedVal, faster, rev);
    bar.appendChild(ctl);
    // O Stop está sempre na barra, apagado até começar a tocar: a barra não muda de tamanho (pedido do dono, 2026-11-25)
    const stop = button("Stop", () => { if (ed.playing) alPlayStop(ed); }, { kind: "btn-secondary btn-small", title: "Stop playing and go back to adjusting, on the photo that is showing" });
    stop.id = "alignPlayStop";
    stop.disabled = !ed.playing;
    bar.appendChild(stop);
    ed.paint();
  }
  function alRenderSave() {
    alHead("Align cameras · save", "This is what the app will do to the photos of every new session. Adjust any photo by hand and play the sequence to check. Nothing changes on the cameras.", 3);
    const main = $("csAlignMain");
    const ed = alEditEnsure();
    clearTimeout(ed.timer); ed.timer = 0; ed.view = null;
    main.className = "ts-main rig-edit";
    main.innerHTML = "";
    al.editOn = true;
    const gone = alGoneAll();
    if (!ed.ready) main.insertAdjacentHTML("beforeend", '<p class="sv-sum">Measuring the photos…</p>');
    else if (ed.failed) main.insertAdjacentHTML("beforeend", '<p class="sv-sum" id="csAlignNoEdit">The photos could not be laid over each other to adjust them here. The values from the stick are still saved.</p>');
    else {
      const top = el("div", "export-scope rig-top"), outer = el("div", "rig-outer"), rows = el("div", "export-rows hidden");
      outer.appendChild(rows);
      main.append(top, outer);
      exp.photo = Math.max(0, Math.min(ed.items.length - 1, exp.photo || 0));
      alignScreen(ed.session, ed.items, ed.st, outer, rows, top, alRender);
    }
    // Avisos embaixo do editor: marcas a distâncias desiguais e câmera não conectada (o que acontece ao salvar)
    if (gone.length) {
      const one = gone.length === 1;
      main.insertAdjacentHTML("beforeend", '<div class="al-warn" id="csAlignGone"><b>' + (one ? "1 camera of the rig is not connected: " : gone.length + " cameras of the rig are not connected: ") +
        gone.map((g) => "Camera " + alNum(g)).join(", ") + ".</b> If you save now " + (one ? "it gets" : "they get") + " no alignment, and the one " + (one ? "it" : "they") + " had is erased: " + (one ? "its" : "their") +
        " photos go into the next sessions without correction until you align again. To include " + (one ? "it" : "them") + ", plug " + (one ? "it" : "them") + " back, go back and fire again.</div>");
    }
    alFoot("", [["← Back", "btn-secondary", () => { al.step = 2; alRender(); }], ["Cancel", "btn-secondary", alCancel],
      [!gone.length ? "Save alignment" : gone.length === 1 ? "Save without it" : "Save without them", "btn-primary", alSave,
        { disabled: !alLive().some((p) => al.solved[p.camera]) || !!ed.ratioOpen, title: ed.ratioOpen ? "The cameras shot in different shapes. Choose an aspect ratio in New sessions first." : "" }]]);
    alFootWarn();
    if (ed.ready) alEditFootNote(ed);
  }
  function alSave() {
    const ed = al.edit && al.edit.ready && !al.edit.failed && al.edit.sig === alEditSig() ? al.edit : null;
    let hand = 0;
    // O ajuste feito na mão volta a ser a receita da câmera: tamanho sem o fator comum, giro, e o deslocamento
    // desfeito do giro e do tamanho, em frações da foto (o inverso de rigCompute)
    const recipe = (p) => {
      const n = al.solved[p.camera], d = al.data[p.camera];
      const a = ed && ed.st.align.byFile[p.file], s0 = ed && ed.stick[p.file];
      if (!a || !s0 || !alEditTouched(ed, p.file)) return n;
      hand += 1;
      const k0 = s0.scale / n.scale, rad = -a.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
      return { dx: (a.dx * cs - a.dy * sn) / a.scale / d.w, dy: (a.dx * sn + a.dy * cs) / a.scale / d.h, rot: a.rot, scale: a.scale / k0 };
    };
    const cameras = alLive().filter((p) => al.solved[p.camera]).map((p) => {
      const d = al.data[p.camera], n = recipe(p);
      return { camera: p.camera, order: p.order, width: d.w, height: d.h, marks: d.marks, dx: n.dx, dy: n.dy, rot: n.rot, scale: n.scale };
    });
    if (!cameras.length) return;
    const left = alGoneAll().map((g) => "Camera " + alNum(g));
    if (ed && ed.ratioOpen) return;
    const ratio = ed ? ed.st.crop.ratio : "asshot", orient = ed ? ed.st.crop.orient || "" : "";
    const shape = ratio === "asshot" ? "as shot" : orient === "v" ? RATIO_TURNED[ratio] || ratio : ratio;
    Promise.resolve(window.alignSave(JSON.stringify({ cameras, ratio, orient, res: ed && ed.st.crop.res === "low" ? "low" : "" }))).then((info) => {
      al.saved = info || null;
      alRenderEntry();
      alClose();
      const out = left;
      log("Cameras aligned (" + plural(cameras.length, "camera", "cameras") + (hand ? ", " + hand + " adjusted by hand" : "") + "). The alignment is saved with the project. New sessions: " + shape + "." + (out.length ? " Not connected, left without alignment: " + out.join(", ") + "." : ""), out.length ? "warn" : undefined);
    });
  }
  orderGallery.setActions([
    button("Move earlier", () => orderGallery.moveSelected(-1), { icon: "left" }),
    button("Move later", () => orderGallery.moveSelected(1), { icon: "right" }),
  ]);

  function openOrder() {
    order.open = true;
    ui.orderOverlay.classList.remove("hidden");
    takeOrderPhotos();
  }

  function takeOrderPhotos() {
    order.capturing = true;
    order.session = null;
    orderGallery.setItems([]);
    orderGallery.setHead("Taking a photo with each camera", "");
    orderGallery.message("Taking a photo with each camera");
    updateOrderButtons();
    window.takeOrderPhotos(intValue(ui.downloadWait, 1, 10));
  }

  function showOrderPhotos(list) {
    order.capturing = false;
    const session = (list || [])[0];
    order.session = session ? session.name : null;

    // Uma foto por câmera conectada, na ordem atual (JPEG quando houver RAW + JPEG)
    const items = placedCameras().filter((c) => c.connected).map((cam) => {
      const photos = session ? session.photos.filter((p) => p.camera === cam.name) : [];
      const pick = photos.find((p) => /\.jpe?g$/i.test(p.file)) || photos.find((p) => p.previewable) || photos[0];
      return {
        name: cam.name, session: order.session,
        file: pick ? pick.file : "", previewable: pick ? pick.previewable : false,
        title: shortModel(cam.model), subtitle: cam.name,
      };
    });
    orderGallery.setItems(items, 0);
    const missing = items.filter((i) => !i.file).length;
    orderGallery.setHead(plural(items.length, "camera", "cameras"),
      missing ? plural(missing, "camera", "cameras") + " did not send a photo" : "Drag a photo, or select it and use Move earlier / Move later");
    updateOrderButtons();
  }

  function closeOrder(save) {
    // Os passos de ordem da janela não valem fora dela
    history.undo = history.undo.filter((a) => !a.orderWindow);
    history.redo = history.redo.filter((a) => !a.orderWindow);
    if (save) {
      const names = orderGallery.items.map((i) => i.name);
      applyCameraOrder(names, "Camera order from photos");
      log("Camera order updated from photos", "ok");
    }
    order.open = false;
    order.capturing = false;
    ui.orderOverlay.classList.add("hidden");
    window.discardOrderPhotos();
    Object.keys(photoCache).filter((k) => k.startsWith("order/")).forEach((k) => delete photoCache[k]);
  }

  function updateOrderButtons() {
    ui.orderRetake.disabled = order.capturing;
    ui.orderSave.disabled = order.capturing || orderGallery.items.length < 1;
  }

  ui.orderBtn.addEventListener("click", openOrder);
  ui.orderRetake.addEventListener("click", takeOrderPhotos);
  ui.orderCancel.addEventListener("click", () => closeOrder(false));
  ui.orderSave.addEventListener("click", () => closeOrder(true));

  // =================== Teclado ===================
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || !ui.dialogOverlay.classList.contains("hidden")) return;
    const target = order.open ? orderGallery : currentSession ? sessionGallery : null;
    if (!target) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault(); stopPlay();
      if (target === sessionGallery) photoKeys = true;
      const d = e.key === "ArrowRight" ? 1 : -1;
      // Shift+← →: marca várias fotos (só na sessão aberta)
      if (e.shiftKey && target === sessionGallery && !editing.on) target.extendTo(target.index + d);
      else if (d > 0) target.next(); else target.prev();
    }
    // Espaço: toca ou pausa a sequência da sessão aberta, em tela cheia ou não (pedido do dono, 2026-11-27; num botão
    // ou numa lista com o foco, o próprio elemento responde; com uma janela aberta por cima, não toca por trás)
    // (nas telas de alinhamento, Align cameras e Align photos, o espaço nunca toca: decisão do dono, 2026-11-27 20h11)
    if (e.key === " " && !order.open && !al.open && !e.repeat && !["BUTTON", "SELECT", "TEXTAREA", "LABEL"].includes(e.target.tagName) &&
        (isFullscreen() || playTimer || !document.querySelector(".overlay:not(.hidden)"))) { e.preventDefault(); togglePlay(); }
    if (order.open) return;
    // Sessão: Esc sai da reordenação ou da tela cheia; F tela cheia; Delete apaga a foto
    if (e.key === "Escape") {
      if (editing.on) stopReorder(false);
      else if (isFullscreen()) setFullscreen(false);
    }
    // preventDefault: no Mac, uma tecla que a página não marca como usada faz o sistema dar o som de erro
    if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey && !editing.on) { e.preventDefault(); toggleFullscreen(); }
    if ((e.key === "Delete" || e.key === "Backspace") && !editing.on && (isFullscreen() || photoKeys)) { e.preventDefault(); deleteCurrentPhoto(); }
  });

  // Mac: letra solta fora de um campo de texto, que nenhum atalho usou, não faz o som de erro do sistema
  // (o espaço fica de fora: ele aperta botões e caixas de marcar)
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || e.key === " ") return;
    const t = e.target;
    if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
    e.preventDefault();
  });

  // =================== Salvar / sair ===================
  // "Save sessions" pergunta Photos ou Sequence. Depois, uma janela com todas as
  // sessões: cada uma tem a sua configuração (formato, ou formatos, velocidade,
  // loops...), que pode ser copiada para todas. As sessões não marcadas podem ser
  // apagadas, só depois que as marcadas forem salvas.
  const FPS_STEPS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 24, 30];
  const PHOTO_FORMATS = [["original", "Original"], ["jpg", "JPG"], ["png", "PNG"], ["webp", "WEBP"], ["tiff", "TIFF"], ["heic", "HEIC"]];
  const SEQ_FORMATS = ["mp4", "mov", "gif", "webp", "avif"];
  const SIZES = [[720, "720p"], [1080, "1080p"], [2160, "4K"]];
  const QUALITIES = [["standard", "Standard"], ["high", "High"], ["maximum", "Maximum"]];
  const LOSSY_PHOTOS = ["jpg", "webp", "heic"];  // PNG e TIFF são sempre sem perda
  // Lenticular (etapa 19): lâminas e saídas de fábrica (decisão do dono, 2026-10-30); "Other" = digitar
  const LENSES = [[40, "40 LPI"], [50, "50 LPI"], [60, "60 LPI"], [75, "75 LPI"], [100, "100 LPI"]];
  const LENSES_3D = [[20, "20 LPI"], [30, "30 LPI"], [40, "40 LPI"]];
  const PRINTERS = [[600, "600 dpi"], [720, "720 dpi"], [1200, "1200 dpi"], [1440, "1440 dpi"]];
  const PRINTER_HELP = "Use the printer's native resolution, not the maximum: Epson photo printers work at 720 or 1440 dpi; HP and Canon at 600 or 1200. For a print shop, ask them.";
  const CM_PER_IN = 2.54;
  function qualityLabel(q) { return QUALITIES.find((x) => x[0] === q)[1]; }
  // As três saídas de uma sessão (seções da janela de salvar); a chave de configuração de cada uma
  // (Sequence vem antes de Photos e é a aba que abre primeiro no passo 3; pedido do dono, 2026-11-27. As saídas
  // marcadas para exportar não mudam: Photos continua a marcada de início.)
  const OUTPUTS = [["sequence", "Sequence", "video or animated image"], ["photos", "Photos", "one file per camera"],
                   ["lenticular", "Lenticular", "interlaced TIFF for a lens sheet"]];
  const OUTPUT_KINDS = OUTPUTS.map(([k]) => k);
  const OUTPUT_KEYS = ["outputs", "photos", "seq", "lent", "naming"];
  const exp = { step: 1, mode: "photos", exitAfter: false, selected: new Set(), active: "", settings: {}, heic: { ok: true, reason: "" },
                timer: null, frame: 0, photo: 0, project: false,
                // "Same settings for all sessions", uma por saída (decisão do dono, 2026-11-04); o nome é sempre comum
                same: { photos: true, sequence: true, lenticular: true }, sameFraming: true };
  const OUTPUT_KEY_OF = { photos: "photos", sequence: "seq", lenticular: "lent" };
  function anyPerSession() { return OUTPUT_KINDS.some((k) => !exp.same[k]); }
  // O que se compara entre as sessões em cada passo: o Framing (passo 1) ou as saídas (passo 2; uma saída ou todas)
  function stepConfig(name, step, kind) {
    const st = settingsFor(name);
    if (step === 1) { const s = sessions.find((x) => x.name === name); if (s) cropLoad(s, st); return s ? cropCompareText(s, st) : cropText(st); }
    const kinds = kind ? [kind] : OUTPUT_KINDS;
    return JSON.stringify(kinds.map((k) => [!!st.outputs[k], st[OUTPUT_KEY_OF[k]]]));
  }
  // "Different": as sessões marcadas que fogem da configuração mais comum (empate: a da primeira da lista). Não depende
  // de qual sessão está aberta, então a etiqueta não muda de lugar ao clicar nas sessões.
  function differentSessions(step, kind) {
    const chosen = chosenSessions(); if (!step || chosen.length < 2) return new Set();
    const keys = chosen.map((o) => stepConfig(o.name, step, kind)), count = {};
    keys.forEach((k) => { count[k] = (count[k] || 0) + 1; });
    let common = keys[0]; keys.forEach((k) => { if (count[k] > count[common]) common = k; });
    return new Set(chosen.filter((o, i) => keys[i] !== common).map((o) => o.name));
  }
  // Explicação da etiqueta "Different" (pedido do dono, 2026-11-06): o que esta sessão tem de diferente da
  // configuração mais comum das sessões marcadas
  function placeText(x, y) {
    const h = x < 0.34 ? "left" : x > 0.66 ? "right" : "", v = y < 0.34 ? "top" : y > 0.66 ? "bottom" : "";
    return h || v ? [v, h].filter(Boolean).join(" ") : "centred";
  }
  function framingText(cfg) {
    const [key, x, y] = String(cfg).split("|"), [ratio, orient] = key.split("/");
    return ratio === "asshot" ? "As shot" : (orient === "v" ? RATIO_TURNED[ratio] || ratio : ratio) + (orient === "h" ? " horizontal" : "") + ", " + placeText(+x, +y);
  }
  function differenceText(name, step) {
    const chosen = chosenSessions();
    if (chosen.length < 2) return "";
    const common = (kind) => {
      const keys = chosen.map((o) => stepConfig(o.name, step, kind)), count = {};
      keys.forEach((k) => { count[k] = (count[k] || 0) + 1; });
      let c = keys[0]; keys.forEach((k) => { if (count[k] > count[c]) c = k; });
      return c;
    };
    if (step === 1) {
      const mine = stepConfig(name, 1), most = common();
      return "Its framing is " + framingText(mine) + "; most of the ticked sessions use " + framingText(most) +
        ". Tick \u201cSame framing for all ticked sessions\u201d to give all of them the same framing.";
    }
    const kinds = OUTPUT_KINDS.filter((k) => stepConfig(name, step, k) !== common(k));
    const names = kinds.map((k) => (OUTPUTS.find(([id]) => id === k) || [k, k])[1]);
    return names.length ? "Its " + names.join(" and ") + " settings are not the same as in most of the ticked sessions." : "";
  }
  // Estado da caixa "Same … for all sessions" (o mesmo nos dois passos): marcada = iguais e ligadas (mudar uma muda
  // todas); traço = algumas diferentes; vazia = iguais, mas cada uma pode mudar sozinha
  function sameState(linked, step, kind) {
    const differs = differentSessions(step, kind).size > 0;
    return differs ? "mixed" : linked ? "on" : "off";
  }

  // Configuração da sessão aberta igual nas outras (saídas ligadas, as três configurações e o nome)
  // As duas sessões têm a mesma configuração numa saída (framing: proporção, posição e Same size)
  function sameKind(a, b, kind) {
    const x = settingsFor(a), y = settingsFor(b);
    const keys = kind === "framing" ? ["crop"] : kind === "photos" ? ["photos"] : kind === "sequence" ? ["seq"] : ["lent"];
    const pick = (st) => keys.map((k) => { const v = Object.assign({}, st[k]); delete v.loaded; return v; });
    return JSON.stringify(pick(x)) === JSON.stringify(pick(y)) && (kind === "framing" || !!x.outputs[kind] === !!y.outputs[kind]);
  }
  function sameAsActive(name) {
    const a = settingsFor(exp.active), o = settingsFor(name);
    return OUTPUT_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(o[k]));
  }
  // "Same settings for all sessions" ligado: o que muda na sessão aberta vale para todas
  function syncAll() {
    if (!exp.active) return;
    const st = settingsFor(exp.active);
    sessions.forEach((o) => {
      if (o.name === exp.active) return;
      const t = settingsFor(o.name);
      // Cada saída com "Same settings for all sessions" ligado é copiada (configurações e a caixa da aba); o nome sempre
      OUTPUT_KINDS.forEach((k) => { if (!exp.same[k]) return; t[OUTPUT_KEY_OF[k]] = JSON.parse(JSON.stringify(st[OUTPUT_KEY_OF[k]])); t.outputs[k] = st.outputs[k]; });
      t.naming = JSON.parse(JSON.stringify(st.naming));
    });
  }

  // Últimas configurações usadas (gravadas pelo programa em settings.txt): valem como padrão
  // da próxima vez, nesta e nas próximas aberturas do app
  let exportPrefs = null;
  function defaultSettings() {
    const base = { naming: { kind: "date", text: "", date: true, position: "after" },
                   outputs: { photos: true, sequence: false, lenticular: false },
                   // original: copiar como a câmera salvou; convert + format: uma cópia convertida (os dois podem)
                   // sameSize sempre ligado (decisão do dono, 2026-11-03): um recorte para a sessão inteira, todas as fotos no mesmo tamanho
                   photos: { original: true, convert: false, format: "jpg", quality: "high", sameSize: true },
                   // Parte 4 da Proporção: um recorte por sessão (Converted e Sequence; Lenticular usa só a posição)
                   crop: { ratio: "asshot", orient: "", res: "high", x: 0.5, y: 0.5, loaded: false },
                   // Pedaço 2 do Framing: alinhamento por foto (arquivo → { dx, dy, scale, rot }), em session.json
                   align: { byFile: {}, loaded: false },
                   seq: { formats: ["mp4"], fps: 6, loops: 3, reverse: true, height: 1080, alsoPhotos: true, quality: "high" },
                   // lpi: lâmina; pitch: medido na folha de teste (0 = usar o nominal); dpi: impressora;
                   // tamanho em cm (unit "cm"|"in" só muda a exibição); effect "flip" (animação) | "3d"
                   lent: { lpi: 60, pitch: 0, dpi: 720, widthCm: 15, heightCm: 10, unit: "cm", effect: "flip", reverse: false,
                           // marcas (entrega 2, decisão do dono em 2026-10-30): corte e alinhamento ligados, sangria 3 mm
                           cropMarks: true, alignMarks: true, bleedMm: 3, placement: "fill" } };
    const p = exportPrefs && exportPrefs.settings;
    if (p) ["naming", "outputs", "photos", "seq", "lent"].forEach((k) => { if (p[k] && typeof p[k] === "object") Object.assign(base[k], JSON.parse(JSON.stringify(p[k]))); });
    // Preferências de antes da 2.14 (um modo só): o modo vira a saída ligada; Sequence com
    // "Also save the photos" liga Photos (Original) também
    if (p && !p.outputs && exportPrefs.mode) {
      const m = exportPrefs.mode;
      base.outputs = { photos: m === "photos" || (m === "sequence" && p.seq && p.seq.alsoPhotos !== false), sequence: m === "sequence", lenticular: m === "lenticular" };
      if (m === "sequence" && base.outputs.photos) base.photos.format = "original";
    }
    delete base.seq.alsoPhotos;
    // Fotos de antes da 2.14 (um formato só, "original" ou outro)
    const oldPhotos = p && (!p.photos || p.photos.original === undefined);
    if (oldPhotos && (p.photos || base.photos.format === "original")) {
      const f = base.photos.format;
      base.photos.original = f === "original";
      base.photos.convert = f !== "original";
    }
    if (base.photos.format === "original") base.photos.format = "jpg";
    return base;
  }
  let exportPrefsTimer = null;
  function rememberExportPrefs() {
    if (!exp.active || typeof window.savePref !== "function") return;
    exportPrefs = { mode: exp.mode, same: exp.same, sameFraming: exp.sameFraming, collapsed: exp.collapsed || {}, previewHidden: !!exp.previewHidden, settings: JSON.parse(JSON.stringify(settingsFor(exp.active))) };
    clearTimeout(exportPrefsTimer);
    exportPrefsTimer = setTimeout(() => window.savePref("export", JSON.stringify(exportPrefs)), 300);
  }
  // Seleção das sessões no Export, guardada por projeto (decisão do dono, 2026-11-11): ficam
  // gravadas as DESMARCADAS, então sessão nova entra marcada. Vale também ao fechar o Stillpoint.
  let exportOff = {};
  function selectionKey() { return (project && project.open && project.folder) || "-"; }
  function rememberSelection() {
    if (exp.project || typeof window.savePref !== "function") return;
    const off = exportable().filter((x) => !exp.selected.has(x.name)).map((x) => x.name);
    const key = selectionKey();
    delete exportOff[key];
    if (off.length) exportOff[key] = off;
    const keys = Object.keys(exportOff);
    keys.slice(0, Math.max(0, keys.length - 30)).forEach((k) => delete exportOff[k]);
    window.savePref("exportOff", JSON.stringify(exportOff));
  }
  const startPrefs = { splash: true };  // abertura (logo + chuva de código) ao abrir o app
  function loadPrefs(info) {
    const prefs = (info && info.prefs) || {};
    try { exportPrefs = prefs.export ? JSON.parse(prefs.export) : null; } catch (e) { exportPrefs = null; }
    try { exportOff = prefs.exportOff ? JSON.parse(prefs.exportOff) : {}; } catch (e) { exportOff = {}; }
    if (!exportOff || typeof exportOff !== "object" || Array.isArray(exportOff)) exportOff = {};
    if (exportPrefs && exportPrefs.same && typeof exportPrefs.same === "object") exp.same = Object.assign({ photos: true, sequence: true, lenticular: true }, exportPrefs.same);
    else if (exportPrefs && typeof exportPrefs.sameForAll === "boolean") exp.same = { photos: exportPrefs.sameForAll, sequence: exportPrefs.sameForAll, lenticular: exportPrefs.sameForAll };
    if (exportPrefs && typeof exportPrefs.sameFraming === "boolean") exp.sameFraming = exportPrefs.sameFraming;
    pitchAsk = prefs.pitchAsk !== "off";
    startPrefs.splash = prefs.splash !== "off";
    lentBand = prefs.lentBand === "white" ? "white" : "black";
  }
  let lentBand = "black";  // Lenticular, Placement Fit: cor da faixa (ajuste geral do app; decisão do dono, 2026-11-03)
  function settingsFor(name) {
    if (!exp.settings[name]) exp.settings[name] = defaultSettings();
    return exp.settings[name];
  }
  // Mesma conta do app (Export::CycleOrder): 1..n e, com reverse, volta até 2
  function cycleOrder(n, reverse) {
    const order = [];
    for (let i = 0; i < n; i++) order.push(i);
    if (reverse) for (let i = n - 2; i >= 1; i--) order.push(i);
    return order;
  }
  // Data e hora da sessão como fica no nome da pasta: "2026-10-14 16.31.00"
  function dateName(session) {
    const m = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(session);
    return m ? m[1] + " " + m[2] + "." + m[3] + "." + m[4] : session;
  }
  function cleanName(text) { return text.replace(/[\/\\:*?"<>|\x00-\x1f]/g, "-").trim().replace(/[ .]+$/, ""); }
  // Nome previsto da pasta (os números finais dependem da pasta escolhida)
  function folderName(session) {
    const n = settingsFor(session.name).naming;
    const text = cleanName(n.text || "");
    if (n.kind === "number") return "01, 02…";
    if (n.kind === "custom" && text) {
      if (n.date) return n.position === "before" ? dateName(session.name) + " " + text : text + " " + dateName(session.name);
      const same = sessions.filter((o) => exp.selected.has(o.name) && settingsFor(o.name).naming.kind === "custom" &&
        !settingsFor(o.name).naming.date && cleanName(settingsFor(o.name).naming.text || "") === text).length;
      return same > 1 ? text + " 01, 02…" : text;
    }
    return dateName(session.name);
  }
  function seconds(v) { return (Math.round(v * 10) / 10).toFixed(1) + " s"; }
  function seqTotal(session, s) {
    const cycle = cycleOrder(sessionItems(session).length, s.reverse).length;
    return { cycle: cycle, frames: cycle * s.loops, seconds: cycle * s.loops / s.fps };
  }
  // Texto com "⚠" → o mesmo texto com o ícone de alerta amarelo no lugar
  function setWarnText(node, text) {
    node.textContent = "";
    String(text).split("⚠").forEach((part, i) => {
      if (i > 0) { const w = el("span", "warn-icon"); w.innerHTML = icon("alert", 14); w.title = "Check the lenticular settings: the printer cannot separate the photos well"; node.appendChild(w); }
      if (part) node.appendChild(document.createTextNode(part));
    });
  }
  function summaryText(session) {
    return folderName(session) + " · " + settingsText(session);
  }
  // Lista de sessões: as saídas ligadas, curtas ("Original + MP4 + Lenticular 60/720")
  function settingsText(session) {
    const st = settingsFor(session.name);
    const parts = [];
    if (st.outputs.photos) parts.push(photosText(st.photos) || "no photos");
    if (st.outputs.sequence) parts.push(st.seq.formats.length ? st.seq.formats.map((f) => f.toUpperCase()).join(" · ") : "no sequence format");
    if (st.outputs.lenticular) {
      const l = st.lent, plan = lentPlan(l, sessionItems(session).filter((i) => i.previewable).length);
      parts.push("Lenticular " + lentPitch(l) + "/" + l.dpi + (plan.warn ? " ⚠" : ""));
    }
    return parts.length ? "→ " + parts.join(" + ") : "Nothing to export";
  }
  // "Originals + JPG", "Originals", "JPG" ("" = nada escolhido)
  function photosText(p) {
    return [p.original ? "Originals" : "", p.convert ? PHOTO_FORMATS.find((f) => f[0] === p.format)[1] : ""].filter(Boolean).join(" + ");
  }
  // Cabeçalho de cada seção: o resumo daquela saída
  function outputText(session, kind) {
    const st = settingsFor(session.name);
    if (kind === "framing") {
      const info = ratioInfoCached(session.name);
      const r = ratioShown(session.name, st);
      return r + (info && info.mixed && r === "As shot" ? " ⚠ mixed ratios" : "");
    }
    if (kind === "photos") {
      const p = st.photos;
      if (!p.original && !p.convert) return "Choose originals or a format";
      return photosText(p) + (p.convert && LOSSY_PHOTOS.includes(p.format) ? " · " + qualityLabel(p.quality) : "");
    }
    if (kind === "lenticular") {
      const l = st.lent, plan = lentPlan(l, sessionItems(session).filter((i) => i.previewable).length);
      return lentPitch(l) + " LPI · " + l.dpi + " dpi · " + lentSizeText(l) + " · " + (l.effect === "3d" ? "3D" : "Animation") + (plan.warn ? " ⚠" : "");
    }
    const s = st.seq;
    if (!s.formats.length) return "No format chosen";
    return s.formats.map((f) => f.toUpperCase()).join(" · ") + " · " + s.fps + " fps · " + plural(s.loops, "loop", "loops") + " · " + seconds(seqTotal(session, s).seconds);
  }

  // Save sessions abre direto a janela com as três saídas (a escolha de modo saiu na 2.14)
  function startSave(exitAfter) {
    if (!sessions.length) return;
    exp.exitAfter = exitAfter;
    openExport();
  }

  function openExport(projectNames) {
    if (exportPrefs && (OUTPUT_KINDS.includes(exportPrefs.mode) || exportPrefs.mode === "framing")) exp.mode = exportPrefs.mode;
    if (exportPrefs && exportPrefs.collapsed) exp.collapsed = Object.assign({}, exportPrefs.collapsed);
    exp.previewHidden = false;  // a prévia abre sempre visível; "Hide preview" vale até fechar a janela (decisão do dono, 2026-11-03)
    exp.aligning = false; exp.aligningShown = false;
    exp.theater = false;  // reabrir o Export nunca volta em modo teatro (decisão do dono, 2026-11-04)
    // A prévia do Framing já abre tocando (pedido do dono, 2026-11-27) e fora do teatro. (stillpointQuietPreview: os
    // testes automáticos abrem com a prévia parada, para conferirem a foto que está na tela.)
    exp.framingPlaying = !window.stillpointQuietPreview; exp.framingTheater = false; exp.framingDir = 1;
    exp.step = 1;         // reabrir o Export volta sempre ao passo 1 · Sessions (decisão do dono, 2026-11-04)
    exp.project = Array.isArray(projectNames);
    const all = exportable();
    // Salvando para fechar: só as que ainda não foram salvas (as já salvas ficam marcadas fora)
    const unsaved = all.filter((s) => !s.saved);
    // Seleção: a do Project (vinda da janela Project), a que a pessoa deixou da última vez
    // (só as sessões que ainda existem) ou todas
    // (gravada por projeto: as desmarcadas ficam de fora, sessão nova entra marcada) ou todas
    const off = new Set(exp.project ? [] : exportOff[selectionKey()] || []);
    const kept = off.size ? all.filter((s) => !off.has(s.name)).map((s) => s.name) : [];
    exp.selected = new Set(exp.project ? projectNames : kept.length ? kept : (exp.exitAfter && unsaved.length ? unsaved : all).map((s) => s.name));
    Object.keys(exp.settings).forEach((k) => { if (!all.some((s) => s.name === k)) delete exp.settings[k]; });
    if (!all.some((s) => s.name === exp.active)) exp.active = (currentSession && all.some((s) => s.name === currentSession.name) && currentSession.name) || all[0].name;
    // "Keep the originals" vem sempre marcada ao abrir (decisão do dono, 2026-11-06)
    Object.values(exp.settings).forEach((st) => { if (st && st.photos) st.photos.original = true; });
    exp.photo = 0;
    // Reaberto com uma sessão marcada no Lightroom Classic: direto no passo 2 · Edit, nela (decisão do dono, 2026-11-07)
    const lrOpen = all.filter((s) => exp.selected.has(s.name) && inLightroom(s.name));
    if (lrOpen.length) { exp.step = 2; if (!lrOpen.some((s) => s.name === exp.active)) exp.active = lrOpen[0].name; }
    exp.editTheater = false; editPlay.playing = true; editPlay.dir = 1;  // o Edit abre tocando, fora do modo teatro
    // Já diferentes ao abrir: a caixa vem com o traço e nada é igualado sozinho
    if (exp.sameFraming && differentSessions(1).size) exp.sameFraming = false;
    OUTPUT_KINDS.forEach((k) => { if (exp.same[k] && differentSessions(2, k).size) exp.same[k] = false; });
    exp.dest = null;  // outra pasta escolhida vale só para uma vez
    expSnap = null;
    if (typeof window.exportDestination === "function")
      Promise.resolve(window.exportDestination()).then((d) => {
        if (!d) return;
        exp.destDefault = d.folder; exp.destProject = !!d.project;
        if (!$("exportOverlay").classList.contains("hidden")) { renderExportSettings(); if (renderExportSettings.restoreScroll) renderExportSettings.restoreScroll(); }
      });
    Promise.resolve(window.exportFormats && window.exportFormats()).then((f) => {
      if (f) exp.heic = { ok: f.heic, reason: f.heicReason || "" };
      renderExport();
    });
    renderExport();
    $("exportOverlay").classList.remove("hidden");
  }

  // O editor do Align photos está na tela? No Export (Align photos) ou no passo 3 do Align cameras
  function rigEditOn() { return typeof al !== "undefined" && al.open && al.step === 3 && !!al.edit && al.edit.ready && $("dialogOverlay").classList.contains("hidden"); }
  function alignEditOn() { return (exp.aligning && !$("exportOverlay").classList.contains("hidden")) || rigEditOn(); }
  // ← → no Save sessions: trocam a foto da prévia (Photos) e a do Tilt (Lenticular)
  document.addEventListener("keydown", (e) => {
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!arrows[e.key] || selectMenu || openMenu) return;
    if (!rigEditOn() && ($("exportOverlay").classList.contains("hidden") || tabScope() !== $("exportOverlay"))) return;
    const t = e.target;
    if (t && (t.tagName === "TEXTAREA" || t.tagName === "SELECT" || (t.tagName === "INPUT" && !["checkbox", "radio", "button"].includes(t.type)))) return;
    // Tela de alinhamento: ⌘ + setas movem a foto 1 px (⇧ 10); ↑ ↓ sozinhas trocam de sessão
    if (exp.keyMove && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopImmediatePropagation(); exp.keyMove(arrows[e.key][0], arrows[e.key][1], e.shiftKey); return; }
    if (exp.aligning && (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey) {
      const items = [...$("exportList").children];
      const i = items.findIndex((li) => li.dataset.name === exp.active);
      const n = items[i + (e.key === "ArrowDown" ? 1 : -1)];
      e.preventDefault(); e.stopImmediatePropagation();
      if (n) { const inList = document.activeElement && document.activeElement.closest("#exportList"); n.click(); if (inList) { const again = [...$("exportList").children].find((li) => li.dataset.name === exp.active); if (again) again.focus(); } }
      return;
    }
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || !exp.keyNav) return;
    e.preventDefault(); e.stopImmediatePropagation();
    exp.keyNav(e.key === "ArrowRight" ? 1 : -1);
  }, true);
  // Espaço segurado na tela "Align photos": arrastar desloca a vista (como no Photoshop/Lightroom)
  {
    const isText = (t) => t && (t.tagName === "TEXTAREA" || t.tagName === "SELECT" || (t.tagName === "INPUT" && !["checkbox", "radio", "button", "range"].includes(t.type)));
    // Mac: uma tecla apertada esconde o cursor até o mouse se mexer (é do sistema, pensado para quem digita texto);
    // nos atalhos desta tela o programa pede o cursor de volta na hora
    // (o sistema esconde o cursor DEPOIS de a página receber a tecla: por isso o pedido é repetido logo em seguida)
    const showCursor = () => { if (typeof window.cursorShow !== "function") return; window.cursorShow(); [30, 90, 200].forEach((ms) => setTimeout(() => window.cursorShow(), ms)); };
    const setSpace = (on) => {
      exp.spaceDown = on; const o = $("exportSettings"); if (o) o.classList.toggle("space-pan", on); if (on && exp.alignQuiet) exp.alignQuiet();
      $("csAlignMain").classList.toggle("space-pan", on && rigEditOn());
      // Mac: com a tecla segurada, cada repetição dela escondia o cursor até o mouse se mexer (o cursor piscava
      // durante o arrasto); o programa passa a engolir as repetições do espaço enquanto ele está segurado
      if (typeof window.spaceHold === "function") window.spaceHold(on ? "1" : "0");
      if (on) showCursor();
    };
    // Ctrl de verdade apertado (o gesto de pinça do trackpad chega como roda + Ctrl sem a tecla) e Alt (cursor do zoom)
    document.addEventListener("keydown", (e) => { if (e.key === "Control") exp.ctrlDown = true; if (e.key === "Alt" && exp.alignAlt) { exp.alignAlt(true); if (alignEditOn()) showCursor(); } }, true);
    document.addEventListener("keyup", (e) => { if (e.key === "Control") exp.ctrlDown = false; if (e.key === "Alt" && exp.alignAlt) exp.alignAlt(false); }, true);
    window.addEventListener("blur", () => { exp.ctrlDown = false; if (exp.alignAlt) exp.alignAlt(false); });
    document.addEventListener("keydown", (e) => {
      if (e.key !== " " || !alignEditOn() || isText(e.target)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!exp.spaceDown) setSpace(true);
    }, true);
    document.addEventListener("keyup", (e) => {
      if (e.key !== " " || !exp.spaceDown) return;
      e.preventDefault(); e.stopImmediatePropagation();
      setSpace(false);
    }, true);
    window.addEventListener("blur", () => { if (exp.spaceDown) setSpace(false); });
    // Uma letra sozinha escolhe a ferramenta da barra (V M R S H Z)
    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.key.length !== 1 || !alignEditOn() || !exp.alignToolKey || isText(e.target)) return;
      if (!$("dialogOverlay").classList.contains("hidden")) return;
      if (exp.alignToolKey(e.key.toLowerCase())) { e.preventDefault(); e.stopImmediatePropagation(); showCursor(); }
    }, true);
    // ⌘0 (Ctrl+0 no Windows): a vista volta ao centro e a 100%
    document.addEventListener("keydown", (e) => {
      if (e.key !== "0" || !(e.metaKey || e.ctrlKey) || !alignEditOn() || isText(e.target)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (exp.alignView) Object.assign(exp.alignView, { zoom: 1, px: 0, py: 0 });
      if (exp.alignLayout) exp.alignLayout();
    }, true);
  }
  // Sair do Export sessions (Cancel, Esc ou clique fora): pergunta antes, avisando que nada se perde
  function askCloseExport() {
    dialog("Leave Export sessions?",
      "Nothing is exported. Your choices are kept: the outputs, the framing and the photo alignment will be here when you open Export sessions again.",
      [{ label: "Stay" }, { label: "Leave", primary: true, onClick: closeExport }]);
  }
  function closeExport() {
    stopPreview();
    $("exportOverlay").classList.add("hidden");
    exp.project = false;
    photoHurry(currentSession && currentSession.name);
    // As mudanças da janela só valem com ela aberta: saem do desfazer ao fechar
    history.undo = history.undo.filter((a) => !a.exportWin);
    history.redo = history.redo.filter((a) => !a.exportWin);
  }
  // Desfazer no Save sessions: cada mudança (saídas, formatos, nome, seleção, pasta) vira um passo
  let expSnap = null;
  function expSnapshot() {
    // Recorte e alinhamento carregados da sessão antes da foto (senão o primeiro passo desfaria para os padrões), e
    // o alinhamento só com as fotos ajustadas (uma entrada vazia não é uma mudança)
    exportable().forEach((x) => { const st = settingsFor(x.name); cropLoad(x, st); alignLoad(x, st); });
    return JSON.stringify({ s: exportable().map((x) => [x.name, settingsFor(x.name)]), same: exp.same, sameFraming: exp.sameFraming,
      sel: [...exp.selected].sort(), dest: exp.dest || null },
      // ("host" é só a lembrança do último texto que o app mandou: não é uma escolha da pessoa e não entra na foto,
      // senão virava um passo do ⌘Z que não muda nada; teste do dono, 2026-11-11)
      (key, v) => (key === "host" || key === "rigBusy" ? undefined : key === "byFile" && v ? Object.fromEntries(Object.entries(v).filter(([, al]) => !alignBlank(al))) : v));
  }
  function expTrack() {
    if ($("exportOverlay").classList.contains("hidden")) return;
    const now = expSnapshot();
    if (expSnap !== null && now !== expSnap) {
      const before = expSnap;
      // Regra do ⌘Z (decisão do dono, 2026-11-04): desfazer e refazer levam até onde a mudança aconteceu (passo,
      // sessão, aba, foto, "Align photos") antes de aplicar, e o aviso diz o quê e onde. Navegar não é um passo.
      const where = expWhere();
      const go = (snap) => { if ($("exportOverlay").classList.contains("hidden")) return false; Object.assign(exp, where); return expApply(snap); };
      recordAction({ label: expWhereText(where), exportWin: true, where, after: now, undo: () => go(before), redo: () => go(now) });
    }
    expSnap = now;
  }
  function expWhere() { return { step: exp.step, active: exp.active, mode: exp.mode, photo: exp.photo || 0, aligning: exp.step === 1 && !!exp.aligning }; }
  function expWhereText(w) {
    const date = sessionLabel(w.active || "").date;
    const place = w.step === 1 ? (w.aligning ? "Align photos" : "Framing") : w.step === 2 ? "Edit" : w.step === 3 ? "Outputs › " + ((OUTPUTS.find(([k]) => k === w.mode) || [, "Photos"])[1]) : "Review";
    return place + (w.step === 4 || !date ? "" : " · " + date);
  }
  function expApply(snap) {
    if ($("exportOverlay").classList.contains("hidden")) return false;
    const o = JSON.parse(snap);
    o.s.forEach(([name, st]) => {
      const prev = exp.settings[name];
      exp.settings[name] = st;
      // O recorte e o alinhamento moram também em session.json: desfazer/refazer grava lá
      const session = sessions.find((x) => x.name === name);
      if (!session) return;
      // (Framing travado: o recorte e o alinhamento da sessão não são regravados por um passo antigo; o alinhamento
      // é lido de novo do app)
      if (framingLocked(session)) { if (st.align) st.align.loaded = false; return; }
      // Grava quando difere do que a sessão tem OU do que a janela tinha antes deste passo (a lista de sessões pode
      // estar com um texto antigo: sem isto o desfazer mudava a tela e não o session.json; teste do dono, 2026-11-11)
      const changed = (text, get) => { try { return !!(prev && get(prev) !== text); } catch (e) { return true; } };
      if (st.align) { const text = alignText(st); if (text !== (session.align || "") || changed(text, (p) => (p.align && p.align.loaded ? alignText(p) : text))) alignSave(session, st); }
      if (st.align && st.align.mode) rigModeSave(session, st, st.align.mode);
      if (st.crop) { const text = cropText(st); if (text !== (session.crop || "") || changed(text, (p) => (p.crop && p.crop.loaded ? cropText(p) : text))) cropSave(session, st); }
    });
    exp.same = o.same; exp.sameFraming = o.sameFraming !== false; exp.selected = new Set(o.sel); rememberSelection(); exp.dest = o.dest;
    expSnap = snap;
    renderExport();
  }

  // ---- Quatro passos (três: decisão do dono, 2026-11-04; o Edit entrou no protótipo A "Editar dentro do Export",
  // 2026-11-07) ----
  // 1 Sessions: quais sessões e o Framing de cada uma; 2 Edit: editar no Lightroom Classic (com o recorte do passo 1);
  // 3 Outputs: o que sai; 4 Review: conferir, nome e pasta.
  const EXPORT_STEPS = [[1, "Sessions"], [2, "Edit"], [3, "Outputs"], [4, "Review"]];
  const EXPORT_SUBS = {
    1: "Tick the sessions to export and set the framing of each one: the aspect ratio, where the crop sits, and the photo alignment.",
    2: "Edit the photos in Lightroom Classic or in Photoshop, already cut to the framing from step 1. Sessions you do not edit go out as they are.",
    3: "Tick what each session should become: photos, a sequence, a lenticular print, or several.",
    4: "Check what will be exported, name the folders and choose where they go.",
  };
  // O que se compara entre as sessões ("Different", "Same … for all"): 1 = o Framing (passo 1), 2 = as saídas
  // (passo 3, Outputs); 0 = nada (passos Edit e Review)
  function cmpStep() { return exp.step === 1 ? 1 : exp.step === 3 ? 2 : 0; }
  function chosenSessions() { return exportable().filter((s) => exp.selected.has(s.name)); }
  // O que impede avançar de cada passo ("" = pode)
  function exportStepProblem(step) {
    const chosen = chosenSessions();
    if (step >= 1 && !chosen.length) return "Tick at least one session";
    // Enquanto uma sessão marcada está no Lightroom Classic, não passa do Edit (pedido do dono, 2026-11-07)
    if (step >= 2) {
      const live = chosen.filter((s) => inLightroom(s.name));
      if (live.length) return (live.length === 1 ? sessionTitle(live[0]) + " is" : plural(live.length, "session is", "sessions are")) +
        " still in Lightroom Classic: finish there (Export to Stillpoint or Cancel editing) or click Done editing to go on";
    }
    if (step >= 3) {
      const sts = chosen.map((s) => settingsFor(s.name));
      if (sts.some((st) => !OUTPUT_KINDS.some((k) => st.outputs[k]))) return "Tick at least one output for each selected session";
      if (sts.some((st) => st.outputs.photos && !st.photos.original && !st.photos.convert)) return "Photos: choose the originals, a format, or both";
      if (sts.some((st) => st.outputs.lenticular && !lentValid(st.lent))) return "Check the lens, printer and size values";
      if (sts.some((st) => st.outputs.sequence && !st.seq.formats.length)) return "Choose at least one sequence format for each selected session";
    }
    return "";
  }
  function goExportStep(step) {
    if (step === exp.step) return;
    if (step > exp.step && exportStepProblem(step - 1)) return;  // para a frente só com o passo atual pronto
    exp.step = step;
    exp.aligning = false;
    exp.editTheater = false;  // o modo teatro do Edit vale só enquanto se está nele
    if (step === 3 && !OUTPUT_KINDS.includes(exp.mode)) exp.mode = "sequence";
    if ((step === 2 || step === 3) && !exp.selected.has(exp.active)) { const first = chosenSessions()[0]; if (first) exp.active = first.name; }
    renderExport();
  }
  function renderExportSteps() {
    const box = $("exportSteps");
    box.innerHTML = "";
    EXPORT_STEPS.forEach(([n, name], i) => {
      if (i) box.appendChild(el("span", "export-step-sep", "—"));
      const done = n < exp.step;
      const b = el("button", "export-step" + (n === exp.step ? " on" : done ? " done" : ""), n + " " + name + (done ? " ✓" : ""));
      b.type = "button"; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", n === exp.step ? "true" : "false");
      // Caminho B (decisão do dono, 2026-11-04): os passos de trás voltam com um clique; os da frente são só
      // indicação (avança-se pelo botão verde do rodapé, que confere o passo aberto)
      const ahead = n > exp.step;
      b.disabled = ahead;
      if (ahead) { b.classList.add("ahead"); b.title = "Continue with the green button below"; }
      b.addEventListener("click", () => { if (n < exp.step) goExportStep(n); });
      box.appendChild(b);
    });
  }

  function renderExport() {
    // Reaberto sem nenhuma sessão marcada: volta ao passo 1; no passo 2 a sessão aberta é uma das marcadas
    if (exp.step > 1 && exportStepProblem(1)) exp.step = 1;
    if ((exp.step === 2 || exp.step === 3) && !exp.selected.has(exp.active)) { const f = chosenSessions()[0]; if (f) exp.active = f.name; }
    photoHurry(exp.active);  // (antes dos pedidos da lista: a sessão aberta primeiro)
    $("exportTitle").textContent = "Export sessions";
    $("exportSub").textContent = EXPORT_SUBS[exp.step];
    renderExportSteps();
    const body = document.querySelector(".export-body");
    // step-2: lista sem as caixas (só as marcadas: Edit e Outputs); step-3: sem a lista (Review)
    if (body) { body.classList.toggle("step-2", exp.step === 2 || exp.step === 3); body.classList.toggle("step-3", exp.step === 4); }
    renderExportList();
    renderExportSettings();
    if (renderExportSettings.restoreScroll) renderExportSettings.restoreScroll();  // já com o conteúdo montado
    updateExportCount();
    // WebKit (Mac) às vezes desenha a fileira de miniaturas com o tamanho errado até a janela
    // mudar de tamanho: um "esconde e mostra" no quadro seguinte obriga a medir de novo
    requestAnimationFrame(() => {
      const strip = document.querySelector(".export-strip");
      if (!strip) return;
      strip.style.display = "none"; void strip.offsetHeight; strip.style.display = "";
    });
  }

  // Sessões que a janela de salvar mostra: todas, ou só as do Project (Export… da janela Project)
  function exportable() { return exp.project ? sessions.filter((s) => s.inProject) : sessions; }
  // Teclado: o Tab para numa sessão só; ↑ ↓ trocam de sessão (e mostram as opções dela, como o clique)
  const exportRoving = makeRoving({ root: () => $("exportList"), rows: (r) => [...r.querySelectorAll("li.export-item")],
    controls: (row) => (exp.step === 2 || exp.step === 3 ? [row] : [row.querySelector("input")]), id: (row) => row.dataset.name,  // passo 2: sem caixa, a linha é o controle
    onMove: (name, i) => {
      if (exp.active === name) return;
      if (exp.aligning) { const s = sessions.find((x) => x.name === name), tst = s && settingsFor(name); if (s && needsRatio(s, tst)) { askRatioForAlign(s, tst, renderExport); return; } }
      exp.active = name; exp.photo = 0; renderExportList(); renderExportSettings(); exportRoving.focusAt(name, i); } });
  function renderExportList() {
    const list = $("exportList");
    const focusWas = exportRoving.where(document.activeElement);
    list.innerHTML = "";
    const diffNow = differentSessions(cmpStep());  // etiqueta "Different" (pela configuração mais comum)
    // Passos 2 e 3 (Edit e Outputs): só as sessões marcadas no passo 1
    exportable().filter((s) => (exp.step !== 2 && exp.step !== 3) || exp.selected.has(s.name)).forEach((s) => {
      const label = sessionLabel(s.name);
      const li = document.createElement("li");
      li.className = "export-item" + (s.name === exp.active ? " active" : "") + (exp.selected.has(s.name) ? "" : " off");
      li.innerHTML = '<label class="export-check"><input type="checkbox"><span class="save-check" aria-hidden="true"></span></label>' +
        '<span class="export-thumb"></span><span><span class="folder-date"></span><span class="folder-meta"></span>' +
        '<span class="export-summary"></span><span class="export-diff">Different</span></span>';
      const box = li.querySelector("input");
      box.checked = exp.selected.has(s.name);
      if (!li.title) li.title = label.date;  // na tela de alinhamento a lista mostra só a miniatura: a data fica na dica
      if (exp.step === 1 || exp.step === 4) li.tabIndex = exp.aligning && s.name === exp.active ? 0 : -1;
      // legenda instantânea (como a barra da tela cheia): data, fotos e o que vai sair
      li.dataset.tip = [s.label || "", label.date, plural(sessionItems(s).length, "photo", "photos"), label.detail].filter(Boolean).join(" · ");
      { const r = ratioInfoCached(s.name); const warns = []; if (s.missing) warns.push(s.missing + " missing"); if (r && r.mixed) warns.push("Mixed ratios"); if (warns.length) li.dataset.tipWarn = warns.join(" · "); }
      box.addEventListener("change", () => {
        exp.selectedTouched = true; if (box.checked) exp.selected.add(s.name); else exp.selected.delete(s.name); rememberSelection();
        li.classList.toggle("off", !box.checked);
        updateExportCount();
        // As etiquetas Different e a coluna da direita (Same framing…, quantas ficam como estão) dependem de quais
        // sessões estão marcadas (vídeo do dono, 2026-11-10: só mudavam ao clicar numa sessão)
        setTimeout(() => { if (!$("exportOverlay").classList.contains("hidden")) { refreshSummaries(); photoRerender(); } }, 0);
      });
      li.querySelector(".export-check").addEventListener("click", (e) => e.stopPropagation());
      // Com o nome dado à sessão, como na lista da janela principal ("Teste · 30 Oct, 01:51:00"; pedido do dono, 2026-11-10)
      li.querySelector(".folder-date").textContent = sessionTitle(s);
      li.querySelector(".folder-meta").textContent = [plural(sessionItems(s).length, "photo", "photos"), label.detail].filter(Boolean).join(" · ");
      if (deletedBySession[s.name]) li.querySelector(".folder-meta").after(deletedTag(deletedBySession[s.name]));
      if (s.missing > 0) li.querySelector(".folder-meta").after(missingTag(s.missing));
      if (s.inProject && s.edited > 0) li.querySelector(".folder-meta").after(projectTag(s));  // "Edited n / m" também aqui
      if (s.saved) li.querySelector(".folder-meta").after(savedTag());
      if (exp.step === 1) {
        // Passo 1: o selo com o Framing da sessão ("3:2 · aligned", "As shot · mixed ratios" em âmbar)
        const sst = settingsFor(s.name); cropLoad(s, sst);
        const r = ratioInfoCached(s.name), asShot = sst.crop.ratio === "asshot", aligned = sessionAligned(s, sst);
        const chip = el("span", "export-chip" + (asShot && r && r.mixed && !aligned ? " warn" : !asShot || aligned ? " ok" : ""),
          ratioShown(s.name, sst) + (aligned ? " · aligned" : asShot && r && r.mixed ? " · mixed ratios" : ""));
        // Âmbar: por que o aviso (pedido do dono, 2026-11-06)
        if (asShot && r && r.mixed && !aligned)
          chip.dataset.itip = ratioText(r) + " With As shot, the sequence jumps between shapes. Choose an aspect ratio (" +
            r.suggest + " keeps " + r.keep[r.suggest] + "%) or align the photos.";
        if (framingLocked(s)) { chip.classList.add("chip-locked"); chip.insertAdjacentHTML("beforeend", LOCK_SVG); chip.title = FRAMING_LOCKED_WHY.replace("The framing is locked", "Framing locked"); }
        li.querySelector(".export-summary").replaceWith(chip);
      } else if (exp.step === 2) {
        // Passo 2 (Edit): no lugar do resumo, a etiqueta In Lightroom (a Edited n / m já está acima)
        const tag = editTagFor(s.name, true);
        if (tag) li.querySelector(".export-summary").replaceWith(tag); else li.querySelector(".export-summary").remove();
      } else setWarnText(li.querySelector(".export-summary"), settingsText(s));
      li.classList.toggle("different", cmpStep() > 0 && diffNow.has(s.name));
      if (cmpStep() > 0 && diffNow.has(s.name)) li.querySelector(".export-diff").dataset.itip = differenceText(s.name, cmpStep());
      const first = sessionItems(s).find((i) => i.previewable);
      // Com o recorte do Framing (proporção, posição e alinhamento), inteira na caixa de sempre (pedido do dono, 2026-11-07)
      // (no passo 1, a original: é sobre ela que o Framing é escolhido)
      if (first) (exp.step === 1 ? sessionPhotoOriginal : sessionPhoto)(s.name, first.file, 320)
        .then((url) => (url ? framedUrl(s, sessionItems(s).filter((i) => i.previewable), settingsFor(s.name), first, url, 320, exp.step === 1) : url))
        .then((url) => { if (url) li.querySelector(".export-thumb").style.backgroundImage = "url(" + url + ")"; });
      li.addEventListener("click", () => {
        if (exp.aligning && s.name !== exp.active) {
          const tst = settingsFor(s.name);
          if (needsRatio(s, tst)) { askRatioForAlign(s, tst, renderExport); return; }  // Cancel: continua na sessão de antes
        }
        exp.active = s.name;
        exp.photo = 0;
        renderExportList();
        renderExportSettings();
      });
      li.dataset.name = s.name;
      list.appendChild(li);
    });
    exportRoving.cur = exp.active;
    exportRoving.apply();
    if (focusWas) exportRoving.focusAt(focusWas.id, focusWas.i);
  }

  function updateExportCount() {
    const all = exportable();
    const chosen = exp.selected.size;
    const chosenSt = all.filter((s) => exp.selected.has(s.name)).map((s) => settingsFor(s.name));
    const noOutput = chosenSt.some((st) => !OUTPUT_KINDS.some((k) => st.outputs[k]));
    const seqEmpty = chosenSt.some((st) => st.outputs.sequence && !st.seq.formats.length);
    const lentBad = chosenSt.some((st) => st.outputs.lenticular && !lentValid(st.lent));
    const photosEmpty = chosenSt.some((st) => st.outputs.photos && !st.photos.original && !st.photos.convert);
    // Project: sessão com só parte das fotos editadas misturaria editadas e originais
    const partial = all.filter((s) => exp.selected.has(s.name) && s.inProject && s.showEdited !== false && s.edited > 0 && s.edited < s.photos.length);
    // Sessões em "As shot" com proporções misturadas e sem alinhamento (a sequência pula)
    const mixedAsShot = all.filter((s) => { if (!exp.selected.has(s.name)) return false; const st = settingsFor(s.name); const r = ratioInfoCached(s.name); return st.crop.ratio === "asshot" && r && r.mixed && !sessionAligned(s, st); }).length;
    const mixedText = mixedAsShot ? plural(mixedAsShot, "session", "sessions") + " with mixed ratios on As shot" : "";
    const block = noOutput || photosEmpty || lentBad || seqEmpty;
    let text = "", warn = false;
    if (exp.step === 1) {
      text = chosen + " of " + plural(all.length, "session", "sessions") + (mixedAsShot ? " · " + mixedAsShot + " with mixed ratios on As shot" : "");
      warn = !chosen;
    } else if (exp.step === 2) {
      // Edit: quantas estão no Lightroom agora e quantas têm editadas
      const list = all.filter((s) => exp.selected.has(s.name));
      const live = list.filter((s) => { const m = editingBySession[s.name]; return m && Object.values(m).includes("lr"); }).length;
      const ed = list.filter((s) => s.inProject && s.edited > 0).length;
      text = exportStepProblem(2) || [plural(chosen, "session", "sessions"), live ? live + " in Lightroom Classic" : "", ed ? ed + " edited" : ""].filter(Boolean).join(" · ");
      warn = !!exportStepProblem(2);
    } else if (exp.step === 3) {
      const kinds = OUTPUTS.filter(([k]) => chosenSt.some((st) => st.outputs[k])).map(([, t]) => t);
      text = noOutput ? "Tick at least one output for each selected session" : photosEmpty ? "Photos: choose the originals, a format, or both" : lentBad ? "Check the lens, printer and size values" : seqEmpty ? "Choose at least one sequence format for each selected session"
        : plural(chosen, "session", "sessions") + (kinds.length ? " · " + kinds.join(", ").replace(/, ([^,]*)$/, " and $1") : "");
      warn = block;
    } else {
      text = partial.length ? (partial.length === 1 ? sessionTitle(partial[0]) + " has" : partial.length + " sessions have") + " only some photos edited: edited and original frames would be mixed."
        : block ? exportStepProblem(2) : mixedText;
      warn = !!text;
    }
    $("exportCount").textContent = text;
    $("exportCount").classList.toggle("warn", warn);
    // Botão verde: avança ("Outputs →", "Review →") e, no passo 3, exporta
    const next = exp.step === 1 ? "Edit →" : exp.step === 2 ? "Outputs →" : exp.step === 3 ? "Review →" : chosen ? "Export " + plural(chosen, "session", "sessions") : "Export";
    // Dentro de "Align photos" (decisão do dono, 2026-11-04, caminho A): um botão só, que volta ao Framing
    const aligningNow = exp.step === 1 && !!exp.aligning;
    $("exportConfirm").textContent = aligningNow ? "Done aligning" : next;
    $("exportConfirm").disabled = aligningNow ? false : exp.step === 1 ? chosen === 0 : exp.step === 2 ? !!exportStepProblem(2) : chosen === 0 || block;
    $("exportCancel").classList.toggle("hidden", aligningNow);
    $("exportBack").classList.toggle("hidden", exp.step === 1);
    $("exportBack").textContent = exp.step === 4 ? "← Outputs" : exp.step === 3 ? "← Edit" : "← Sessions";
    $("exportSelectAll").disabled = chosen === all.length;
    $("exportUnselectAll").disabled = chosen === 0;
    renderExportSteps();
    setTimeout(expTrack, 0);  // depois de a mudança terminar (pode haver mais de um redesenho)
  }
  function sessionTitle(s) { const l = sessionLabel(s.name); return s.label ? s.label + " · " + l.date : l.date; }

  // Trocar de foto (← → ou clique na miniatura): só a coluna da direita; a lista não muda e não perde o foco
  function photoRerender() { renderExportSettings(); if (renderExportSettings.restoreScroll) renderExportSettings.restoreScroll(); }
  function refreshSummaries() {
    if (exp.step === 1) { renderExportList(); updateExportCount(); return; }  // os selos do Framing mudam com a sessão
    const diffNow = differentSessions(cmpStep());
    [...$("exportList").children].forEach((li) => {
      const s = sessions.find((x) => x.name === li.dataset.name);
      if (!s) return;
      const sum = li.querySelector(".export-summary");  // no passo 1 a linha mostra o selo do Framing
      if (sum) setWarnText(sum, settingsText(s));
      li.classList.toggle("different", cmpStep() > 0 && diffNow.has(s.name));
    });
    updateExportCount();
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function row(label) {
    const r = el("div", "export-row");
    if (label) r.appendChild(el("span", "export-label", label));
    return r;
  }
  // Explicação de uma opção num "?" ao lado do nome dela (como no Camera settings), em vez de
  // texto solto embaixo. label: o nome da linha (sem: a última linha de box)
  function addTip(box, text, label) {
    const rows = [...box.querySelectorAll(":scope > .export-row")];
    const r = label ? rows.find((x) => { const lab = x.querySelector(".export-label"); return lab && lab.textContent === label; }) : rows[rows.length - 1];
    if (!r) { box.appendChild(el("div", "export-note", text)); return; }
    const tip = makeTip(text);
    const lab = r.querySelector(".export-label");
    if (lab) { lab.classList.add("with-tip"); lab.appendChild(tip); } else r.prepend(tip);
  }
  function makeTip(text) {
    const tip = el("span", "info-tip float", "?");
    tip.tabIndex = 0;
    tip.setAttribute("aria-label", text);
    tip.appendChild(el("span", "info-tip-text", text));
    return tip;
  }
  // A caixa do "?" fica por cima de tudo (fixa na tela), sem ser cortada por áreas que rolam
  function placeTip(tip) {
    const box = tip.querySelector(".info-tip-text");
    if (!box) return;
    const r = tip.getBoundingClientRect();
    box.style.left = "0px"; box.style.top = "0px";
    const w = box.offsetWidth || 340, h = box.offsetHeight || 80;
    let x = r.right + 8, y = r.top - 8;
    if (x + w > window.innerWidth - 8) x = Math.max(8, r.left - w - 8);
    if (y + h > window.innerHeight - 8) y = Math.max(8, window.innerHeight - h - 8);
    box.style.left = x + "px"; box.style.top = y + "px";
  }
  document.addEventListener("mouseover", (e) => { const t = e.target.closest && e.target.closest(".info-tip.float"); if (t) placeTip(t); });
  document.addEventListener("focusin", (e) => { const t = e.target.closest && e.target.closest(".info-tip.float"); if (t) placeTip(t); });
  // Clicar no "?" deixava a explicação aberta (o clique dá foco); ao tirar o mouse, ela fecha
  document.addEventListener("mouseout", (e) => {
    const t = e.target.closest && e.target.closest(".info-tip");  // todos os "?" (também o do Camera settings)
    if (t && !t.contains(e.relatedTarget) && document.activeElement === t) t.blur();
  });
  function segmented(options, current, onPick, disabledReason) {
    const box = el("span", "segmented");
    options.forEach(([value, label]) => {
      const b = el("button", value === current ? "on" : "", label);
      const reason = disabledReason && disabledReason(value);
      if (reason) { b.disabled = true; b.title = reason; }
      b.addEventListener("click", () => onPick(value));
      box.appendChild(b);
    });
    return box;
  }
  function stepper(text, sub, onMinus, onPlus, minDisabled, maxDisabled) {
    const box = el("span", "stepper");
    const minus = button("", onMinus, { icon: "minus", title: "Less" });
    const plus = button("", onPlus, { icon: "plus", title: "More" });
    minus.disabled = minDisabled;
    plus.disabled = maxDisabled;
    const value = el("span", "value", text);
    if (sub) value.appendChild(el("small", "", sub));
    box.append(minus, value, plus);
    return box;
  }
  function checkOption(label, checked, onChange) {
    const l = el("label", "log-option");
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = checked;
    c.addEventListener("change", () => onChange(c.checked));
    l.append(c, document.createTextNode(" " + label));
    return l;
  }

  function stopPreview() {
    clearInterval(exp.timer);
    exp.timer = null;
  }

  // ---- Lenticular: contas e textos ----
  const lentPitch = (l) => (l.pitch > 0 ? l.pitch : l.lpi);  // pitch medido na folha de teste, senão o nominal
  const lentValid = (l) => lentPitch(l) > 0 && l.dpi > 0 && l.widthCm > 0 && l.heightCm > 0;
  function lentPlan(l, photos) {
    const pitch = lentPitch(l), cols = pitch > 0 ? l.dpi / pitch : 0;
    const w = Math.round(l.widthCm / CM_PER_IN * l.dpi), h = Math.round(l.heightCm / CM_PER_IN * l.dpi);
    const per = photos > 0 ? cols / photos : 0;
    const lenses = Math.round((l.effect === "3d" ? l.widthCm : l.heightCm) / CM_PER_IN * pitch);
    // < 1 ponto por foto: a impressora não consegue separar as faixas; < 2: funciona, mas umas fotos
    // ficam com 1 ponto e outras com 2 (transição menos uniforme)
    const warn = photos > 0 && per < 1 ? "bad" : photos > 0 && per < 2 ? "tight" : "";
    // Arquivo: impressão + sangria em volta + margem de 0,4 pol para as marcas (como o programa faz)
    const bleed = Math.round((l.bleedMm || 0) / 25.4 * l.dpi), margin = l.cropMarks || l.alignMarks ? Math.round(0.4 * l.dpi) : 0;
    return { cols, w, h, per, lenses, warn, fileW: w + 2 * (bleed + margin), fileH: h + 2 * (bleed + margin) };
  }
  const cmText = (v) => (Math.round(v * 10) / 10).toString();
  const inText = (v) => (Math.round(v / CM_PER_IN * 100) / 100).toString();
  const lentSizeText = (l) => (l.unit === "in" ? inText(l.widthCm) + " × " + inText(l.heightCm) + " in" : cmText(l.widthCm) + " × " + cmText(l.heightCm) + " cm");
  // Campo numérico pequeno (aceita vírgula); onChange só com valor válido
  function numField(value, onChange, opts) {
    opts = opts || {};
    const i = document.createElement("input");
    i.type = "text"; i.inputMode = "decimal"; i.className = "lent-num" + (opts.cls ? " " + opts.cls : "");
    i.value = value === 0 || value === "" ? "" : String(value);
    if (opts.placeholder) i.placeholder = opts.placeholder;
    if (opts.width) i.style.width = opts.width;
    const commit = () => {
      const t = i.value.trim().replace(",", ".");
      if (t === "" && opts.allowEmpty) { onChange(0); return; }
      const v = parseFloat(t);
      if (!isFinite(v) || v <= 0) { i.classList.add("invalid"); return; }
      i.classList.remove("invalid"); onChange(v);
    };
    i.addEventListener("change", commit);
    i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); commit(); i.blur(); } });
    return i;
  }

  // Zoom das lupas (prévia Interlaced e folha de teste): 1×, 1,5×, 2×, 3×, 4×, 6×, 8×
  // Mira no centro da lupa: um "+" fino, com 80% do tamanho do quadrado
  let loupePressed = false;  // botão esquerdo apertado sobre a lupa: sem a mira (para ver o ponto limpo)
  function drawLoupeCross(canvas) {
    if (loupePressed) return;
    const g = canvas.getContext("2d"), w = canvas.width, h = canvas.height, cx = Math.floor(w / 2) + 0.5, cy = Math.floor(h / 2) + 0.5;
    g.save();
    g.lineWidth = 1;
    g.strokeStyle = "rgba(0, 0, 0, .55)";  // contorno escuro: aparece no branco e no preto
    const ax = w * 0.4, ay = h * 0.4;  // braços maiores: o "+" ocupa 80% do quadrado
    g.beginPath(); g.moveTo(cx - ax, cy + 1); g.lineTo(cx + ax, cy + 1); g.moveTo(cx + 1, cy - ay); g.lineTo(cx + 1, cy + ay); g.stroke();
    g.strokeStyle = "#00ff41";
    g.beginPath(); g.moveTo(cx - ax, cy); g.lineTo(cx + ax, cy); g.moveTo(cx, cy - ay); g.lineTo(cx, cy + ay); g.stroke();
    g.restore();
  }
  // Contínuo: cada movimento da roda muda um pouco (o trackpad manda dezenas de passos por gesto)
  function loupeZoomStep(z, deltaY, deltaMode) {
    const d = deltaMode === 1 ? deltaY * 16 : deltaY;  // linhas → pixels
    const next = z * Math.exp(-Math.max(-60, Math.min(60, d)) * 0.0025);
    return Math.round(Math.max(0.5, Math.min(8, next)) * 100) / 100;  // 0,5× afasta (números inteiros na lupa)
  }
  const zoomText = (z) => (Math.round(z * 10) / 10).toFixed(1).replace(/\.0$/, "") + "×";
  // Marcas de corte e de alinhamento no canvas da prévia, com as mesmas medidas do programa
  // (Export: DrawPrintMarks); f = escala da prévia em relação ao arquivo
  function drawPrintMarks(g, l, f, d) {
    const M = d.margin, B = d.bleed;
    if (!M) return;
    const t = Math.max(1, Math.round(l.dpi * 0.004 * f)), gap = l.dpi * 0.06 * f, start = M * 0.15;
    const left = M + B, right = M + B + d.w, top = M + B, bottom = M + B + d.h;
    g.fillStyle = "#000"; g.strokeStyle = "#000"; g.lineWidth = t;
    if (l.cropMarks) {
      [top, bottom].forEach((y) => { g.fillRect(start, y - t / 2, M - gap - start, t); g.fillRect(d.fw - M + gap, y - t / 2, M - gap - start, t); });
      [left, right].forEach((x) => { g.fillRect(x - t / 2, start, t, M - gap - start); g.fillRect(x - t / 2, d.fh - M + gap, t, M - gap - start); });
    }
    if (l.alignMarks) {
      const r = M * 0.28;
      const cross = (cx, cy) => {
        g.fillRect(cx - r - r / 3, cy - t / 2, 2 * (r + r / 3), t);
        g.fillRect(cx - t / 2, cy - r - r / 3, t, 2 * (r + r / 3));
        g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
      };
      cross((left + right) / 2, M / 2); cross((left + right) / 2, d.fh - M / 2);
      cross(M / 2, (top + bottom) / 2); cross(d.fw - M / 2, (top + bottom) / 2);
    }
  }

  // ---- Folha de teste de pitch (entrega 2) ----
  // Abre de três lugares: "Print pitch test…" na seção Lenticular, o botão no rodapé da janela de
  // salvar e o ícone da tela principal. 11 faixas, cada uma desenhada para um LPI um pouco
  // diferente, em volta do LPI da lâmina (ou do pitch já medido).
  // A janela é montada uma vez; ao mudar uma opção só o conteúdo é refeito (sem piscar).
  // Opção A (decisão do dono, 2026-10-31): 21 faixas de 0,05 numa folha só (cobre ±0,5 com o
  // dobro de precisão); sem "Finer steps". Papel mínimo A4.
  // "Finer steps" (mantido, decisão do dono em 2026-10-31): 21 faixas de 0,02 (±0,2) em volta do
  // pitch medido (ou do LPI da embalagem, sem ele); sempre disponível
  const pitchState = { l: null, step: 0.05, zoom: 2, print: null, fine: false };
  const PITCH_STRIPS = 21;
  function openPitchTest(from) {
    const base = from || (exportPrefs && exportPrefs.settings && exportPrefs.settings.lent) || defaultSettings().lent;
    // Cópia: mexer aqui não muda a impressão; o papel começa em A4 (ou Letter em polegadas)
    const l = JSON.parse(JSON.stringify(base));
    // A impressão de referência (para avisar se ela for mais comprida que as faixas do teste)
    const print = { widthCm: base.widthCm, heightCm: base.heightCm };
    l.widthCm = l.unit === "in" ? 8.5 * CM_PER_IN : 21; l.heightCm = l.unit === "in" ? 11 * CM_PER_IN : 29.7;
    Object.assign(pitchState, { l, step: 0.05, print, fine: false });
    pitchSnap = null;
    let ov = $("pitchOverlay");
    if (!ov) {
      ov = el("div", "overlay pitch-overlay hidden"); ov.id = "pitchOverlay";
      ov.addEventListener("click", (e) => { if (e.target === ov) closePitchTest(); });
      const d = el("div", "dialog pitch-dialog");
      d.appendChild(el("h3", "", "Pitch test"));
      d.appendChild(el("p", "pitch-sub", "Finds the real LPI of your lens sheet on the printer you will use. Print it at 100% on that printer, lay the lens sheet on top, " +
        "and type the number of the strip that stays the same from end to end in \"Measured pitch\"."));
      const main = el("div", "pitch-main");
      main.append(el("div", "pitch-body"), el("div", "pitch-preview"));
      d.appendChild(main);
      const actions = el("div", "dialog-actions");
      actions.appendChild(el("span", "spacer"));
      actions.appendChild(button("Cancel", closePitchTest));
      const ok = button("Save pitch test", savePitchTest, { kind: "btn-primary" });
      ok.classList.add("pitch-save");
      actions.appendChild(ok);
      d.appendChild(actions);
      ov.appendChild(d);
      document.body.appendChild(ov);
    }
    if (typeof window.exportDestination === "function" && !exp.destDefault)
      Promise.resolve(window.exportDestination()).then((r) => { if (r) { exp.destDefault = r.folder; renderPitchTest(); } });
    renderPitchTest();
    ov.classList.remove("hidden");
  }
  function closePitchTest() {
    const ov = $("pitchOverlay"); if (ov) ov.classList.add("hidden");
    // As mudanças do Pitch test só valem com a janela aberta: saem do desfazer ao fechar
    history.undo = history.undo.filter((a) => !a.pitch);
    history.redo = history.redo.filter((a) => !a.pitch);
  }
  // Desfazer no Pitch test: cada mudança vira um passo (estado inteiro antes/depois)
  let pitchSnap = null;
  const pitchSnapshot = () => JSON.stringify({ l: pitchState.l, step: pitchState.step, fine: pitchState.fine });
  function pitchApply(s) {
    if (!$("pitchOverlay") || $("pitchOverlay").classList.contains("hidden")) return false;
    const o = JSON.parse(s);
    pitchState.l = o.l; pitchState.step = o.step; pitchState.fine = o.fine;
    pitchSnap = s;
    renderPitchTest();
  }
  // Fonte 5×7 do programa (Export: Glyph), para os números na lupa
  const PITCH_GLYPHS = { "0": [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E], "1": [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
    "2": [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F], "3": [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E], "4": [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
    "5": [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E], "6": [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E], "7": [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
    "8": [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E], "9": [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C], ".": [0, 0, 0, 0, 0, 0x0C, 0x0C] };
  // Mesmas contas do programa (Export::WritePitchTest): margens, faixas, área do número
  function pitchLayout(l, step) {
    const dpi = l.dpi, W = Math.round(l.widthCm / CM_PER_IN * dpi), H = Math.round(l.heightCm / CM_PER_IN * dpi);
    const horizontal = l.effect !== "3d", center = l.pitch > 0 ? l.pitch : l.lpi;
    const edge = Math.round(0.25 * dpi), gap = Math.max(2, Math.round(0.08 * dpi));
    const digitScale = Math.max(1, Math.round(0.16 * dpi / 7));
    const decimals = Math.abs(step * 100 - Math.round(step * 100)) > 1e-6 ? 3 : step < 0.0999 ? 2 : 1;
    const label = Math.max(Math.round(0.45 * dpi), ((decimals + 4) * 6 - 1) * digitScale + Math.round(0.2 * dpi));
    const along = horizontal ? W : H, across = horizontal ? H : W;
    const band = Math.max(1, Math.floor((along - 2 * edge - gap * (PITCH_STRIPS - 1)) / PITCH_STRIPS));
    const first = center - step * (PITCH_STRIPS - 1) / 2;
    const lpis = Array.from({ length: PITCH_STRIPS }, (_, b) => first + step * b);
    const bandAt = (p) => { const q = p - edge; if (q < 0) return -1; const b = Math.floor(q / (band + gap)); return b >= PITCH_STRIPS || q - b * (band + gap) >= band ? -1 : b; };
    // 0 = preto, 255 = branco; os números com a mesma fonte e as mesmas posições do programa
    const texts = lpis.map((v) => v.toFixed(decimals));
    const th = 7 * digitScale;
    const digitAt = (x, y, b) => {
      const t = texts[b], tw = (t.length * 6 - 1) * digitScale, bandStart = edge + b * (band + gap);
      let gx, gy, i;
      if (horizontal) {  // em pé: o texto corre de cima para baixo
        const tx = bandStart + Math.floor((band - th) / 2), ty = edge + Math.floor((label - tw) / 2);
        if (y < ty || y >= ty + tw || x < tx || x >= tx + th) return false;
        const col = Math.floor((y - ty) / digitScale); i = Math.floor(col / 6); gx = col % 6;
        gy = 6 - Math.floor((x - tx) / digitScale);
      } else {
        const tx = edge + Math.floor((label - tw) / 2), ty = bandStart + Math.floor((band - th) / 2);
        if (y < ty || y >= ty + th || x < tx || x >= tx + tw) return false;
        const col = Math.floor((x - tx) / digitScale); i = Math.floor(col / 6); gx = col % 6;
        gy = Math.floor((y - ty) / digitScale);
      }
      if (gx > 4 || gy < 0 || gy > 6) return false;
      const g = PITCH_GLYPHS[t[i]];
      return !!(g && (g[gy] & (0x10 >> gx)));
    };
    const at = (x, y) => {
      const p = horizontal ? x : y, a = horizontal ? y : x, b = bandAt(p);
      if (b < 0 || a < edge || a >= across - edge) return 255;
      if (a < edge + label) return digitAt(x, y, b) ? 0 : 255;
      const pos = (a - edge - label + 0.5) * lpis[b] / dpi;
      return pos - Math.floor(pos) < 0.5 ? 0 : 255;
    };
    // Comprimento útil de cada faixa (no sentido em que o erro se acumula), em cm
    const stripCm = (across - 2 * edge - label) / dpi * CM_PER_IN;
    return { W, H, horizontal, center, edge, gap, label, band, lpis, decimals, digitScale, at, across, stripCm };
  }
  function renderPitchTest() {
    const ov = $("pitchOverlay");
    if (!ov || !pitchState.l) return;
    const now = pitchSnapshot();
    if (pitchSnap !== null && now !== pitchSnap) {
      const before = pitchSnap;
      recordAction({ label: "Pitch test settings", pitch: true, undo: () => pitchApply(before), redo: () => pitchApply(now) });
    }
    const l = pitchState.l;
    const body = ov.querySelector(".pitch-body");
    const scroll = body.scrollTop;
    const wasAt = body.contains(document.activeElement) ? focusables(body).indexOf(document.activeElement) : -1;
    if (wasAt >= 0) setTimeout(() => { if (body.contains(document.activeElement)) return; const l = focusables(body); const t = l[Math.min(wasAt, l.length - 1)]; if (t) t.focus({ preventScroll: true }); }, 0);
    body.innerHTML = "";
    const rerender = () => renderPitchTest();
    lentEffectRows(l, body, rerender, { noReverse: true });
    lentLensRows(l, body, rerender);
    lentPrinterRows(l, body, rerender);
    lentSizeRow(l, body, rerender, "Paper size");
    const step = pitchState.step, P = pitchLayout(l, step);
    const lo = P.lpis[0].toFixed(P.decimals), hi = P.lpis[PITCH_STRIPS - 1].toFixed(P.decimals);
    const strips = row("Strips");
    strips.appendChild(el("span", "pitch-range", PITCH_STRIPS + " strips · " + lo + " to " + hi + " LPI, every " + step));
    if (!pitchState.fine) strips.appendChild(button("Finer steps", () => { pitchState.fine = true; pitchState.step = 0.025; rerender(); }, { kind: "btn-link" }));
    else strips.appendChild(button("Normal steps", () => { pitchState.fine = false; pitchState.step = 0.05; rerender(); }, { kind: "btn-link" }));
    body.appendChild(strips);
    if (pitchState.fine) {
      // Cada passo com o seu "?": quanto cobre em volta do valor e até que tamanho de impressão serve
      // (erro máximo = metade do passo; serve até ~1 ÷ passo polegadas no sentido em que o erro se acumula)
      const ref = l.pitch > 0 ? "your measured pitch (" + l.pitch + ")" : "the LPI of the package (" + l.lpi + "; there is no measured pitch yet)";
      const dir = l.effect === "3d" ? "wide (side to side)" : "tall (top to bottom)";
      const fine = row("Finer");
      const opts = el("span", "fine-steps");
      [0.04, 0.03, 0.025, 0.02, 0.01].forEach((v) => {
        const item = el("span", "fine-step");
        const b = el("button", "chip fine-chip" + (Math.abs(step - v) < 1e-9 ? " on" : ""), "every " + v);
        b.type = "button";
        b.addEventListener("click", (e) => { if (e.target.closest(".info-tip")) return; pitchState.step = v; rerender(); });
        const half = Math.round(v * 10 * 1000) / 1000, upTo = Math.round(2.54 / v);
        item.append(b);
        b.appendChild(makeTip("Every " + v + ": the 21 strips cover " + half + " below to " + half + " above " + ref + ". " +
          "Enough for prints up to about " + (upTo >= 100 ? (upTo / 100).toFixed(upTo % 100 ? 1 : 0).replace(".", ",") + " m" : upTo + " cm") + " " + dir + ". " +
          (v <= 0.01 ? "Only for very large pieces, and only around a value you already measured: the range is narrow." :
           v <= 0.02 ? "For large posters, around a value you already measured." :
           "A second, more precise sheet after the normal one, or for posters.")));
        opts.appendChild(item);
      });
      fine.appendChild(opts);
      body.appendChild(fine);
    }
    addTip(body, "Each strip is printed for a slightly different LPI, " + lo + " to " + hi + (l.pitch > 0 ? ", around your measured pitch (" + l.pitch + ")" : "") +
      ". With the lens sheet on top, the right strip turns black and then white all at once, the same from end to end; the wrong ones show a dark area moving along them. " +
      "The normal sheet (every 0.05) covers ±0.5 and is enough for prints up to about 50 cm. Finer steps: smaller steps for bigger prints; each one has its own ? with when to use it.", "Strips");
    // Papel mínimo A4; e as faixas pelo menos do comprimento da impressão (o erro se acumula ao longo dela)
    const shortCm = Math.min(l.widthCm, l.heightCm), longCm = Math.max(l.widthCm, l.heightCm);
    const small = shortCm < 20.9 || longCm < 27.8;
    const printLen = pitchState.print ? (l.effect === "3d" ? pitchState.print.widthCm : pitchState.print.heightCm) : 0;
    const short = !small && printLen > P.stripCm + 0.05;
    if (small) body.appendChild(el("div", "export-note exp-none", "Use A4 / Letter or bigger: on smaller paper the 21 strips get too narrow to read."));
    else if (short) body.appendChild(el("div", "export-note exp-none", "Your print is " + cmText(printLen) + " cm " + (l.effect === "3d" ? "wide" : "tall") +
      ", but the strips on this sheet are " + cmText(P.stripCm) + " cm long. A small error can show only past that length: use a paper at least that long in this direction" +
      (l.effect === "3d" ? " (turn it sideways or choose a bigger one)." : " (choose a bigger one).")));
    pitchState.blocked = small;
    body.appendChild(el("div", "export-note", P.W + " × " + P.H + " px, black and white TIFF · saved in " + (exp.destDefault || "the Exports folder") + " and shown in the " + (upd.info && upd.info.os === "windows" ? "Explorer" : "Finder") + "."));
    body.scrollTop = scroll;
    const save = $("pitchOverlay").querySelector(".pitch-save");
    if (save) save.disabled = !!pitchState.blocked;
    pitchSnap = pitchSnapshot();
    drawPitchPreview(P);
  }
  // Prévia da folha: a página inteira reduzida (as listras aparecem maiores do que são, só para mostrar
  // a direção) e, com o mouse em cima, uma lupa com as listras de verdade (2×)
  function drawPitchPreview(P) {
    const pane = $("pitchOverlay").querySelector(".pitch-preview");
    pane.innerHTML = "";
    // Cabe na coluna (deitado ou em pé), sem rolagem
    const maxW = 290, maxH = 400, sc = Math.min(maxW / P.W, maxH / P.H);
    const cw = Math.max(1, Math.round(P.W * sc)), ch = Math.max(1, Math.round(P.H * sc));
    const c = document.createElement("canvas"); c.width = cw * 2; c.height = ch * 2; c.style.width = cw + "px"; c.style.height = ch + "px";
    c.className = "pitch-canvas";
    const g = c.getContext("2d"); g.scale(2 * sc, 2 * sc);
    g.fillStyle = "#fff"; g.fillRect(0, 0, P.W, P.H);
    const s = 1 / sc;  // um pixel da prévia, em pixels da folha
    for (let b = 0; b < PITCH_STRIPS; b++) {
      const p0 = P.edge + b * (P.band + P.gap), a0 = P.edge + P.label, a1 = P.across - P.edge;
      // listras de 3 px da prévia (bem maiores que as reais): só a direção e a área
      g.fillStyle = "#000";
      for (let a = a0; a < a1; a += 6 * s) {
        if (P.horizontal) g.fillRect(p0, a, P.band, 3 * s); else g.fillRect(a, p0, 3 * s, P.band);
      }
      g.fillStyle = "#000";
      const fontPx = 7 * P.digitScale;
      g.font = "600 " + fontPx + "px 'JetBrains Mono', monospace"; g.textBaseline = "middle"; g.textAlign = "center";
      const t = P.lpis[b].toFixed(P.decimals);
      if (P.horizontal) {
        g.save(); g.translate(p0 + P.band / 2, P.edge + P.label / 2); g.rotate(Math.PI / 2); g.fillText(t, 0, 0); g.restore();
      } else g.fillText(t, P.edge + P.label / 2, p0 + P.band / 2);
    }
    const wrap = el("div", "pitch-canvas-wrap");
    wrap.appendChild(c);
    const loupe = document.createElement("canvas"); loupe.width = 160; loupe.height = 160; loupe.className = "pitch-loupe hidden";
    const tag = el("span", "pitch-loupe-tag hidden", zoomText(pitchState.zoom) + " · real stripes");
    tag.title = "Scroll to zoom in and out";
    wrap.append(loupe, tag);
    pane.appendChild(wrap);
    pane.appendChild(el("div", "export-note", "Move the mouse over the sheet for a close-up; scroll to zoom; hold the left button to hide the crosshair. The reduced sheet shows the stripes bigger than they print."));
    let last = null;
    const move = (e) => {
      last = { clientX: e.clientX, clientY: e.clientY };
      const z = pitchState.zoom;
      const r = c.getBoundingClientRect();
      const fx = Math.round((e.clientX - r.left) / r.width * P.W), fy = Math.round((e.clientY - r.top) / r.height * P.H);
      const n = loupe.width / z;  // pixels da folha dentro da lupa
      const img = loupe.getContext("2d").createImageData(loupe.width, loupe.height);
      for (let y = 0; y < loupe.height; y++)
        for (let x = 0; x < loupe.width; x++) {
          const v = P.at(Math.floor(fx - n / 2 + x / z), Math.floor(fy - n / 2 + y / z)), k = (y * loupe.width + x) * 4;
          img.data[k] = img.data[k + 1] = img.data[k + 2] = v; img.data[k + 3] = 255;
        }
      loupe.getContext("2d").putImageData(img, 0, 0);
      drawLoupeCross(loupe);
      const wr = wrap.getBoundingClientRect();
      let lx = e.clientX - wr.left + 14, ly = e.clientY - wr.top + 14;
      if (lx + loupe.width > wr.width) lx = e.clientX - wr.left - loupe.width - 14;
      if (ly + loupe.height > wr.height) ly = e.clientY - wr.top - loupe.height - 14;
      lx = Math.max(0, lx); ly = Math.max(0, ly);
      loupe.style.left = lx + "px"; loupe.style.top = ly + "px";
      tag.style.left = (lx + 4) + "px"; tag.style.top = (ly + 4) + "px";
      loupe.classList.remove("hidden"); tag.classList.toggle("hidden", loupePressed);
    };
    c.addEventListener("pointermove", move);
    // Clique: sem arrastar a imagem nem selecionar (no Mac isso tirava a mira); redesenha a lupa
    c.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; e.preventDefault(); loupePressed = true; move(e); });
    c.addEventListener("pointerup", (e) => { loupePressed = false; move(e); });
    c.addEventListener("pointerleave", () => { loupePressed = false; });
    c.addEventListener("dragstart", (e) => e.preventDefault());
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      pitchState.zoom = loupeZoomStep(pitchState.zoom, e.deltaY, e.deltaMode);
      tag.textContent = zoomText(pitchState.zoom) + " · real stripes";
      if (last) move(last);
    }, { passive: false });
    c.addEventListener("pointerleave", () => { loupe.classList.add("hidden"); tag.classList.add("hidden"); });
  }
  function savePitchTest() {
    const l = pitchState.l, P = pitchLayout(l, pitchState.step);
    if (typeof window.lenticularPitchTest !== "function") { toast("This build cannot do that yet. Build the app again.", 8000); return; }
    if (!(P.center > 0 && l.dpi > 0 && l.widthCm > 0 && l.heightCm > 0)) { toast("Check the lens, printer and size values.", 6000, { warn: true }); return; }
    if (pitchState.blocked) { toast("Use A4 / Letter or bigger for the pitch test.", 6000, { warn: true }); return; }
    window.lenticularPitchTest(String(l.dpi), (l.widthCm / CM_PER_IN).toFixed(4), (l.heightCm / CM_PER_IN).toFixed(4), l.effect, String(P.center), String(pitchState.step), "", String(PITCH_STRIPS));
    toast("Making the pitch test sheet…");
    closePitchTest();
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("pitchOverlay") && !$("pitchOverlay").classList.contains("hidden") && !selectMenu) { e.stopImmediatePropagation(); closePitchTest(); } }, true);

  // ---- Lenticular: controles usados na janela de salvar e na folha de teste ----
  function lentEffectRows(l, box, rerender) {
      const effect = row("Effect");
      effect.appendChild(segmented([["flip", "Animation (tilt up/down)"], ["3d", "3D (left/right)"]], l.effect, (v) => {
        l.effect = v;
        const list = v === "3d" ? LENSES_3D : LENSES;
        if (!list.some(([x]) => x === l.lpi) && !l.lpiOther) l.lpi = list[list.length - 1][0];
        rerender();
      }));
      if (!(arguments[3] && arguments[3].noReverse)) effect.appendChild(checkOption("Reverse order", l.reverse, (v) => { l.reverse = v; rerender(); }));
      box.appendChild(effect);
      addTip(box, (l.effect === "3d"
        ? "3D needs photos taken side by side along a straight line (left to right). A bullet-time arc only works partly. Lens strips stand vertical."
        : "Animation shows one photo after another as the print tilts up and down: the bullet-time turn. Lens strips lie horizontal.") +
        " Reverse order: the photos change in the opposite direction when you tilt.", "Effect");
  }
  function lentLensRows(l, box, rerender, opts) {
      const lens = row("Lens sheet");
      const lensList = l.effect === "3d" ? LENSES_3D : LENSES;
      const lensOpts = lensList.concat([["other", "Other"]]);
      const lensCurrent = l.lpiOther ? "other" : l.lpi;
      lens.appendChild(segmented(lensOpts, lensCurrent, (v) => { if (v === "other") { l.lpiOther = true; } else { l.lpiOther = false; l.lpi = v; } rerender(); }));
      if (l.lpiOther) lens.appendChild(numField(l.lpi, (v) => { l.lpi = v; rerender(); }, { placeholder: "LPI", width: "64px" }));
      if (opts && opts.measured) {
        // Nome e campo juntos: se a linha quebrar, os dois descem juntos
        const pair = el("span", "lent-pair");
        pair.append(el("span", "export-label lent-sub", "Measured pitch"),
                    numField(l.pitch, (v) => { l.pitch = v; rerender(); }, { placeholder: String(l.lpi), width: "72px", allowEmpty: true }));
        lens.appendChild(pair);
      }
      box.appendChild(lens);
      addTip(box, "LPI = lenses per inch, printed on the sheet's package. 40–75 LPI for photo-size animation; 20–40 for 3D and posters." +
        (opts && opts.measured ? " Measured pitch: the number of the strip that stays even from end to end on the pitch test (Print pitch test, at the bottom). Empty = use the LPI of the package." : ""), "Lens sheet");
  }
  function lentPrinterRows(l, box, rerender) {
      const printer = row("Printer");
      const dpiOpts = PRINTERS.concat([["other", "Other"]]);
      printer.appendChild(segmented(dpiOpts, l.dpiOther ? "other" : l.dpi, (v) => { if (v === "other") { l.dpiOther = true; } else { l.dpiOther = false; l.dpi = v; } rerender(); }));
      if (l.dpiOther) printer.appendChild(numField(l.dpi, (v) => { l.dpi = Math.round(v); rerender(); }, { placeholder: "dpi", width: "64px" }));
      box.appendChild(printer);
      addTip(box, PRINTER_HELP, "Printer");
  }
  // ---- Parte 4 da Proporção: linha "Aspect ratio", recorte (um por sessão), "Same size" e Placement ----
  const CROP_RATIOS = [["asshot", "As shot"], ["3:2", "3:2"], ["4:3", "4:3"], ["16:9", "16:9"], ["1:1", "1:1"]];
  // ---- Orientação do Aspect ratio (pedido do dono, 2026-11-10; protótipo "Orientação do Aspect ratio") ----
  // st.crop.orient: "" (acompanha as fotos, como sempre foi), "h" (deitado) ou "v" (em pé). Vai junto da proporção no
  // texto guardado e mandado ao app ("3:2/v|0.5|0.5"); em As shot e 1:1 não muda nada e não é guardada.
  const RATIO_TURNED = { "3:2": "2:3", "4:3": "3:4", "16:9": "9:16", "1:1": "1:1" };
  function cropKey(st) { const r = st.crop.ratio || "asshot"; return r + (st.crop.orient && r !== "asshot" && r !== "1:1" ? "/" + st.crop.orient : ""); }
  // O recorte para comparar sessões ("Different"; decisão do dono, 2026-11-27): a resolução só conta nas sessões em
  // que as câmeras têm resoluções diferentes; nas outras a escolha não muda nada e não faz a sessão ser "diferente"
  let resRedraw = 0;
  function cropCompareText(session, st) {
    const uneven = resUneven(session, st, () => { clearTimeout(resRedraw); resRedraw = setTimeout(() => { if (!$("exportOverlay").classList.contains("hidden")) renderExport(); }, 60); });
    if (uneven === true) return cropText(st);
    // (a sessão em que a resolução não muda nada acompanha a primeira marcada em que muda: nunca é ela a "diferente";
    // teste do dono, 2026-11-27)
    let ref = "";
    for (const o of chosenSessions()) {
      if (o.name === session.name) continue;
      const ost = settingsFor(o.name); cropLoad(o, ost);
      if (resUneven(o, ost) === true) { ref = ost.crop.res === "low" ? "|low" : ""; break; }
    }
    return cropText(st).replace(/\|low$/, "") + ref;
  }
  function cropText(st) { return cropKey(st) + "|" + st.crop.x.toFixed(3) + "|" + st.crop.y.toFixed(3) + (st.crop.res === "low" ? "|low" : ""); }
  // A orientação que vale: a escolhida, ou a das fotos da sessão
  function orientOf(name, st) { const info = ratioInfoCached(name); return st.crop.orient || (info && info.natural) || "h"; }
  // Como a proporção aparece na tela: em pé, 3:2 é 2:3
  function ratioShown(name, st) { const r = st.crop.ratio; return r === "asshot" || !r ? "As shot" : orientOf(name, st) === "v" ? RATIO_TURNED[r] || r : r; }
  function ratioOptions(name, st) { const v = orientOf(name, st) === "v"; return CROP_RATIOS.map(([k, l]) => [k, v && RATIO_TURNED[k] ? RATIO_TURNED[k] : l]); }
  // Quanto sobra das fotos nessa proporção e orientação (null se ainda não foi medido)
  function keepShown(name, st) {
    const info = ratioInfoCached(name), r = st.crop.ratio;
    if (!info || !info.keep || r === "asshot" || info.keep[r] == null) return null;
    return orientOf(name, st) !== (info.natural || "h") && info.keepTurned ? info.keepTurned[r] : info.keep[r];
  }
  const ORIENT_SVG = {
    h: '<svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="1.5" y="2.5" width="15" height="9"></rect></svg>',
    v: '<svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="5" y="0.8" width="8" height="12.4"></rect></svg>',
  };
  // Os dois botões com ícone, ao lado das proporções. Apagados em As shot e 1:1 (a orientação não muda nada) e com o
  // Framing travado
  function orientControl(session, st, locked, onPick) {
    const seg = el("span", "segmented orient-seg");
    const none = st.crop.ratio === "asshot" || st.crop.ratio === "1:1";
    const now = orientOf(session.name, st);
    [["h", "Horizontal"], ["v", "Vertical"]].forEach(([value, name]) => {
      const b = el("button", !none && value === now ? "on" : "");
      b.innerHTML = ORIENT_SVG[value];
      b.title = locked ? FRAMING_LOCKED_WHY : none ? name + " (makes no difference with As shot and 1:1)" : name;
      b.setAttribute("aria-label", name);
      if (none || locked) b.disabled = true;
      b.addEventListener("click", () => onPick(value));
      seg.appendChild(b);
    });
    if (none || locked) seg.classList.add("locked-ctl");
    return seg;
  }
  // A escolha guardada na sessão (session.json, também fora do Project) entra uma vez por abertura
  function cropLoad(session, st) {
    if (st.rigStep) { st.crop.loaded = true; return; }  // (passo 3 do Align cameras: as fotos como saíram, sem recorte)
    if (st.crop.loaded) return;
    st.crop.loaded = true;
    const [ratioAndOrient, x, y, res] = String(session.crop || (sessionCrop[session.name] ? sessionCrop[session.name] + "|0.5|0.5" : "")).split("|");
    const [ratio, orient] = String(ratioAndOrient || "").split("/");
    if (ratio === "asshot" || RATIOS[ratio]) st.crop.ratio = ratio;
    st.crop.orient = orient === "h" || orient === "v" ? orient : "";
    st.crop.res = res === "low" ? "low" : "high";
    if (x !== undefined && !isNaN(+x)) st.crop.x = Math.max(0, Math.min(1, +x));
    if (y !== undefined && !isNaN(+y)) st.crop.y = Math.max(0, Math.min(1, +y));
  }
  // Uma fonte só: a sessão (o programa grava em session.json) e a memória do app (a etiqueta "Mixed ratios" usa)
  // Framing igual em todas as sessões marcadas (caixa no passo 1, ligada por padrão): a mudança na sessão aberta vai
  // para as outras (proporção e posição; o alinhamento é por foto e fica em cada sessão)
  // Framing travado (decisão do dono, 2026-11-10, protótipo "Recorte travado no Export"): a sessão com alguma foto
  // editada ou no Lightroom Classic não muda de proporção, posição nem alinhamento (as editadas levam o enquadramento
  // com que foram). Destrava quando não sobra editada (Revert to original) e ela não está no Lightroom.
  function framingLocked(s) {
    const cur = sessions.find((x) => x.name === s.name) || s;
    // (aberta no Photoshop e ainda não salva também trava: a cópia de trabalho já foi com este enquadramento)
    return inLightroom(cur.name) || (!!cur.inProject && cur.edited > 0) || (cur.photos || []).some((p) => p.psOpen);
  }
  // (os dois programas: pedido do dono, 2026-11-12)
  const FRAMING_LOCKED_WHY = "The framing is locked: this session has edits, is in Lightroom Classic, or has a photo sent to Photoshop";
  const LOCK_SVG = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6.5" width="9" height="6"></rect><path d="M4.5 6.5V4.5a2.5 2.5 0 0 1 5 0v2"></path></svg>';
  function framingWords(st, name) { return st.crop.ratio === "asshot" ? "As shot" : (name ? ratioShown(name, st) : st.crop.ratio) + ", " + placeText(st.crop.x, st.crop.y); }
  function cropShare(session, st) {
    if (framingLocked(session)) return;
    cropSave(session, st);
    if (!exp.sameFraming || $("exportOverlay").classList.contains("hidden") || !exp.selected.has(session.name)) return;
    chosenSessions().forEach((o) => { if (o.name === session.name || framingLocked(o)) return; const ost = settingsFor(o.name); cropLoad(o, ost); ost.crop = Object.assign({}, st.crop, { loaded: true }); cropSave(o, ost); });
  }
  // A caixa "Same … for all ticked sessions" (passos 1 e 2): o mesmo desenho e o mesmo comportamento.
  // Clicar com traço ou vazia: todas passam a usar a configuração da sessão aberta e ficam ligadas (desfaz com ⌘Z);
  // clicar marcada: desliga (cada sessão guarda o que tem e pode mudar sozinha). Ao lado, quantas diferem.
  function sameBox(label, state, onLink, onUnlink, nDiff, title) {
    const r = el("div", "export-row same-row");
    const l = el("label", "log-option");
    const c = document.createElement("input"); c.type = "checkbox"; c.className = "cs-check";
    c.checked = state === "on"; c.indeterminate = state === "mixed";
    c.setAttribute("aria-checked", state === "mixed" ? "mixed" : state === "on" ? "true" : "false");
    c.addEventListener("change", () => { if (state === "on") onUnlink(); else onLink(); });
    l.append(c, document.createTextNode(" " + label));
    if (title) l.title = title;
    r.appendChild(l);
    if (state === "mixed") r.appendChild(el("span", "export-note same-note", plural(nDiff, "session is", "sessions are") + " different · tick to give all of them these settings"));
    return r;
  }
  function framingAllSame() {
    const list = chosenSessions().map((o) => { const ost = settingsFor(o.name); cropLoad(o, ost); return cropCompareText(o, ost); });
    return list.every((x) => x === list[0]);
  }
  function cropSave(session, st) {
    const text = cropText(st);
    if (st.crop.ratio !== "asshot") sessionCrop[session.name] = st.crop.ratio; else delete sessionCrop[session.name];
    if (st.crop.orient && st.crop.ratio !== "asshot") sessionOrient[session.name] = st.crop.orient; else delete sessionOrient[session.name];
    saveSessionCrop();
    session.crop = text;
    if (typeof window.setSessionCrop === "function") window.setSessionCrop(session.name, text);
    if (currentSession && currentSession.name === session.name) sessionHead(currentSession);
  }
  // Prévia do recorte (seção Framing): a foto escolhida apagada fora do quadro, o quadro aceso e arrastável.
  // onPick(i): trocar de foto; a instrução dos gestos fica na etiqueta de baixo.
  function cropStage(session, items, st, targetRatio, onChange, locked) {
    const box = el("div", "crop-box crop-stage no-drag");
    const img = document.createElement("img"); img.alt = "";
    const frame = el("div", "crop-frame");
    const tag = el("span", "crop-tag");
    box.append(img, frame, tag);
    let item = items[Math.max(0, Math.min(items.length - 1, exp.photo || 0))] || items[0];
    let nat = null;      // largura/altura natural da prévia
    let sizesAll = null; // tamanho real de cada foto (o canvas depende delas)
    let slack = null;    // folga da foto atrás do quadro, em px da tela (para arrastar)
    const label = (text) => { tag.textContent = (item ? pad(item.order || 1) + " · " : "") + text; };
    const layout = () => {
      if (!nat) return;
      const bw = box.clientWidth, bh = box.clientHeight;
      img.style.transform = ""; img.style.transformOrigin = "center center";
      const sz = sizesAll && sizesAll[item.file], canvas = (targetRatio || sessionAligned(session, st) || unevenSizes(items, sizesAll)) && sz && commonFrame(items, sizesAll, st);
      if (canvas) {
        // O quadro (o canvas da exportação) fica parado, do mesmo tamanho em todas as fotos; cada foto aparece atrás
        // dele como vai sair (posição, tamanho e giro). Decisão do dono, 2026-11-04: a prévia não muda o tamanho do canvas.
        let maxW = 0, maxH = 0;
        items.forEach((it) => { const z = sizesAll[it.file]; if (z) { maxW = Math.max(maxW, z.w); maxH = Math.max(maxH, z.h); } });
        const K = Math.min(bw / (maxW * 1.04), bh / (maxH * 1.04)), cx = bw / 2, cy = bh / 2;
        const al = effectiveAlign(sz, alignOf(st, item.file), canvas, st);
        const w = sz.w * K, h = sz.h * K;
        img.style.width = w + "px"; img.style.height = h + "px";
        img.style.left = (cx + al.dx * K - w / 2) + "px"; img.style.top = (cy + al.dy * K - h / 2) + "px";
        img.style.transform = "scale(" + al.scale + ") rotate(" + al.rot + "deg)" + flipCss(alignFlip(al));
        frame.style.transform = "";
        frame.style.width = canvas.w * K + "px"; frame.style.height = canvas.h * K + "px";
        frame.style.left = (cx + canvas.x * K) + "px"; frame.style.top = (cy + canvas.y * K) + "px";
        frame.style.display = ""; frame.classList.add("free");
        // Arrastar só vale para fotos sem alinhamento próprio: elas seguem a posição do recorte da sessão
        const touched = !alignIsIdentity(alignOf(st, item.file)) && sessionAligned(session, st);
        slack = touched ? null : { x: (sz.w * al.scale - canvas.w) * K, y: (sz.h * al.scale - canvas.h) * K };
        const free = slack && (slack.x > 1 || slack.y > 1);
        box.classList.toggle("no-drag", !free || !!locked);  // (a mão de arrastar só quando arrastar faz algo: dono, 2026-11-26)
        label(locked ? "original · the framing is locked · ← → other photos" : free ? "Drag the photo to choose the part that stays · ← → other photos" : touched ? "This photo is aligned: move it in Align photos · ← → other photos" : "Nothing to cut: the photo fills the frame · ← → other photos");
        return;
      }
      // Sem proporção ("As shot") ou antes de saber os tamanhos: a foto inteira, sem quadro
      slack = null;
      box.classList.add("no-drag");
      const s = Math.min(bw / nat.w, bh / nat.h);
      const iw = nat.w * s, ih = nat.h * s;
      img.style.width = iw + "px"; img.style.height = ih + "px"; img.style.left = (bw - iw) / 2 + "px"; img.style.top = (bh - ih) / 2 + "px";
      frame.style.display = "none";
      label(targetRatio ? "Measuring the photos…" : "As shot: nothing is cut · choose a ratio below");
    };
    // A original: a posição e o tamanho são calculados em pixels dela (a editada do Lightroom já vem recortada e
    // aparecia esticada aqui; teste do dono, 2026-11-07)
    // (shown: a foto que está na tela; item só muda junto com a imagem, senão a foto de antes aparecia um instante
    // com o alinhamento da seguinte, ou a seguinte sem o dela: gravação do dono, 2026-11-27)
    let wanted = item;
    const load = () => {
      const mine = wanted; if (!mine) return;
      sessionPhotoOriginal(session.name, mine.file, 1600).then((url) => {
        if (!url || wanted !== mine) return;
        const pre = new Image();
        const put = () => { if (wanted !== mine) return; item = mine; nat = { w: pre.naturalWidth, h: pre.naturalHeight }; img.onload = null; img.src = url; layout(); };
        pre.onload = () => { if (pre.decode) pre.decode().then(put, put); else put(); };
        pre.src = url;
      });
    };
    load();
    // Trocar de foto sem refazer a tela (para tocar a sequência na prévia do Framing; pedido do dono, 2026-11-27)
    box.showPhoto = (k) => { const next = items[k]; if (!next || next === wanted) return; wanted = next; load(); };
    box.preload = () => items.forEach((it) => sessionPhotoOriginal(session.name, it.file, 1600));
    Promise.all(items.map((it) => photoSizeOf(session.name, it.file).then((sz) => [it.file, sz]))).then((pairs) => {
      sizesAll = {}; pairs.forEach(([f, sz]) => { if (sz) sizesAll[f] = sz; }); layout();
    });
    if (window.ResizeObserver) new ResizeObserver(layout).observe(box);
    let drag = null;
    box.addEventListener("dragstart", (e) => e.preventDefault());  // sem o arraste nativo da imagem (prendia o mouse)
    box.addEventListener("pointerdown", (e) => { if (locked || !slack || e.target.closest("button")) return; drag = { x: e.clientX, y: e.clientY, cx: st.crop.x, cy: st.crop.y }; box.setPointerCapture(e.pointerId); document.body.classList.add("photo-drag"); e.preventDefault(); });
    let cropRaf = 0;
    box.addEventListener("pointermove", (e) => {
      if (!drag || !slack) return;
      const ev = e;
      if (cropRaf) cancelAnimationFrame(cropRaf);
      cropRaf = requestAnimationFrame(() => { cropRaf = 0; cropMove(ev); });
    });
    const cropMove = (e) => {
      if (!drag || !slack) return;
      // A foto acompanha o mouse: arrastar para a direita mostra mais do lado esquerdo dela
      if (slack.x > 1) st.crop.x = Math.max(0, Math.min(1, drag.cx - (e.clientX - drag.x) / slack.x));
      if (slack.y > 1) st.crop.y = Math.max(0, Math.min(1, drag.cy - (e.clientY - drag.y) / slack.y));
      layout();
    };
    const endDrag = () => { if (!drag) return; drag = null; document.body.classList.remove("photo-drag"); onChange(true); };
    box.addEventListener("pointerup", endDrag); box.addEventListener("pointercancel", endDrag); box.addEventListener("lostpointercapture", endDrag);
    box.relayout = layout;
    return box;
  }
  // Seção "Framing" do Export (decisão do dono, 2026-11-03, protótipo W1): proporção + Same size (pedaço 1);
  // o alinhamento das fotos (referências, Move/Size/Rotate) vem no pedaço 2
  // O que acontece em "As shot" com proporções misturadas (decisão do dono, 2026-11-04: cobrir a sequência e o
  // lenticular, com o ícone de alerta âmbar)
  const MIXED_EFFECT = '"As shot" keeps each photo as it is: the sequence will jump (black bands come and go), and in the lenticular print the subject changes size between photos. Choose a ratio to give every photo the same frame.';
  function mixedWarn(text) {
    const d = el("div", "export-note exp-warn mixed-warn");
    const ic = el("span", "mixed-warn-icon"); ic.innerHTML = icon("alert"); ic.setAttribute("aria-hidden", "true");
    d.append(ic, el("span", "", text));
    return d;
  }
  function framingRows(session, st, box, rerender) {
    cropLoad(session, st);
    const info = ratioInfoCached(session.name);
    const locked = framingLocked(session);
    const r = row("Aspect ratio");
    const seg = segmented(ratioOptions(session.name, st), st.crop.ratio, (v) => { st.crop.ratio = v; cropShare(session, st); rerender(); },
      () => (locked ? FRAMING_LOCKED_WHY : ""));
    if (locked) seg.classList.add("locked-ctl");
    // As proporções e, coladas nelas, os dois botões da orientação (protótipo aprovado em 2026-11-11)
    const group = el("span", "ratio-group");
    group.append(seg, orientControl(session, st, locked, (v) => { st.crop.orient = v; cropShare(session, st); rerender(); }));
    r.appendChild(group);
    { const keep = keepShown(session.name, st); if (keep != null) r.appendChild(el("span", "export-keep", "keeps " + keep + "%")); }
    box.appendChild(r);
    // Resolução com câmeras diferentes (decisão D; protótipo E, confirmado em 2026-11-27)
    {
      const rr = row("Resolution"); rr.id = "exportResRow";
      const resSeg = resSegment(session, st, (v) => { if (locked || v === (st.crop.res === "low" ? "low" : "high")) return; st.crop.res = v; cropShare(session, st); rerender(); }, locked);
      rr.appendChild(resSeg);
      rr.appendChild(enlargedTag(session, st));
      box.appendChild(rr);
    }
    if (locked) {
      // No lugar do aviso das proporções: por que está travado e como destravar
      const cur = sessions.find((x) => x.name === session.name) || session;
      const lrN = Object.values(editingBySession[session.name] || {}).filter((x) => x === "lr").length;
      const note = el("div", "lock-note");
      note.innerHTML = LOCK_SVG;
      const text = el("div", "");
      const psN = (cur.photos || []).filter((p) => p.psOpen).length;  // abertas no Photoshop, ainda não salvas
      text.appendChild(el("b", "", lrN || (psN && !cur.edited) ? "Framing locked" : "Framing locked."));
      text.appendChild(document.createTextNode(lrN
        ? " while this session is in Lightroom Classic (the " + plural(lrN, "photo", "photos") + " went with " + framingWords(st, session.name) + "). Finish there (Export to Stillpoint or Cancel editing), or click Done editing in step 2 · Edit."
        : psN && !cur.edited
        ? " while " + plural(psN, "photo of this session is", "photos of this session are") + " in Photoshop, not saved yet (" + (psN === 1 ? "it" : "they") + " went with " + framingWords(st, session.name) + "). Save there, or click Cancel in the Photoshop box of step 2 · Edit."
        : " " + plural(cur.edited, "photo of this session was", "photos of this session were") + " edited with this framing (" + framingWords(st, session.name) + "). To change it, revert " + (cur.edited === 1 ? "it to the original" : "them to the originals") + " in step 2 · Edit (Revert to original…): the framing unlocks when no photo is edited."));
      text.appendChild(document.createElement("br"));
      const go = button("Go to 2 Edit", () => goExportStep(2), { title: "Open step 2 · Edit on this session" });
      go.classList.add("btn-small");
      text.appendChild(go);
      note.appendChild(text);
      box.appendChild(note);
    } else if (info && info.mixed && st.crop.ratio === "asshot" && !sessionAligned(session, st)) box.appendChild(mixedWarn("Mixed ratios · " + ratioText(info).replace(/^Camera/, "camera") + " " + MIXED_EFFECT));
    else if (info && info.mixed) box.appendChild(el("div", "export-note", "Mixed ratios · " + ratioText(info).replace(/^Camera/, "camera") + " Every photo goes through the same frame, so nothing jumps."));
    // A sessão nasceu com a proporção salva no Align cameras (protótipo E, aprovado em 2026-11-26)
    { const rig = rigOf(session); if (!locked && rig && (rig.ratio === "asshot" || RATIOS[rig.ratio])) { const n = el("div", "export-note", "Aspect ratio and resolution start from Align cameras. Changing them here applies to this session only."); n.id = "exportRigNote"; box.appendChild(n); } }
    addTip(box, "The shape every export gets: converted photos, the sequence and the lenticular print (Fill) are cut to it; the originals are never cropped. " +
      "One crop for the whole session, and every converted photo comes out with the same pixel size.", "Aspect ratio");
    addTip(box, RES_TIP, "Resolution");
    // Position: só para sessão sem alinhamento próprio das fotos (com ele, cada foto se move no Align photos)
    if (st.crop.ratio !== "asshot" && !sessionAligned(session, st)) {
      const pos = row("Position");
      const dots = el("div", "crop-dots");
      const names = ["Top left", "Top", "Top right", "Left", "Center", "Right", "Bottom left", "Bottom", "Bottom right"];
      [0, 0.5, 1].forEach((y, yi) => [0, 0.5, 1].forEach((x, xi) => {
        const d = el("button", "crop-dot" + (Math.abs(x - st.crop.x) < 0.01 && Math.abs(y - st.crop.y) < 0.01 ? " on" : "")); d.type = "button"; d.title = names[yi * 3 + xi];
        if (locked) d.disabled = true;
        d.addEventListener("click", () => { st.crop.x = x; st.crop.y = y; cropShare(session, st); rerender(); });
        dots.appendChild(d);
      }));
      if (locked) dots.classList.add("locked-ctl");
      pos.append(dots, el("span", "export-note-inline", "Or drag the photo in the preview. One crop for the whole session."));
      box.appendChild(pos);
    }
  }
  // =================== Alinhamento das fotos (pedaço 2 do Framing) ===================
  // Cada foto pode ser movida, redimensionada e girada sobre as outras ("Align photos", no Export). Unidades: pixels
  // do original (dx, dy), fração do tamanho (scale) e graus (rot, sentido horário). Guardado em session.json
  // ("align": "arquivo:dx,dy,scale,rot;..."); os originais não mudam; o programa aplica na exportação (Converted,
  // Sequence e Lenticular Fill) e corta tudo ao "quadro comum" (o que todas as fotos cobrem depois do ajuste).
  const photoSizes = {};  // "sessão/arquivo" → Promise<{ w, h }> (tamanho real da foto, pelo programa)
  function photoSizeOf(sessionName, file) {
    const key = sessionName + "/" + file;
    if (!photoSizes[key]) {
      photoSizes[key] = (typeof window.photoSize === "function" ? window.photoSize(sessionName, file) : Promise.resolve(null))
        .then((r) => (r && r.width > 0 ? { w: r.width, h: r.height } : null)).catch(() => null);
    }
    return photoSizes[key];
  }
  // Ícones do Flip: a foto (triângulo de contorno) e ela espelhada (triângulo cheio) dos dois lados de um eixo tracejado
  const FLIP_SVG = {
    h: '<svg width="30" height="22" viewBox="0 0 22 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M11 .5v15" stroke-dasharray="2 2"/><path d="M8.5 3v10H2.5z"/><path d="M13.5 3v10h6z" fill="currentColor"/></svg>',
    v: '<svg width="30" height="22" viewBox="0 0 22 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2 8h18" stroke-dasharray="2 2"/><path d="M6 6h10V1.5z"/><path d="M6 10h10v4.5z" fill="currentColor"/></svg>',
    // os dois sentidos num ícone só (a marca da miniatura): os dois eixos, a foto num canto e ela espelhada no canto oposto
    hv: '<svg width="30" height="22" viewBox="0 0 22 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M11 .5v15M2 8h18" stroke-dasharray="2 2"/><path d="M8.5 6V1.5L3 6z"/><path d="M13.5 10v4.5L19 10z" fill="currentColor"/></svg>',
  };
  let alignPrefs = { prev: true, next: true, opacity: 0.6 };
  try { Object.assign(alignPrefs, JSON.parse(localStorage.getItem("stillpoint.alignPrefs") || "{}") || {}); } catch (e) {}
  function saveAlignPrefs() { try { localStorage.setItem("stillpoint.alignPrefs", JSON.stringify(alignPrefs)); } catch (e) {} }
  // base: o tamanho escolhido pela pessoa; scale: o tamanho em uso (o base, ou mais, quando o giro obriga a crescer
  // para continuar cobrindo a área útil; volta ao base conforme o giro é desfeito)
  // flip: o espelhamento da foto (Align photos › Flip; pedido do dono, 2026-11-11): 1 = na horizontal, 2 = na vertical,
  // 3 = as duas. A foto é espelhada nela mesma, antes do tamanho, do giro e do deslocamento. Não conta como ajuste de
  // posição: uma foto só espelhada continua seguindo a posição do recorte (alignIsIdentity não olha o flip).
  const ALIGN_ID = () => ({ dx: 0, dy: 0, scale: 1, rot: 0, base: 1, flip: 0 });
  function alignFlip(a) { return (a && a.flip) | 0; }
  // Âncora da foto (decisão do dono, 2026-11-26: N2, presa à foto): o ponto em volta do qual Size e Rotate agem,
  // em frações da foto (0 a 1). Sem âncora posta, vale a de partida: o centro do canvas no Export, a marca do meio
  // da haste no Align cameras.
  function alignAnchored(a) { return !!a && a.ax >= 0 && a.ax <= 1 && a.ay >= 0 && a.ay <= 1; }
  function alignBlank(a) { return alignIsIdentity(a) && !alignFlip(a); }  // nem ajuste nem espelhamento: não é guardada
  function flipCss(flip) { return flip ? " scale(" + (flip & 1 ? -1 : 1) + ", " + (flip & 2 ? -1 : 1) + ")" : ""; }
  function alignIsIdentity(a) { return !a || (Math.abs(a.dx) < 1e-6 && Math.abs(a.dy) < 1e-6 && Math.abs(a.scale - 1) < 1e-9 && Math.abs(a.rot) < 1e-9); }
  // O editor do Align photos também serve ao passo 3 do Align cameras (forma B, decisão do dono em 2026-11-22):
  // ali as fotos são as do alinhamento, os valores de partida são os da haste e nada é gravado na sessão. Quem
  // monta isso põe em st.rigStep: { items, sizes, photo(file, size), changed(), stickOf(file), top(top, ...) }.
  function alignSizeOf(session, st, file) { return st && st.rigStep ? Promise.resolve(st.rigStep.sizes[file] || null) : photoSizeOf(session.name, file); }
  function alignItemsOf(session, st) { return st && st.rigStep ? st.rigStep.items : sessionItems(session).filter((i) => i.previewable); }
  function alignLoad(session, st) {
    if (st.rigStep) { if (!st.align.loaded) { st.align.loaded = true; st.align.host = ""; st.align.byFile = {}; } return; }
    // O alinhamento também muda por fora desta janela: o recorte ajustado no Lightroom Classic vira o alinhamento da
    // foto quando a editada chega, e volta ao de antes quando ela sai (decisão do dono, 2026-11-10). Lê de novo quando
    // o texto que o app manda muda (e não é o que esta janela acabou de gravar).
    const cur = sessions.find((x) => x.name === session.name) || session;
    const host = String(cur.align || "");
    if (st.align.loaded) {
      if (host === st.align.host) return;
      st.align.host = host;
      // (o texto que chega pode ser um que esta janela gravou há instantes, com a pessoa já um passo à frente: não é
      // uma mudança de fora, e reler aqui desfazia o último ajuste e apagava passos do ⌘Z; teste do dono, 2026-11-11)
      if (host === alignText(st) || (alignSent[session.name] || []).includes(host)) return;
    }
    // (mudança que veio do app, não desta janela: não vira um passo do ⌘Z do Export)
    if (st.align.loaded) expSnap = null;
    st.align.loaded = true;
    st.align.host = host;
    st.align.byFile = {}; st.align.canvas = null;
    host.split(";").forEach((item) => {
      const colon = item.lastIndexOf(":");
      if (colon <= 0) return;
      const [dx, dy, scale, rot, base, flip, ax, ay] = item.slice(colon + 1).split(",").map(Number);
      // (o canvas escolhido pela pessoa vem como uma "foto" de nome @canvas: centro em px e fração do tamanho)
      if (item.slice(0, colon) === "@canvas") { if (scale > 0.01 && scale <= 1.000001) st.align.canvas = { cx: dx || 0, cy: dy || 0, k: Math.min(1, scale) }; return; }
      const one = { dx: dx || 0, dy: dy || 0, scale: scale > 0 ? scale : 1, rot: rot || 0, base: base > 0 ? base : (scale > 0 ? scale : 1), flip: (flip | 0) & 3 };
      if (ax >= 0 && ax <= 1 && ay >= 0 && ay <= 1) { one.ax = ax; one.ay = ay; }  // âncora da foto (frações da foto)
      st.align.byFile[item.slice(0, colon)] = one;
    });
  }
  function alignText(st) {
    return Object.keys(st.align.byFile).filter((f) => !alignBlank(st.align.byFile[f]))
      .map((f) => { const a = st.align.byFile[f]; return f + ":" + a.dx.toFixed(2) + "," + a.dy.toFixed(2) + "," + a.scale.toFixed(5) + "," + a.rot.toFixed(3) + "," + (a.base || a.scale).toFixed(5) + (alignFlip(a) || alignAnchored(a) ? "," + alignFlip(a) : "") + (alignAnchored(a) ? "," + a.ax.toFixed(4) + "," + a.ay.toFixed(4) : ""); })
      .concat(canvasSet(st) ? ["@canvas:" + st.align.canvas.cx.toFixed(2) + "," + st.align.canvas.cy.toFixed(2) + "," + st.align.canvas.k.toFixed(5) + ",0.000," + st.align.canvas.k.toFixed(5)] : []).join(";");
  }
  // Canvas escolhido pela pessoa (ferramenta "Resize canvas"; decisão do dono, 2026-11-26): um pedaço do canvas
  // calculado, na mesma proporção: k = fração do tamanho (nunca acima de 1: nenhuma foto é ampliada, a saída fica com
  // menos pixels), cx/cy = o centro dele, em px, a partir do centro do canvas calculado
  function canvasSet(st) { const c = st && st.align && st.align.canvas; return !!c && c.k > 0.01 && (c.k < 1 - 1e-9 || Math.abs(c.cx) > 1e-6 || Math.abs(c.cy) > 1e-6); }
  function canvasRect(base, c) {
    const w = Math.max(16, base.w * Math.min(1, c.k)), h = Math.max(16, base.h * Math.min(1, c.k));
    return { x: Math.max(base.x, Math.min(base.x + base.w - w, c.cx - w / 2)), y: Math.max(base.y, Math.min(base.y + base.h - h, c.cy - h / 2)), w, h, base };
  }
  const alignSent = {};  // por sessão: os últimos textos de alinhamento que esta janela mandou gravar
  function alignSave(session, st) {
    if (st.rigStep) { st.rigStep.changed(); return; }
    const text = alignText(st);
    const sent = alignSent[session.name] || (alignSent[session.name] = []);
    sent.push(text); if (sent.length > 40) sent.shift();
    session.align = text;
    if (typeof window.setSessionAlign === "function") window.setSessionAlign(session.name, text);
    // (Align photos aberto: "Back to automatic" acende quando há ajuste da pessoa por cima do alinhamento do rig)
    const back = $("alignBackAuto");
    if (back && typeof rigTouched === "function") back.disabled = !rigTouched(st);
    if (!$("exportSettings").classList.contains("aligning")) exp.rigMarks = null;
    if (typeof exp.rigMarks === "function") exp.rigMarks();
    if (typeof alignKeepsShow === "function") alignKeepsShow(session, st);
  }
  function alignOf(st, file) { return st.align.byFile[file] || ALIGN_ID(); }  // só lê: uma foto sem ajuste não ganha entrada
  // Alinhamento em uso: só com uma proporção escolhida (decisão do dono, 2026-11-04, opção B: "As shot" é sempre como
  // saiu; o alinhamento guardado volta a valer quando se escolhe uma proporção)
  // Revisto em 2026-11-04 (decisão do dono): só a sessão com proporções misturadas precisa de uma proporção para
  // alinhar; numa sessão toda igual, "As shot" já é uma forma só (o canvas é a própria foto) e o alinhamento vale.
  function sessionMixed(session) { const r = ratioInfoCached(session.name); return !!(r && r.mixed); }
  function needsRatio(session, st) { cropLoad(session, st); return st.crop.ratio === "asshot" && sessionMixed(session); }
  function sessionAligned(session, st) { alignLoad(session, st); cropLoad(session, st); return !needsRatio(session, st) && Object.keys(st.align.byFile).some((f) => !alignBlank(st.align.byFile[f])); }
  // "Align photos" com "As shot": pede uma proporção antes (a escolhida aparece depois na tela de alinhamento)
  // Escolher: a sessão passa a essa proporção e a tela "Align photos" abre nela (vinda da aba Framing ou de outra
  // sessão, já dentro de "Align photos"). Cancel: nada muda. ⌘Z desfaz a escolha e volta para onde estava; ⇧⌘Z abre
  // a tela de novo.
  function askRatioForAlign(session, st, rerender) {
    const fromActive = exp.active, fromAligning = !!exp.aligning, fromPhoto = exp.photo;
    const info = ratioInfoCached(session.name);
    const suggest = info && info.suggest && RATIO_ORDER.includes(info.suggest) ? info.suggest : "";
    const choose = (r) => {
        ui.dialogOverlay.classList.add("hidden");
        expTrack();  // o que estava antes da escolha
        st.crop.ratio = r; cropShare(session, st);
        exp.active = session.name; if (fromActive !== session.name) exp.photo = 0; exp.aligning = true;
        renderExport();
        expTrack();
        const top = history.undo[history.undo.length - 1];
        if (top && top.exportWin && !top.alignRatio) {
          const u0 = top.undo, r0 = top.redo;
          top.alignRatio = true;
          top.label = "Ratio " + r + " for Align photos";
          top.undo = () => { const r = u0(); if (r === false) return false; exp.active = fromActive; exp.photo = fromPhoto; exp.aligning = fromAligning; renderExport(); };
          top.redo = () => r0();  // o lugar guardado já é "Align photos" na sessão escolhida
        }
    };
    const box = el("div", "ratio-others");
    box.appendChild(el("span", "ratio-others-label", suggest ? "Other ratios" : "Ratio for the alignment"));
    RATIO_ORDER.filter((r) => r !== suggest).forEach((r) => {
      const b = el("button", "btn btn-small ratio-chip btn-secondary"); b.type = "button";
      b.appendChild(document.createTextNode(r + " "));
      if (info && info.keep && info.keep[r] != null) b.appendChild(el("span", "dim", "· keeps " + info.keep[r] + "%"));
      b.addEventListener("click", () => choose(r));
      box.appendChild(b);
    });
    // A sugerida (a que perde menos) é o botão verde, ao lado direito do Cancel (decisão do dono, 2026-11-04)
    const buttons = [{ label: "Cancel" }];
    if (suggest) buttons.push({ label: "Use " + suggest + (info.keep && info.keep[suggest] != null ? " · keeps " + info.keep[suggest] + "%" : ""), primary: true, onClick: () => choose(suggest) });
    dialog("Choose a ratio first",
      "Aligning moves and rotates the photos, so they need one frame in the same shape: \"As shot\" keeps each photo as the camera made it and cannot be aligned. Choose the ratio the alignment will use; you can change it later in Align photos.",
      buttons, box);
  }
  // A foto (w×h, com o seu tamanho e giro, centrada em dx,dy) cobre inteiro o retângulo reto r? Conferência exata
  // pelos quatro cantos de r levados ao espaço da foto (a mesma conta do programa, Export::Covers)
  function photoCovers(w, h, a, r) {
    const rad = a.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad), eps = 0.01;
    return [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].every(([px, py]) => {
      const x = px - a.dx, y = py - a.dy;
      const ux = (x * cs + y * sn) / a.scale, uy = (-x * sn + y * cs) / a.scale;
      return Math.abs(ux) <= w / 2 + eps && Math.abs(uy) <= h / 2 + eps;
    });
  }
  // Resolução em rig com câmeras diferentes (decisão D do dono, 2026-11-26; regra do sensor inteiro, 2026-11-27).
  // Antes de tudo a cena é igualada: cada foto é levada a uma medida comum, "o lado maior que o sensor inteiro teria
  // em 3:2" (16:9 gravado na câmera corta em cima e embaixo, 4:3 e 1:1 cortam nos lados: a medida não muda com o corte).
  // A medida comum é a da câmera de maior resolução ("high", o padrão: as menores são ampliadas) ou a da menor ("low").
  // Com todas as fotos do mesmo tamanho, nada muda. A mesma conta do programa (Export::SensorRef, ComputeCommonFrame).
  function sensorRef(sz) { const L = Math.max(sz.w, sz.h), S = Math.min(sz.w, sz.h); return Math.max(L, 1.5 * S); }
  function sceneRef(items, sizes, st) {
    let hi = 0, lo = 1e18;
    items.forEach((item) => { const sz = sizes[item.file]; if (!sz) return; const r = sensorRef(sz); hi = Math.max(hi, r); lo = Math.min(lo, r); });
    return hi > 0 ? (st && st.crop.res === "low" ? lo : hi) : 0;
  }
  // O tamanho com que a foto entra para a cena ficar igual à das outras (1 com todas as câmeras iguais)
  function sceneScale(sz, frame) { const ref = frame && frame.ref; return ref > 0 ? ref / sensorRef(sz) : 1; }
  // As fotos da sessão têm resoluções diferentes (a cena precisa ser igualada mesmo sem proporção nem alinhamento)?
  function unevenSizes(items, sizes) {
    let hi = 0, lo = 1e18;
    items.forEach((item) => { const sz = sizes[item.file]; if (!sz) return; const r = sensorRef(sz); hi = Math.max(hi, r); lo = Math.min(lo, r); });
    if (!(hi > 0 && hi - lo > 0.5)) return false;
    // (só com todas as fotos na mesma forma, como o programa: com formas diferentes e "As shot" cada foto sai como é)
    let first = 0, same = true;
    items.forEach((item) => { const sz = sizes[item.file]; if (!sz) return; const r = sz.w / sz.h; if (!first) first = r; else if (Math.abs(r - first) > 0.02) same = false; });
    return same;
  }
  // O canvas (centro em 0,0): a interseção das fotos com a cena igualada e, com proporção escolhida, o maior
  // retângulo nessa proporção que cabe nela. Mover, redimensionar ou girar uma foto não muda o canvas (a mesma
  // conta do programa, Export::ComputeCommonFrame)
  function commonFrame(items, sizes, st) {
    const ref = sceneRef(items, sizes, st);
    let left = -1e18, top = -1e18, right = 1e18, bottom = 1e18;
    items.forEach((item) => {
      const sz = sizes[item.file]; if (!sz) return;
      const k = ref / sensorRef(sz);
      left = Math.max(left, -sz.w * k / 2); right = Math.min(right, sz.w * k / 2);
      top = Math.max(top, -sz.h * k / 2); bottom = Math.min(bottom, sz.h * k / 2);
    });
    let cw = right - left, ch = bottom - top;
    const r = st && st.crop.ratio !== "asshot" ? RATIOS[st.crop.ratio] : 0;
    // (a orientação escolhida manda; sem escolha, a do quadro que as fotos deixam: foto em pé fica em pé)
    if (r && cw > 0 && ch > 0) { const o = st.crop.orient, t = (o ? o === "h" : cw >= ch) ? r : 1 / r; if (cw / ch > t) cw = ch * t; else ch = cw / t; }
    if (cw < 16 || ch < 16) return null;
    const full = { x: -cw / 2, y: -ch / 2, w: cw, h: ch, ref };
    // (com canvas escolhido: o pedaço; "base" leva o calculado, para as fotos que a pessoa não mexeu)
    if (!canvasSet(st)) return full;
    const cut = canvasRect(full, st.align.canvas); cut.ref = ref; return cut;
  }
  // O menor tamanho (a partir de from) com que a foto w×h, nessa posição e giro, cobre o retângulo r; 0 se nem 20× basta
  function minCoverOf(w, h, al, from, r) {
    if (photoCovers(w, h, Object.assign({}, al, { scale: from }), r)) return from;
    let lo = from, hi = 20;
    if (!photoCovers(w, h, Object.assign({}, al, { scale: hi }), r)) return 0;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (photoCovers(w, h, Object.assign({}, al, { scale: mid }), r)) hi = mid; else lo = mid; }
    return hi;
  }
  // O que vale para uma foto na tela e na exportação: sem ajuste da pessoa (entrada igual à identidade), ela fica
  // centrada no menor tamanho que cobre o canvas, com a posição do recorte (posX/posY) repartindo a folga; com ajuste,
  // o que a pessoa fez, com o tamanho em uso nunca abaixo do necessário
  function effectiveAlign(sz, al, frame, st) {
    if (alignIsIdentity(al)) {
      frame = frame.base || frame;  // (foto não mexida: fica como ficaria sem canvas escolhido; ele só corta)
      // (entra no tamanho que iguala a cena, sceneScale; é o "100%" dela)
      const eq = sceneScale(sz, frame), base = { dx: 0, dy: 0, scale: eq, rot: 0, base: eq };
      const need = minCoverOf(sz.w, sz.h, base, eq, frame) || eq;
      return { dx: (0.5 - st.crop.x) * (sz.w * need - frame.w), dy: (0.5 - st.crop.y) * (sz.h * need - frame.h), scale: need, rot: 0, base: eq, flip: alignFlip(al) };
    }
    const need = minCoverOf(sz.w, sz.h, al, Math.max(0.05, al.base || al.scale), frame);
    return Object.assign({}, al, { scale: need ? Math.max(al.scale, need) : al.scale });
  }

  // =================== Alinhamento automático no Export (etapa 21, parte 4; Align photos opção B) ===================
  // A sessão guarda o alinhamento das câmeras que valia quando foi fotografada (session.rigAlign: por câmera, mover,
  // girar e tamanho, em frações da foto). No Export isso vira o alinhamento de cada foto (os mesmos quatro valores do
  // Align photos), e a pessoa ajusta por cima. Não destrutivo: "Back to automatic" volta ao do rig; "None" tira tudo.
  // Todas as fotos recebem o mesmo fator a mais de tamanho, o menor com que todas cobrem o canvas: assim nenhuma é
  // ampliada sozinha (o que desfaria o alinhamento) e as bordas vazias ficam de fora.
  function rigOf(session) {
    if (session && session.rigDraft) return session.rigDraft;  // (passo 3 do Align cameras: o alinhamento ainda não guardado)
    const cur = sessions.find((x) => x.name === session.name) || session;
    return cur.rigAlign && Array.isArray(cur.rigAlign.cameras) && cur.rigAlign.cameras.length ? cur.rigAlign : null;
  }
  function alignModeOf(session, st) {
    if (session && session.rigDraft) return "rig";
    const cur = sessions.find((x) => x.name === session.name) || session;
    const m = (st && st.align.mode) || cur.alignMode || "";
    return rigOf(session) ? (m === "none" ? "none" : "rig") : "none";
  }
  const rigEntryText = (a) => (a ? [a.dx.toFixed(2), a.dy.toFixed(2), a.scale.toFixed(5), a.rot.toFixed(3)].join(",") : "");
  // O alinhamento do rig para cada foto da sessão ({ arquivo: {dx, dy, scale, rot, base} }); null se não der
  function rigCompute(session, st) {
    const rig = rigOf(session);
    const items = alignItemsOf(session, st);
    if (!rig || !items.length) return Promise.resolve(null);
    return Promise.all(items.map((it) => alignSizeOf(session, st, it.file))).then((list) => {
      const sizes = {};
      items.forEach((it, k) => { if (list[k]) sizes[it.file] = list[k]; });
      const frame = commonFrame(items, sizes, st);
      if (!frame) return null;
      const raw = {};
      items.forEach((it) => {
        const sz = sizes[it.file], cam = it.files[0] && it.files[0].camera;
        const r = rig.cameras.find((c) => c.camera === cam);
        if (!sz || !r || !(r.scale > 0)) return;
        // a receita: mover (px da foto), girar e mudar o tamanho em volta do centro → onde fica o centro da foto
        const rad = r.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad), mx = r.dx * sz.w, my = r.dy * sz.h;
        raw[it.file] = { dx: r.scale * (mx * cs - my * sn), dy: r.scale * (mx * sn + my * cs), scale: r.scale, rot: r.rot, sz };
      });
      const files = Object.keys(raw);
      if (!files.length) return null;
      const covers = (k) => files.every((f) => { const a = raw[f]; return photoCovers(a.sz.w, a.sz.h, { dx: a.dx * k, dy: a.dy * k, scale: a.scale * k, rot: a.rot }, frame); });
      let lo = 0.2, hi = 20;
      if (!covers(hi)) return null;
      for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (covers(mid)) hi = mid; else lo = mid; }
      const out = {};
      files.forEach((f) => { const a = raw[f]; out[f] = { dx: a.dx * hi, dy: a.dy * hi, scale: a.scale * hi, rot: a.rot, base: a.scale * hi }; });
      return out;
    });
  }
  // Conferência do alinhamento do rig, nos detalhes técnicos da Activity (Show technical details), ao entrar no Align
  // photos: para cada câmera, o tamanho da foto em que foi alinhada e o da foto da sessão, onde ficaram as três
  // marcas, o comprimento da haste que ela vê e o tamanho que a receita manda. "Haste alinhada" (haste × tamanho) tem
  // de dar o mesmo número em todas as câmeras. Serve para investigar fotos que saem de tamanhos diferentes (dono,
  // 2026-11-24); não muda nada no que o programa faz.
  function rigDiag(session, st) {
    const rig = rigOf(session);
    if (!rig || !st) return;
    const items = sessionItems(session).filter((i) => i.previewable);
    Promise.all(items.map((it) => photoSizeOf(session.name, it.file))).then((list) => {
      log("Rig alignment check · " + session.name + " · saved " + (rig.savedAt || "?") + " · Alignment: " + (alignModeOf(session, st) || "none"), "tech");
      items.forEach((it, k) => {
        const sz = list[k], cam = it.files[0] && it.files[0].camera, r = rig.cameras.find((c) => c.camera === cam), a = st.align.byFile[it.file];
        if (!r) { log(pad(it.order || k + 1) + " " + cam + " · not in the rig alignment", "tech"); return; }
        const m = (r.marks || []).map((q) => [q[0] * r.width, q[1] * r.height]);
        let pole = 0, mid = 0;
        if (m.length === 3) {
          const vx = m[2][0] - m[0][0], vy = m[2][1] - m[0][1];
          pole = Math.hypot(vx, vy);
          mid = pole > 0 ? ((m[1][0] - m[0][0]) * vx + (m[1][1] - m[0][1]) * vy) / (pole * pole) : 0;
        }
        log(pad(it.order || k + 1) + " " + cam + " · aligned on " + r.width + "×" + r.height + " · photo " + (sz ? sz.w + "×" + sz.h : "?") + " · " + it.file.split(".").pop() +
          " · marks " + m.map((q) => Math.round(q[0]) + "," + Math.round(q[1])).join(" / ") + " · pole " + pole.toFixed(0) + " px · middle at " + (mid * 100).toFixed(1) + "%" +
          " · rig size " + (+r.scale).toFixed(4) + " rot " + (+r.rot).toFixed(2) + " · aligned pole " + (pole * r.scale).toFixed(0) + " px · Size now " + (a ? (a.scale * 100).toFixed(1) : "100.0"), "tech");
      });
    });
  }
  // Põe o alinhamento do rig nas fotos que estão no automático (sem ajuste da pessoa) e guarda; all: em todas
  // (Back to automatic). Devolve Promise<true> se mudou algo.
  function rigApply(session, st, all) {
    alignLoad(session, st); cropLoad(session, st);
    const key = st.crop.ratio + "/" + (st.crop.orient || "") + "/" + (st.crop.res || "") + "/" + (rigOf(session) || {}).savedAt;
    return rigCompute(session, st).then((auto) => {
      if (!auto) return false;
      const old = st.align.auto || {};
      let changed = false;
      Object.keys(auto).forEach((f) => {
        const cur = st.align.byFile[f];
        if (!all && cur && !alignIsIdentity(cur) && rigEntryText(cur) !== old[f] && rigEntryText(cur) !== rigEntryText(auto[f])) return;  // ajuste da pessoa: fica
        const next = Object.assign({}, auto[f], { flip: alignFlip(cur) }, alignAnchored(cur) ? { ax: cur.ax, ay: cur.ay } : {});
        if (!cur || rigEntryText(cur) !== rigEntryText(next)) changed = true;
        st.align.byFile[f] = next;
      });
      st.align.auto = {};
      Object.keys(auto).forEach((f) => { st.align.auto[f] = rigEntryText(auto[f]); });
      st.align.rigKey = key;
      if (changed) alignSave(session, st);
      return changed;
    });
  }
  // Quanto das fotos sobra depois do canvas e do alinhamento (média, 0 a 1); null se não der para medir
  function keepsFrom(session, st, sizes) {
    const items = alignItemsOf(session, st), frame = commonFrame(items, sizes, st);
    if (!frame) return null;
    let sum = 0, n = 0;
    items.forEach((it) => {
      const sz = sizes[it.file]; if (!sz) return;
      const a = effectiveAlign(sz, alignOf(st, it.file), frame, st);
      sum += Math.min(1, (frame.w * frame.h) / (a.scale * a.scale * sz.w * sz.h)); n += 1;
    });
    return n ? sum / n : null;
  }
  function alignKeeps(session, st) {
    const items = alignItemsOf(session, st);
    return Promise.all(items.map((it) => alignSizeOf(session, st, it.file))).then((list) => {
      const sizes = {};
      items.forEach((it, k) => { if (list[k]) sizes[it.file] = list[k]; });
      return keepsFrom(session, st, sizes);
    });
  }
  // Resolução (decisão D do dono, 2026-11-26): as fotos ampliadas mais de 25% (pela câmera de maior resolução, pelo
  // alinhamento ou à mão), com o número da câmera e quanto. Lista vazia = nada a avisar.
  const ENLARGE_WARN = 1.25;
  // Os tamanhos reais das fotos da sessão, guardados: quem desenha a tela usa na hora (sem piscar a cada desenho;
  // teste do dono, 2026-11-27) e, na primeira vez, é avisado quando chegam (then)
  const sizesCache = {};
  function sizesNow(session, st, then) {
    const items = alignItemsOf(session, st), key = items.map((it) => it.file).join("|");
    let c = sizesCache[session.name];
    if (c && c.key === key && c.sizes) return c.sizes;
    if (!(c && c.key === key)) {
      c = sizesCache[session.name] = { key, sizes: null, waiters: [] };
      const mine = c;
      Promise.all(items.map((it) => alignSizeOf(session, st, it.file))).then((list) => {
        const sizes = {};
        items.forEach((it, k) => { if (list[k]) sizes[it.file] = list[k]; });
        mine.sizes = sizes;
        const w = mine.waiters; mine.waiters = [];
        w.forEach((f) => { try { f(); } catch (e) {} });
      }).catch(() => {});
    }
    if (then) c.waiters.push(then);
    return null;
  }
  // As câmeras desta sessão têm resoluções diferentes? (null: ainda não se sabe)
  function resUneven(session, st, then) {
    const sizes = sizesNow(session, st, then);
    if (!sizes) return null;
    let hi = 0, lo = 1e18;
    Object.keys(sizes).forEach((f) => { const r = sensorRef(sizes[f]); hi = Math.max(hi, r); lo = Math.min(lo, r); });
    return hi > 0 && hi - lo > 0.5;
  }
  function enlargedFrom(session, st, sizes) {
    const items = alignItemsOf(session, st), frame = commonFrame(items, sizes, st), out = [];
    if (!frame) return out;
    items.forEach((it, k) => {
      const sz = sizes[it.file]; if (!sz) return;
      const a = effectiveAlign(sz, alignOf(st, it.file), frame, st);
      if (a.scale > ENLARGE_WARN + 1e-6) out.push({ order: it.order || k + 1, pct: Math.round((a.scale - 1) * 100) });
    });
    return out;
  }
  const RES_OPTIONS = [["high", "Highest camera"], ["low", "Lowest camera"]];
  const RES_TIP = "With cameras of different resolutions, the output takes the size of the highest camera (the smaller photos are enlarged) or of the lowest (every photo keeps its sharpness; the output has fewer pixels). With every camera at the same resolution there is nothing to choose.";
  // A etiqueta âmbar da ampliação (curta, sem quebrar a linha: pedido do dono, 2026-11-27; o detalhe por câmera fica
  // na caixa dela). Com os tamanhos já guardados sai pronta; senão entra escondida e aparece quando chegam (then).
  function enlargedTag(session, st, then) {
    const t = el("span", "al-chip al-uneven res-enlarged hidden"); t.id = st.rigStep ? "csAlignEnlarged" : "exportEnlarged";
    const fill = (sizes) => {
      const list = enlargedFrom(session, st, sizes);
      if (!list.length) return false;
      const top = Math.max(...list.map((x) => x.pct));
      t.textContent = list.length === 1 ? "Camera " + pad(list[0].order) + " enlarged " + top + "%" : list.length + " cameras enlarged";
      t.dataset.itip = list.map((x) => "Camera " + pad(x.order) + ": enlarged " + x.pct + "%").join(" · ") + ". This counts everything that makes a photo bigger: matching a camera of lower resolution, the alignment and what was adjusted by hand. A photo enlarged more than 25% looks softer than the others. " +
        (st.crop.res === "low" ? "" : "With Lowest camera in Resolution no photo is enlarged to match the others; the output has fewer pixels.");
      t.classList.remove("hidden");
      return true;
    };
    const sizes = sizesNow(session, st, () => { if (!t.isConnected) return; if (!fill(sizesNow(session, st) || {})) t.remove(); if (then) then(); });
    if (sizes && !fill(sizes)) return document.createComment("no enlarged photo");
    return t;
  }
  // A linha Resolution: sempre à vista, desligada quando todas as câmeras têm a mesma resolução (decisão do dono,
  // 2026-11-27)
  function resSegment(session, st, onPick, locked) {
    const seg = segmented(RES_OPTIONS, st.crop.res === "low" ? "low" : "high", onPick);
    const off = (on) => seg.querySelectorAll("button").forEach((b) => { b.disabled = on; });
    const known = resUneven(session, st, () => { if (seg.isConnected && !locked) off(resUneven(session, st) !== true); });
    off(known !== true);
    if (locked) seg.classList.add("locked-ctl");
    return seg;
  }
  const KEEP_WARN = 0.8;  // abaixo disto, aviso em âmbar (decisão do dono, 2026-11-16, opção B)
  function alignKeepsShow(session, st) {
    // (a janela do Align cameras, depois de usada, fica com um "alignKeeps" guardado: procurar na tela certa, senão
    // o "Keeps" do Export não aparecia depois de um Align cameras na mesma abertura do programa)
    const node = document.querySelector((st.rigStep ? "#csAlign" : "#exportSettings") + " #alignKeeps") || $("alignKeeps");
    if (!node) return;
    // (com os tamanhos já guardados o texto e o arranjo da linha saem no mesmo desenho: sem isto a linha aparecia um
    // instante com as etiquetas por extenso antes de encolher; gravação do dono, 2026-11-27)
    const known = sizesNow(session, st);
    (known ? { then: (f) => f(keepsFrom(session, st, known)) } : alignKeeps(session, st)).then((v) => {
      if (!node.isConnected && !known) return;
      const low = v != null && v < KEEP_WARN && alignModeOf(session, st) === "rig";
      node.textContent = v == null ? "" : "Keeps " + Math.round(v * 100) + (st.rigStep ? "% of each photo" : "% of the photos");
      node.classList.toggle("warn", low);
      node.dataset.full = node.textContent; node.dataset.short = v == null ? "" : "Keeps " + Math.round(v * 100) + "%";
      if (st.rigStep) { alCompactTop(); if (!known) setTimeout(alCompactTop, 0); } else expAlignTopFit();
      node.removeAttribute("title");
      // (explicação na caixa padrão do app, com o cursor de ajuda; pedido do dono, 2026-11-26)
      node.dataset.itip = KEEPS_TIP + (low && st.rigStep ? "This alignment cuts a lot of each photo: the cameras are far from each other's framing. To keep more, go back, fix the cameras and fire again." : low ? "The alignment cuts a lot of the photos. To keep more, fix the cameras in Camera settings › Test shot › Align cameras and shoot again." : "");
    });
  }
  const KEEPS_TIP = "How much of each photo ends up in the final image, on average. To line the photos up, each one is moved, rotated and resized, and the canvas is the area that all of them still cover: what falls outside it is cut. The closer the cameras are to the same framing, the higher this number. ";
  // Linha de cima do Align photos do Export em janela estreita: nada quebra em várias linhas; sem lugar, primeiro o
  // "Keeps" fica só com o número, depois o texto da esquerda perde o "← → other photos" (gravação do dono, 2026-11-26)
  function expAlignTopFit() {
    const top = document.querySelector("#exportSettings.aligning .export-scope");
    if (!top) return;
    const keeps = top.querySelector("#alignKeeps"), where = top.querySelector(".align-where");
    if (where && !where.dataset.full) where.dataset.full = where.textContent;
    if (keeps && keeps.dataset.full) keeps.textContent = keeps.dataset.full;
    if (where) where.textContent = where.dataset.full;
    const over = () => top.scrollWidth > top.clientWidth + 1;
    if (over() && keeps && keeps.dataset.short) keeps.textContent = keeps.dataset.short;
    if (over() && where) where.textContent = where.dataset.full.split(" · ")[0];
  }
  window.addEventListener("resize", expAlignTopFit);
  // A mesma conta para a receita das câmeras, antes de haver sessão (passo Save do Align cameras): quanto sobra das
  // fotos se elas forem exportadas na proporção em que saíram. cams: [{ w, h, dx, dy, rot, scale }] (dx, dy em frações)
  function rigKeeps(cams) {
    const items = cams.map((c, i) => ({ file: String(i) })), sizes = {};
    cams.forEach((c, i) => { sizes[String(i)] = { w: c.w, h: c.h }; });
    const frame = commonFrame(items, sizes, null);
    if (!frame) return null;
    const raw = cams.map((c) => { const rad = c.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad), mx = c.dx * c.w, my = c.dy * c.h;
      return { dx: c.scale * (mx * cs - my * sn), dy: c.scale * (mx * sn + my * cs), scale: c.scale, rot: c.rot, w: c.w, h: c.h }; });
    const covers = (k) => raw.every((a) => photoCovers(a.w, a.h, { dx: a.dx * k, dy: a.dy * k, scale: a.scale * k, rot: a.rot }, frame));
    let lo = 0.2, hi = 20;
    if (!covers(hi)) return null;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (covers(mid)) hi = mid; else lo = mid; }
    return raw.reduce((sum, a) => sum + Math.min(1, (frame.w * frame.h) / (a.scale * hi * a.scale * hi * a.w * a.h)), 0) / raw.length;
  }
  function rigModeSave(session, st, mode) {
    st.align.mode = mode;
    const cur = sessions.find((x) => x.name === session.name) || session;
    if (cur.alignMode === mode) return;
    cur.alignMode = mode; session.alignMode = mode;
    if (typeof window.setSessionAlignMode === "function") window.setSessionAlignMode(session.name, mode);
  }
  // Alguma foto com ajuste da pessoa por cima do automático?
  function rigTouched(st) {
    const auto = st.align.auto;
    // (espelhada também conta: "Back to automatic" tira o espelhamento; decisão do dono, 2026-11-26)
    return !!auto && Object.keys(auto).some((f) => rigEntryText(st.align.byFile[f]) !== auto[f] || !!alignFlip(st.align.byFile[f]));
  }
  // Mantém as sessões do Export com o alinhamento do rig em dia: na primeira vez, e quando a proporção muda (o fator
  // comum de tamanho depende do canvas). Chamado ao abrir o Export e a cada desenho da tela.
  function rigRefreshAll(after) {
    exportable().forEach((session) => {
      const st = settingsFor(session.name);
      if (!rigOf(session) || framingLocked(session)) return;
      alignLoad(session, st); cropLoad(session, st);
      if (alignModeOf(session, st) !== "rig" || needsRatio(session, st) || st.align.rigBusy) return;
      const key = st.crop.ratio + "/" + (st.crop.orient || "") + "/" + (st.crop.res || "") + "/" + rigOf(session).savedAt;
      if (st.align.rigKey === key) return;
      // A pessoa trocou a proporção ou a resolução (não é a primeira conta desta sessão): a troca vira já o passo do
      // ⌘Z, e o alinhamento refeito entra no mesmo passo (antes a conta apagava o passo: com Rig, a troca não era
      // desfeita; teste do dono, 2026-11-27)
      let step = null;
      if (st.align.rigKey !== undefined) { const n = history.undo.length; expTrack(); if (history.undo.length > n || (n && history.undo[n - 1].exportWin && history.undo[n - 1].after === expSnap)) step = history.undo[history.undo.length - 1]; }
      st.align.rigBusy = true;
      rigApply(session, st, false).then((changed) => {
        st.align.rigBusy = false;
        st.align.rigKey = key;  // (mesmo sem dar para calcular: não tenta de novo a cada desenho)
        rigModeSave(session, st, "rig");
        if (step && history.undo[history.undo.length - 1] === step) {
          const now = expSnapshot(), where = step.where;
          step.after = now;
          step.redo = () => { if ($("exportOverlay").classList.contains("hidden")) return false; Object.assign(exp, where); return expApply(now); };
          expSnap = now;
          if (changed && after) after(session);
          return;
        }
        if (changed) { expSnap = null; if (after) after(session); }
      }).catch(() => { st.align.rigBusy = false; st.align.rigKey = key; });
    });
  }

  // A foto como sai na exportação: cortada ao canvas (com a proporção) e com o alinhamento da sessão. Montada num
  // canvas a partir da prévia; guardada por foto e Framing. Sem proporção nem alinhamento, a própria prévia.
  const framedCache = new Map();
  // O espelhamento que vale para a foto agora: como o alinhamento, só quando a exportação usa o canvas (uma proporção
  // escolhida, ou a sessão toda na mesma forma)
  function flipInUse(session, st, file) {
    alignLoad(session, st); cropLoad(session, st);
    return sessionAligned(session, st) || st.crop.ratio !== "asshot" ? alignFlip(alignOf(st, file)) : 0;
  }
  // A imagem espelhada, sem mais nada (a editada do Lightroom, e as fotos do passo 2 do Export, que aparecem inteiras)
  function mirroredUrl(url, flip, maxPx) {
    if (!flip || !url) return Promise.resolve(url);
    const px = maxPx || 1600, key = ["flip", url, flip, px].join("|");
    if (framedCache.has(key)) return framedCache.get(key);
    const p = new Promise((done) => {
      const im = new Image();
      im.onload = () => {
        const k = Math.min(1, px / Math.max(im.naturalWidth, im.naturalHeight, 1));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
        const ctx = c.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.translate(c.width / 2, c.height / 2); ctx.scale(flip & 1 ? -1 : 1, flip & 2 ? -1 : 1);
        ctx.drawImage(im, -c.width / 2, -c.height / 2, c.width, c.height);
        let out = url; try { out = c.toDataURL("image/jpeg", 0.9); } catch (e) {}
        done(out);
      };
      im.onerror = () => done(url);
      im.src = url;
    });
    framedCache.set(key, p);
    return p;
  }
  // orig: url é da foto original (passo 1 do Export), então é recortada mesmo quando a sessão mostra as editadas
  function framedUrl(session, items, st, item, url, maxPx, orig) {
    const px = maxPx || 1600;
    cropLoad(session, st); alignLoad(session, st);
    const plain = st.crop.ratio === "asshot" && !sessionAligned(session, st);  // (só há o que fazer com resoluções diferentes)
    // A editada que veio do Lightroom já vem com o recorte (ele foi junto no Edit in Lightroom Classic): não corta de novo
    const cur = sessions.find((x) => x.name === session.name) || session;
    const ph = cur.photos && cur.photos.find((x) => x.file === item.file);
    if (!orig && cur.inProject && cur.showEdited !== false && ph && ph.edited) {
      // (o Lightroom recebe a foto sem espelhar e a devolve assim: o espelhamento é posto aqui; decisão do dono, 2026-11-11)
      return mirroredUrl(url, flipInUse(session, st, item.file), px);
    }
    const key = [session.name, item.file, cropKey(st), st.crop.res || "", st.crop.x, st.crop.y, alignText(st), px, orig ? "o" : ""].join("|");
    if (framedCache.has(key)) return framedCache.get(key);
    const p = Promise.all(items.map((it) => photoSizeOf(session.name, it.file).then((sz) => [it.file, sz]))).then((pairs) => {
      const sizes = {}; pairs.forEach(([f, sz]) => { if (sz) sizes[f] = sz; });
      if (plain && !unevenSizes(items, sizes)) return url;
      const sz = sizes[item.file], frame = sz && commonFrame(items, sizes, st);
      if (!frame) return url;
      return new Promise((done) => {
        const im = new Image();
        im.onload = () => {
          const al = effectiveAlign(sz, alignOf(st, item.file), frame, st);
          const k = Math.min(1, px / Math.max(frame.w, frame.h));
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(frame.w * k)); c.height = Math.max(1, Math.round(frame.h * k));
          const ctx = c.getContext("2d");
          ctx.imageSmoothingQuality = "high";
          ctx.translate(c.width / 2, c.height / 2);  // o canvas tem o centro em 0,0
          ctx.translate(al.dx * k, al.dy * k);
          ctx.rotate(al.rot * Math.PI / 180);
          ctx.scale(al.scale, al.scale);
          if (alignFlip(al)) ctx.scale(al.flip & 1 ? -1 : 1, al.flip & 2 ? -1 : 1);
          ctx.drawImage(im, -sz.w * k / 2, -sz.h * k / 2, sz.w * k, sz.h * k);
          let out = url; try { out = c.toDataURL("image/jpeg", 0.9); } catch (e) {}
          done(out);
        };
        im.onerror = () => done(url);
        im.src = url;
      });
    });
    framedCache.set(key, p);
    return p;
  }

  // A tela "Align photos" dentro da janela do Export (protótipo X2, 2026-11-03): prévia grande com as referências
  // tingidas por cima, a fileira de miniaturas embaixo e, numa coluna à direita, References, This photo, Common frame e
  // Aspect ratio/Position. Arrastar move a foto, a roda redimensiona, ⌥ + roda gira, ← → trocam de foto, ⌘ + setas
  // movem 1 px (⇧ 10).
  function alignScreen(session, items, st, outer, rows, top, rerender) {
    alignLoad(session, st); cropLoad(session, st);
    const rigStep = st.rigStep || null;
    // Passo 3 do Align cameras, "Play the sequence": toca aqui mesmo, sem trocar de tela. Enquanto toca, saem as
    // fotos de referência por cima e some o que o guia "Handles and what is outside the canvas" esconde
    // (pedido do dono, 2026-11-25)
    const pl = rigStep || expPlay(session, items, rerender);  // (o tocador: o do passo 3 ou o do Export)
    const playing = !!pl.playing();
    const photoUrl = (file, size) => (rigStep ? rigStep.photo(file, size) : sessionPhotoOriginal(session.name, file, size));
    const goPhoto = rigStep ? rerender : photoRerender;
    const REF_COLORS = { prev: "#4da3ff", next: "#ff8a3d" };
    const n = items.length;
    let cur = Math.max(0, Math.min(n - 1, exp.photo || 0));
    const item = items[cur];
    top.innerHTML = "";
    // Sem "Back to Framing" aqui: sair é pelo "Done aligning" do rodapé ou pelo Esc (decisão do dono, 2026-11-04)
    const where = el("span", "align-where", rigStep ? "Camera " + pad(item.order || cur + 1) + " of " + pad(n) + " · ← → other cameras" : "Photo " + pad(item.order || cur + 1) + " of " + pad(n) + " · ← → other photos");
    top.appendChild(where);
    // Passo 3 do Align cameras: quanto sobra de cada foto, tocar a sequência e a volta aos valores da haste
    if (rigStep) {
      const boxA = el("span", "align-auto");
      const keeps = el("span", "align-keeps"); keeps.id = "alignKeeps";
      boxA.appendChild(keeps);
      rigStep.top(boxA);
      top.appendChild(boxA);
      alignKeepsShow(session, st);
    }
    // Alignment (opção B do protótipo): de onde vem o alinhamento desta sessão, e a volta ao automático
    if (!rigStep) {
      const rig = rigOf(session), mode = alignModeOf(session, st);
      const boxA = el("span", "align-auto");
      boxA.appendChild(el("span", "align-auto-label", "Alignment"));
      const sel = document.createElement("select");
      sel.className = "cs-sel"; sel.id = "alignModeSel";
      if (rig) sel.appendChild(new Option("Rig · " + alWhen(rig.savedAt), "rig"));
      sel.appendChild(new Option("None", "none"));
      sel.value = mode;
      sel.disabled = !rig;
      sel.title = rig ? "Rig: the camera alignment that was saved when this session was shot. None: the photos as they came out." : "This session was shot without a camera alignment (Camera settings › Test shot › Align cameras).";
      sel.addEventListener("change", () => {
        expTrack();
        if (sel.value === "none") {
          rigModeSave(session, st, "none");
          Object.keys(st.align.byFile).forEach((f) => { const flip = alignFlip(st.align.byFile[f]); if (flip) st.align.byFile[f] = Object.assign(ALIGN_ID(), { flip }); else delete st.align.byFile[f]; });
          st.align.auto = null; st.align.rigKey = "";
          alignSave(session, st); expTrack(); rerender();
        } else {
          rigModeSave(session, st, "rig");
          st.align.rigKey = "";
          rigApply(session, st, true).then(() => { expTrack(); rerender(); });
        }
      });
      boxA.appendChild(sel);
      appSelect(sel);
      if (rig && mode === "rig") {
        const back = button("Back to automatic", () => { expTrack(); st.align.byFile = {}; rigApply(session, st, true).then((changed) => { if (!changed) alignSave(session, st); expTrack(); rerender(); }); }, { kind: "btn-link", title: "Drops your adjustments and goes back to the alignment of the rig" });
        back.id = "alignBackAuto";
        back.disabled = !rigTouched(st);
        boxA.appendChild(back);
      }
      const keeps = el("span", "align-keeps"); keeps.id = "alignKeeps";
      boxA.insertBefore(keeps, boxA.firstChild);
      top.appendChild(boxA);
      alignKeepsShow(session, st);
    }
    rows.classList.add("hidden");
    const wrap = el("div", "align-wrap");
    const left = el("div", "align-left");
    const keepPanel = alignScreen.panelScroll || 0;  // a coluna é redesenhada a cada mudança: mantém a rolagem
    const stage = el("div", "export-preview align-stage");
    const layers = el("div", "align-layers");
    const common = el("div", "align-common");
    const ratio = el("div", "crop-frame align-ratio");
    // Caixa de transformação sobre a foto atual: cantos redimensionam (em volta do centro), a alça de cima gira,
    // o meio move (como arrastar a prévia)
    const box = el("div", "align-box");
    const handles = {};
    ["tl", "tr", "bl", "br"].forEach((c) => { handles[c] = el("div", "align-handle align-handle-" + c); box.appendChild(handles[c]); });
    const rotLine = el("div", "align-rot-line"); const rotHandle = el("div", "align-rot-handle");
    box.append(rotLine, rotHandle);
    let tagText = pad(item.order || cur + 1) + " · Drag to move · scroll to zoom · hold space and drag to pan · ⌥ scroll to rotate · Ctrl scroll to pan up or down (with ⌥, sideways) · ⌘ arrows 1 px (⇧ 10)";
    const tag = el("span", "crop-tag", tagText);
    const wait = el("div", "align-wait", "Measuring the photos…");
    stage.append(layers, common, ratio, box, tag, wait);
    left.appendChild(stage);
    // ---- Barra de ferramentas e guias, dentro da foto grande (decisões do dono, 2026-11-24) ----
    // Ferramentas (uma por vez): Pointer é como sempre foi (o mouse muda conforme onde está); as outras fazem uma coisa
    // só, arrastando em qualquer lugar. Guias (cada uma liga e desliga por si, com a faixa acesa ao lado, forma C3):
    // o "+" no meio do canvas, e os cabos junto com o que está fora do canvas. A barra some como o Activity na tela
    // cheia e volta quando o mouse chega perto da borda esquerda; escondida, fica um puxador com uma seta (forma H4).
    // (a letra entre parênteses é o atalho: as mesmas do Photoshop onde existe igual)
    const TOOLS = [["pointer", "toolPointer", "Select: move, resize or rotate, depending on where the mouse is (V)", "v"],
      ["handles", "toolPointer", "Direct select: resize by the corners and rotate by the top handle; dragging anywhere else does nothing (A)", "a"], ["move", "toolMove", "Move the photo (M)", "m"],
      ["rotate", "toolRotate", "Rotate the photo (R)", "r"], ["scale", "toolScale", "Resize the photo (S)", "s"],  ["pan", "toolPan", "Move the view: the photo stays where it is (H)", "h"],
      ["zoom", "toolZoom", "Zoom the view: click to zoom in, " + (navigator.platform.indexOf("Mac") >= 0 ? "⌥" : "Alt") + " + click to zoom out (Z)", "z"]];
    if (!TOOLS.some((t) => t[0] === alignPrefs.tool)) alignPrefs.tool = "pointer";
    // Grupos, como no Illustrator (decisão do dono, 2026-11-26): um botão por grupo, mostrando a última ferramenta
    // usada dele; com mais de uma, um triângulo no canto de baixo à direita, e segurar o botão esquerdo ou clicar
    // com o direito abre a lista. As ferramentas novas de tamanho (canvas, todas as fotos) entram no grupo do Resize.
    const TOOL_GROUPS = [["pointer", "handles"], ["move"], ["rotate"], ["scale"], ["pan"], ["zoom"]];
    const TOOL_NAMES = { pointer: "Select", handles: "Direct select", move: "Move", rotate: "Rotate", scale: "Resize photo", pan: "Hand", zoom: "Zoom" };
    if (!alignPrefs.groupTool) alignPrefs.groupTool = {};
    const groupOf = (key) => TOOL_GROUPS.findIndex((g) => g.includes(key));
    const shownIn = (gi) => { const g = TOOL_GROUPS[gi]; return g.includes(alignPrefs.tool) ? alignPrefs.tool : g.includes(alignPrefs.groupTool[gi]) ? alignPrefs.groupTool[gi] : g[0]; };
    const pickTool = (key) => { alignPrefs.tool = key; alignPrefs.groupTool[groupOf(key)] = key; saveAlignPrefs(); closeFly(); paintTools(); };
    let fly = null, flyFrom = null;  // (flyFrom: o botão que abriu a lista pelo teclado; o foco volta para ele)
    const closeFly = () => {
      if (!fly) return;
      const back = flyFrom && fly.contains(document.activeElement) ? flyFrom : null;
      fly.remove(); fly = null; flyFrom = null;
      document.removeEventListener("pointerdown", flyOutside, true); window.removeEventListener("keydown", flyKey, true);
      if (back && back.isConnected) back.focus();  // (o Tab continua de onde estava; pedido do dono, 2026-11-27)
    };
    const flyOutside = (e) => { if (fly && !fly.contains(e.target)) closeFly(); };
    const flyKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeFly(); return; }
      // Aberta pelo teclado: Tab e as setas andam entre as ferramentas da lista
      if (!fly || !flyFrom || e.metaKey || e.ctrlKey || e.altKey || !["Tab", "ArrowDown", "ArrowUp"].includes(e.key)) return;
      const list = [...fly.querySelectorAll("button")], i = list.indexOf(document.activeElement), back = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey);
      e.preventDefault(); e.stopImmediatePropagation();
      (i < 0 ? list[0] : list[(i + (back ? -1 : 1) + list.length) % list.length]).focus();
    };
    const openFly = (gi, btn) => {
      closeFly();
      fly = el("div", "align-flyout"); fly.id = "alignFlyout";
      TOOL_GROUPS[gi].forEach((key) => {
        const t = TOOLS.find((x) => x[0] === key);
        const b = el("button", "align-fly-item" + (alignPrefs.tool === key ? " on" : ""));
        b.type = "button"; b.dataset.tool = key;
        b.innerHTML = icon(t[1], 18);
        b.append(el("span", "align-fly-name", TOOL_NAMES[key]), el("span", "align-fly-key", t[3].toUpperCase()));
        b.addEventListener("click", () => pickTool(key));
        b.addEventListener("pointerup", (e) => { if (fly && fly.dataset.held) pickTool(key); });  // (segurar, arrastar até o item e soltar)
        fly.appendChild(b);
      });
      stage.appendChild(fly);
      const sr = stage.getBoundingClientRect(), r = btn.getBoundingClientRect();
      fly.style.left = Math.round(r.right - sr.left + 8) + "px";
      fly.style.top = Math.round(Math.max(6, Math.min(r.top - sr.top, stage.clientHeight - fly.offsetHeight - 6))) + "px";
      setTimeout(() => { document.addEventListener("pointerdown", flyOutside, true); window.addEventListener("keydown", flyKey, true); }, 0);  // (na janela: antes dos Esc do resto do app)
    };
    const cross = el("div", "align-cross");
    ratio.appendChild(cross);
    const tools = el("div", "align-tools");
    tools.id = "alignTools";
    const toolBtns = {};
    const paintTools = (first) => {
      stage.dataset.tool = alignPrefs.tool;
      TOOL_GROUPS.forEach((g, gi) => {
        const b = toolBtns[gi], key = shownIn(gi), t = TOOLS.find((x) => x[0] === key);
        if (b.dataset.tool !== key) { b.dataset.tool = key; b.innerHTML = icon(t[1], 18); }
        b.title = t[2] + (g.length > 1 ? ". Hold or right-click for " + g.filter((k) => k !== key).map((k) => TOOL_NAMES[k]).join(", ") : "");
        b.classList.toggle("on", alignPrefs.tool === key); b.setAttribute("aria-pressed", alignPrefs.tool === key ? "true" : "false");
      });
      cross.classList.toggle("hidden", alignPrefs.cross === false);
      stage.classList.toggle("clean", alignPrefs.edges === false);
      guideBtns.cross.classList.toggle("on", alignPrefs.cross !== false);
      guideBtns.edges.classList.toggle("on", alignPrefs.edges !== false);
      guideBtns.cross.title = "Center cross: " + (alignPrefs.cross !== false ? "on" : "off");
      guideBtns.edges.title = "Handles and what is outside the canvas: " + (alignPrefs.edges !== false ? "on" : "off");
      if (!first && exp.alignLayout) exp.alignLayout();
    };
    TOOL_GROUPS.forEach((g, gi) => {
      const b = el("button", "align-tool" + (g.length > 1 ? " has-more" : ""));
      b.type = "button"; b.dataset.group = g.join(" ");
      let hold = 0, opened = false;
      b.addEventListener("click", () => { if (opened) { opened = false; return; } pickTool(shownIn(gi)); });
      if (g.length > 1) {
        // Pelo teclado (pedido do dono, 2026-11-27): Enter ou espaço no botão abre a lista para escolher entre as
        // ferramentas do grupo; Esc fecha e o foco fica no botão
        b.keyAct = (key) => {
          if (key !== "Enter" && key !== " ") return false;
          openFly(gi, b); flyFrom = b;
          document.documentElement.classList.add("kbd-focus");
          const cur = fly && (fly.querySelector(".align-fly-item.on") || fly.querySelector("button")); if (cur) cur.focus();
          return true;
        };
        // Segurar o botão esquerdo abre a lista (solta em cima de um item para escolher); o botão direito também abre
        b.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          opened = false;
          hold = setTimeout(() => { opened = true; openFly(gi, b); if (fly) fly.dataset.held = "1"; try { b.releasePointerCapture(e.pointerId); } catch (x) {} }, 350);
        });
        const cancel = () => { clearTimeout(hold); if (fly) setTimeout(() => { if (fly) delete fly.dataset.held; }, 0); };
        b.addEventListener("pointerup", cancel); b.addEventListener("pointerleave", () => clearTimeout(hold));
        document.addEventListener("pointerup", function up() { if (!b.isConnected) { document.removeEventListener("pointerup", up); return; } cancel(); });
        b.addEventListener("contextmenu", (e) => { e.preventDefault(); clearTimeout(hold); openFly(gi, b); });
      }
      toolBtns[gi] = b; tools.appendChild(b);
    });
    tools.appendChild(el("span", "align-tools-sep"));
    const guideBtns = {};
    [["cross", "plus"], ["edges", "guideEdges"]].forEach(([key, ic]) => {
      const b = el("button", "align-guide");
      b.type = "button"; b.dataset.guide = key; b.innerHTML = icon(ic, 18);
      b.addEventListener("click", () => { alignPrefs[key] = alignPrefs[key] === false; saveAlignPrefs(); paintTools(); });
      guideBtns[key] = b; tools.appendChild(b);
    });
    // Edição global (decisão do dono, 2026-11-26; protótipo G2): desligada por padrão; ligada (laranja), toda
    // mudança feita numa foto vale para todas, como a mesma mudança em volta de uma âncora só, presa ao canvas
    tools.appendChild(el("span", "align-tools-sep"));
    const allBtn = el("button", "align-tool align-all-btn"); allBtn.type = "button";
    allBtn.innerHTML = '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="2.5" y="6.5" width="9" height="9"/><path d="M5.5 6.5v-3h10v10h-4"/></svg>';
    allBtn.addEventListener("click", () => { exp.alignAll = !exp.alignAll; paintAll(); });
    tools.appendChild(allBtn);
    // A barra fica sempre no lugar, apagada; com o mouse na área dela, acende (forma G4, escolha do dono em
    // 2026-11-26, depois de experimentar a metade para fora; antes havia um puxador com seta)
    stage.append(tools);
    // Perto da borda esquerda (ou em cima da barra) ela aparece; longe, some depois de um instante
    // A barra aparece com o mouse na borda esquerda (ou no puxador) e começa a sumir assim que ele sai da área dela
    // (pedido do dono, 2026-11-24: sem espera; o sumiço é que é mais lento, no CSS)
    const toolsNear = (near) => { alignScreen.toolsNear = near; stage.classList.toggle("tools-near", near); };
    if (alignScreen.toolsNear) stage.classList.add("tools-near");  // (a tela é refeita a cada mudança: a barra fica como estava)
    const TOOLS_PAD = 10;
    stage.addEventListener("pointermove", (e) => {
      const r = stage.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
      const top = tools.offsetTop - tools.offsetHeight / 2;  // (a barra fica centrada na altura: top 50% e meia altura para cima)
      const inBar = x < tools.offsetLeft + tools.offsetWidth + TOOLS_PAD && y > top - TOOLS_PAD && y < top + tools.offsetHeight + TOOLS_PAD;
      toolsNear(inBar);
    });
    stage.addEventListener("pointerleave", () => toolsNear(false));
    // Foto grande baixa (janela com pouca altura): a barra se reorganiza em mais colunas em vez de perder botões
    // (pedido do dono, 2026-11-25)
    const fitTools = () => {
      const avail = stage.clientHeight - 20;
      if (avail <= 0) return;
      for (let cols = 1; cols <= 5; cols += 1) { tools.style.setProperty("--cols", cols); if (tools.offsetHeight <= avail) break; }
    };
    paintTools(true);
    exp.alignToolKey = (letter) => { const t = TOOLS.find((x) => x[3] === letter); if (!t) return false; pickTool(t[0]); return true; };
    // Fileira de miniaturas, com um ponto da cor da referência
    const stripScroll = el("div", "export-strip-scroll");
    const strip = el("ul", "export-strip");
    stripScroll.appendChild(strip);
    const refIndex = { prev: cur - 1, next: cur + 1 };
    const mixedInfo = ratioInfoCached(session.name);
    items.forEach((it, k) => {
      const li = el("li", "frame" + (k === cur ? " selected" : ""));
      li.innerHTML = '<div class="frame-img"><img alt=""><span class="frame-badge"></span></div>';
      li.querySelector(".frame-badge").textContent = pad(it.order || k + 1);
      li.dataset.file = it.file;
      ["prev", "next"].forEach((key) => { if (alignPrefs[key] && refIndex[key] === k && k !== cur) { const dot = el("span", "align-refdot"); dot.style.background = REF_COLORS[key]; li.appendChild(dot); } });
      if (rigStep ? rigStep.touched(it.file) : !alignBlank(st.align.byFile[it.file])) li.classList.add("aligned");
      // Espelhada: a miniatura aparece espelhada, com a marca do sentido no canto (protótipo aprovado, 2026-11-11)
      const flipOf = alignFlip(st.align.byFile[it.file]);
      if (flipOf) {
        li.querySelector("img").style.transform = flipCss(flipOf).trim();
        const mark = el("span", "frame-flip");
        // (um ícone só, qualquer que seja o sentido: com dois, a marca encostava na etiqueta da proporção; decisão do
        // dono, 2026-11-11, opção A do protótipo)
        mark.innerHTML = flipOf === 3 ? FLIP_SVG.hv : flipOf & 1 ? FLIP_SVG.h : FLIP_SVG.v;
        mark.title = "Flipped " + (flipOf === 3 ? "both ways" : flipOf & 1 ? "left to right" : "top to bottom");
        li.querySelector(".frame-img").appendChild(mark);
      }
      // Proporções misturadas: a mesma marca da tela principal (borda tracejada âmbar e a proporção no canto)
      if (mixedInfo && mixedInfo.mixed && mixedInfo.marked.includes(it.group)) { li.classList.add("ratio-warn"); li.appendChild(el("span", "frame-ratio", mixedInfo.byGroup[it.group] || "")); }
      photoUrl(it.file, 320).then((url) => { if (url) li.querySelector("img").src = url; });
      li.addEventListener("click", () => { exp.photo = k; goPhoto(); });
      strip.appendChild(li);
    });
    // Alinhamento diferente do rig (decisão do dono, 2026-11-26: protótipos B e C juntos): com "Rig" escolhido, o
    // seletor diz "· edited" e fica âmbar; a miniatura de cada foto mexida ganha um quadrado ao lado do número e a
    // palavra "Edited" embaixo. Refeito a cada mudança guardada (alignSave).
    const rigMode = !rigStep && !!rigOf(session) && alignModeOf(session, st) === "rig";
    const rigEdited = (file, cur) => { const auto = st.align.auto; return rigMode && !!auto && file in auto && (rigEntryText(cur || st.align.byFile[file]) !== auto[file] || !!alignFlip(cur || st.align.byFile[file])); };
    stripScroll.classList.toggle("rig-marks", rigMode);
    exp.rigMarks = () => {
      let any = false;
      [...strip.children].forEach((li) => {
        const on = rigEdited(li.dataset.file);
        any = any || on;
        li.classList.toggle("rig-edited", on);
        const badge = li.querySelector(".frame-badge");
        let dot = badge && badge.querySelector(".frame-edit-dot"), word = li.querySelector(".frame-edited");
        if (on && badge && !dot) badge.appendChild(el("i", "frame-edit-dot"));
        if (!on && dot) dot.remove();
        if (word) word.remove();  // (a palavra "Edited" embaixo da miniatura saiu a pedido do dono, 2026-11-27: fica o ponto)
      });
      const sel = $("alignModeSel");
      if (sel && sel.options[0] && sel.options[0].value === "rig") {
        if (!sel.dataset.base) sel.dataset.base = sel.options[0].textContent;
        sel.options[0].textContent = sel.dataset.base + (any ? " · edited" : "");
        sel.classList.toggle("edited", any && sel.value === "rig");
      }
      expAlignTopFit();
    };
    exp.rigMarks();
    expAlignTopFit();
    // Passo 3 do Align cameras: a câmera não conectada aparece na fileira, no lugar dela, sem foto e sem alinhamento
    if (rigStep) rigStep.gone().forEach((g) => {
      const li = el("li", "frame gone");
      li.innerHTML = '<div class="frame-img"><span class="frame-badge"></span><span class="frame-gone">Not connected</span></div>';
      li.querySelector(".frame-badge").textContent = pad(g.order);
      li.title = "Camera " + pad(g.order) + " is not connected: no alignment";
      li.dataset.order = String(g.order);
      const k = items.findIndex((it) => (it.order || 0) > g.order);
      strip.insertBefore(li, k < 0 ? null : [...strip.children].filter((x) => !x.classList.contains("gone"))[k]);
    });
    const slot = el("div", "export-strip-slot"); slot.appendChild(stripScroll); left.appendChild(slot);
    exp.keyNav = (d) => { const k = ((cur + d) % n + n) % n; if (k === cur) return; exp.photo = k; goPhoto(); };  // (dá a volta: da última para a primeira e o contrário; pedido do dono, 2026-11-27)
    wrap.appendChild(left);

    // Coluna de controles
    const panel = el("div", "align-panel");
    const block = (title, extra) => { const b = el("div", "align-block"); if (title) { const h = el("h3", "", title); if (extra) h.appendChild(extra); b.appendChild(h); } panel.appendChild(b); return b; };
    const refs = block("References");
    // Opacidade: uma barra por referência; a barra "All" move as três juntas (decisão do dono, 2026-11-03)
    if (!alignPrefs.op) alignPrefs.op = {};
    const opOf = (key) => (alignPrefs.op[key] != null ? alignPrefs.op[key] : alignPrefs.opacity);
    const slider = (value, onInput) => {
      const r = el("div", "align-opacity");
      const inp = document.createElement("input"); inp.type = "range"; inp.className = "noct-range"; inp.min = "5"; inp.max = "100"; inp.value = String(Math.round(value * 100));
      const val = el("span", "align-opval", inp.value + "%");
      inp.addEventListener("input", () => { val.textContent = inp.value + "%"; onInput((+inp.value) / 100); layout(); });
      inp.addEventListener("change", saveAlignPrefs);
      r.append(inp, val);
      return { row: r, input: inp, val };
    };
    const refSliders = {};
    // Ordem (decisão do dono, 2026-11-03): Previous photo, Current photo (#n, a própria foto, sem caixa), Next photo.
    // Cada uma com a sua barra de opacidade; a barra da Current photo move as três juntas, e mexer numa referência a
    // desprende até a próxima vez que a da Current photo for usada. Nas pontas, a referência que não existe fica
    // desativada.
    const refRow = (key, label, k) => {
      const isCur = key === "cur";
      const off = !isCur && (k < 0 || k >= n);
      const r = el("div", "align-ref" + (off ? " dimmed" : "") + (isCur ? " align-ref-me" : ""));
      const head = el(isCur ? "div" : "label", "align-ref-head");
      if (!isCur) {
        const c = document.createElement("input"); c.type = "checkbox"; c.className = "cs-check"; c.checked = !!alignPrefs[key]; c.disabled = off;
        c.addEventListener("change", () => { alignPrefs[key] = c.checked; saveAlignPrefs(); rerender(); });
        head.appendChild(c);
      }
      const sw = el("span", "align-sw" + (isCur ? " align-sw-me" : "")); if (!isCur) sw.style.background = REF_COLORS[key];
      head.append(sw, document.createTextNode(label), el("span", "align-who", isCur ? pad(item.order || cur + 1) : !off ? pad(items[k].order || k + 1) : "none"));
      const sl = slider(isCur ? alignPrefs.opacity : opOf(key), (v) => {
        // Cada barra mexe só na sua foto (pedido do dono, 2026-11-16; antes a da Current photo movia as três)
        if (isCur) {
          ["prev", "next"].forEach((o) => { if (alignPrefs.op[o] == null) alignPrefs.op[o] = alignPrefs.opacity; });
          alignPrefs.opacity = v;
        } else alignPrefs.op[key] = v;
      });
      sl.input.title = isCur ? "Opacity of the current photo only" : "Opacity of this reference only";
      sl.input.disabled = off;
      if (!isCur) refSliders[key] = sl;
      r.append(head, sl.row);
      refs.appendChild(r);
    };
    refRow("prev", "Previous photo", cur - 1);
    refRow("cur", "Current photo", cur);
    refRow("next", "Next photo", cur + 1);

    const self = block("This photo", el("span", "align-cur", pad(item.order || cur + 1)));
    // Cópia de trabalho: só vai para a sessão (e para o desfazer) quando a pessoa termina uma mudança (save)
    const a = Object.assign({}, alignOf(st, item.file));
    const fields = {};
    // Trava (como o Lightroom ao girar): a foto nunca deixa de cobrir a área útil — o quadro da proporção (ou o quadro
    // comum, sem proporção) como está no começo do gesto. Um passo que descobriria parte dela é recusado.
    let lockRect = null;
    const lockStart = () => { lockRect = usefulRect(); };
    // O menor tamanho (a partir de from) com que a foto cobre a área útil nessa posição e giro; null se nem 4× basta
    const minCoverScale = (cand, from) => {
      if (covers(pin(Object.assign({}, cand, { scale: from })))) return from;
      let lo = from, hi = Math.min(20, from * 4);
      if (!covers(pin(Object.assign({}, cand, { scale: hi })))) return null;
      for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (covers(pin(Object.assign({}, cand, { scale: mid })))) hi = mid; else lo = mid; }
      return hi;
    };
    const covers = (cand) => {
      const sz = sizes[item.file]; if (!sz || !lockRect) return true;
      // A área útil de referência não depende do tamanho desta foto: para a trava, ela é calculada com a foto no base
      return photoCovers(sz.w, sz.h, cand, lockRect);
    };
    // Tenta aplicar uma mudança; se descobrir a área útil, mantém o que havia (nos movimentos, tenta cada eixo)
    // A âncora em uso, em px da foto a partir do centro dela; null = o centro da foto (nada a corrigir)
    // Edição global: a âncora é uma só, um ponto do canvas (começa no centro); as âncoras das fotos ficam guardadas
    const globalP = () => {
      const fr = usefulRect(); if (!fr) return { x: 0, y: 0 };
      const q = exp.alignAllAnchor || { x: 0.5, y: 0.5 };
      return { x: fr.x + fr.w * Math.max(0, Math.min(1, q.x)), y: fr.y + fr.h * Math.max(0, Math.min(1, q.y)) };
    };
    const anchorFrac = () => {
      if (exp.alignAll && sizes[item.file]) { const P = globalP(); return anchorFracAt(P.x, P.y); }
      if (alignAnchored(a)) return { x: a.ax, y: a.ay };
      const sz = sizes[item.file]; if (!sz) return { x: 0.5, y: 0.5 };
      const first = rigStep && rigStep.anchorOf ? rigStep.anchorOf(item.file) : null;
      if (first) return first;
      // (Export: o ponto da foto que está no centro do canvas)
      const fr = usefulRect(); if (!fr) return { x: 0.5, y: 0.5 };
      const rad = a.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
      const wx = (fr.x + fr.w / 2 - a.dx) / a.scale, wy = (fr.y + fr.h / 2 - a.dy) / a.scale;
      return { x: Math.max(0, Math.min(1, (wx * cs + wy * sn) / sz.w + 0.5)), y: Math.max(0, Math.min(1, (-wx * sn + wy * cs) / sz.h + 0.5)) };
    };
    // Onde um ponto da foto (frações) fica no canvas com o alinhamento c
    const anchorAt = (c, f) => {
      const sz = sizes[item.file], px = (f.x - 0.5) * sz.w, py = (f.y - 0.5) * sz.h, rad = c.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad);
      return { x: c.dx + c.scale * (px * cs - py * sn), y: c.dy + c.scale * (px * sn + py * cs) };
    };
    // O candidato com a âncora no mesmo lugar do canvas em que está agora (só quando o tamanho ou o giro mudam)
    let pinAt = null;  // (a âncora de partida do gesto: calculada uma vez por tentativa)
    const pin = (cand) => {
      if (!sizes[item.file] || (cand.scale === a.scale && cand.rot === a.rot)) return cand;
      const f = pinAt || anchorFrac(), was = anchorAt(a, f), now = anchorAt(Object.assign({}, cand, { dx: a.dx, dy: a.dy }), f);
      return Object.assign({}, cand, { dx: cand.dx + was.x - now.x, dy: cand.dy + was.y - now.y });
    };
    // As bordas da foto que passam pela âncora (ela num canto ou numa borda) não se afastam quando a foto cresce: se
    // uma delas corta o canvas, nenhuma ampliação resolve. A conta de cobrir tem uma folga minúscula medida na foto,
    // que cresce com a ampliação: bem no limite do giro, ampliar 3 ou 4 vezes "resolvia" por essa folga, e a foto
    // crescia de repente (gravação do dono, 2026-11-26). Esta conferência não depende do tamanho: a foto, ampliada
    // ao máximo em volta da âncora, tem de cobrir o canvas com meio pixel de sobra.
    const edgesClear = (cand) => {
      const sz = sizes[item.file]; if (!sz || !lockRect) return true;
      const r = lockRect, big = pin(Object.assign({}, cand, { scale: 20 }));
      return photoCovers(sz.w, sz.h, big, { x: r.x - 0.5, y: r.y - 0.5, w: r.w + 1, h: r.h + 1 });
    };
    // Edição global: a mudança pedida nesta foto (mover, tamanho, giro) vira a mesma mudança em todas, em volta da
    // âncora global. Se não cabe em alguma (descobriria o canvas), todas vão até onde a mais apertada deixa
    // (decisão do dono, 2026-11-26). Ao girar, como numa foto só, todas são ampliadas juntas o mínimo necessário.
    const tryApplyAll = (change) => {
      const cand = Object.assign({}, a); change(cand);
      const fr = lockRect || usefulRect(); if (!fr) return false;
      const d = { mx: cand.dx - a.dx, my: cand.dy - a.dy, k: cand.scale / a.scale, th: cand.rot - a.rot };
      if (!d.mx && !d.my && d.k === 1 && !d.th) return false;
      const P = globalP();
      const members = items.map((it, k) => { const sz = sizes[it.file]; if (!sz) return null; const al = k === cur ? Object.assign({}, a) : Object.assign({}, effectiveAlign(sz, alignOf(st, it.file), fr, st)); return { file: it.file, sz, al, me: k === cur }; }).filter(Boolean);
      // Ao girar, a ampliação que o giro anterior pediu é desfeita antes (como numa foto só: o tamanho volta ao que a
      // pessoa deixou quando o giro deixa): ela é o quanto o tamanho de todas está acima do "base" de cada uma, e só
      // vale se for o mesmo fator em todas (pedido do dono, 2026-11-26)
      const centered = !exp.alignAllAnchor || (Math.abs(exp.alignAllAnchor.x - 0.5) < 0.002 && Math.abs(exp.alignAllAnchor.y - 0.5) < 0.002);  // (âncora no centro do canvas)
      if (d.th && centered) {
        const grown = members.map((m) => m.al.scale / (m.al.base > 0 ? m.al.base : m.al.scale));
        const g0 = grown[0];
        if (g0 > 1 + 1e-6 && grown.every((v) => Math.abs(v - g0) < 1e-4)) members.forEach((m) => { m.al.dx = P.x + (m.al.dx - P.x) / g0; m.al.dy = P.y + (m.al.dy - P.y) / g0; m.al.scale /= g0; });
      }
      // t: a parte da mudança (0 a 1); g: a ampliação extra, só para cobrir o canvas ao girar (não mexe no "base")
      const moved = (al, t, g) => {
        const ku = 1 + (d.k - 1) * t, kt = ku * g, th = d.th * t, rad = th * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad), x = al.dx - P.x, y = al.dy - P.y;
        const scale = Math.max(0.05, Math.min(20, al.scale * kt));
        return Object.assign({}, al, { dx: P.x + kt * (x * cs - y * sn) + d.mx * t, dy: P.y + kt * (x * sn + y * cs) + d.my * t, scale, rot: Math.round((al.rot + th) * 1000) / 1000,
          base: Math.abs(ku - 1) > 1e-12 ? Math.max(0.05, Math.min(20, al.scale * ku)) : (al.base > 0 ? al.base : al.scale) });
      };
      const coversAll = (t, g) => members.every((m) => photoCovers(m.sz.w, m.sz.h, moved(m.al, t, g), fr));
      // (o quanto ampliar todas para a mudança caber: 1 = nada; só ao girar; null = não cabe)
      const fit = (t) => {
        if (coversAll(t, 1)) return 1;
        if (!d.th || !centered || !coversAll(t, 4)) return null;  // (sem ampliação automática com a âncora fora do centro)
        let lo = 1, hi = 4;
        for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; if (coversAll(t, mid)) hi = mid; else lo = mid; }
        return hi;
      };
      let t = 1, g = fit(1);
      if (g == null) {
        let lo = 0, hi = 1, best = null;
        for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2, gm = fit(mid); if (gm != null) { lo = mid; best = [mid, gm]; } else hi = mid; }
        stage.classList.add("locked"); clearTimeout(lockFlash); lockFlash = setTimeout(() => stage.classList.remove("locked"), 300);
        if (!best || best[0] < 1e-4) return false;
        t = best[0]; g = best[1];
      }
      members.forEach((m) => { const n = moved(m.al, t, g); if (m.me) Object.assign(a, n); else st.align.byFile[m.file] = n; });
      return true;
    };
    const tryApply = (change) => {
      if (exp.alignAll) return tryApplyAll(change);
      const cand = Object.assign({}, a); change(cand);
      pinAt = anchorFrac();
      // A ampliação automática do giro só vale com a âncora no centro do canvas; fora dele, o giro vai até onde a foto
      // ainda cobre o canvas, no tamanho em que está, e para (decisão do dono, 2026-11-27)
      const autoGrow = anchorWhere() === "canvas center";
      if (cand.scale !== a.scale) cand.base = cand.scale;  // tamanho mexido pela pessoa: vira o novo base
      // Girar (ou mover com giro): o tamanho em uso é o base, ou o mínimo acima dele que ainda cobre a área (como o
      // Lightroom); ao desfazer o giro ele volta ao base
      if (cand.rot !== a.rot || (cand.scale === a.scale && (cand.dx !== a.dx || cand.dy !== a.dy))) {
        const need = cand.rot !== a.rot && !autoGrow ? (covers(pin(cand)) ? cand.scale : null)
          : cand.rot !== a.rot && !edgesClear(cand) ? null : minCoverScale(cand, cand.base || cand.scale);
        if (need != null && cand.rot !== a.rot) { cand.scale = need; Object.assign(a, pin(cand)); return true; }
      }
      if (covers(pin(cand))) { Object.assign(a, pin(cand)); return true; }
      if (cand.scale < a.scale && cand.rot === a.rot && cand.dx === a.dx && cand.dy === a.dy && covers(a)) {
        // Diminuir além do limite: vai até o menor tamanho que ainda cobre a área útil (sem parar antes)
        let lo = cand.scale, hi = a.scale; const t = Object.assign({}, cand);
        for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; t.scale = mid; if (covers(pin(t))) hi = mid; else lo = mid; }
        const moved = hi < a.scale - 1e-6;
        t.scale = hi; t.base = hi; Object.assign(a, pin(t));
        stage.classList.add("locked"); clearTimeout(lockFlash); lockFlash = setTimeout(() => stage.classList.remove("locked"), 300);
        return moved;
      }
      if ((cand.dx !== a.dx || cand.dy !== a.dy) && cand.scale === a.scale && cand.rot === a.rot) {
        // Mover além do limite: a foto vai para o ponto permitido mais perto de onde o mouse pede. No sistema da
        // própria foto (desfeito o giro), as posições que cobrem a área útil formam um retângulo; prender ali cada
        // coordenada dá esse ponto. Com isso a foto desliza encostada na borda, mesmo girada, sem travar num canto
        // e sem saltar quando o mouse volta (antes era um eixo de cada vez, que com a foto girada travava e saltava:
        // gravação do dono, 2026-11-26)
        const before = { dx: a.dx, dy: a.dy };
        const sz = sizes[item.file];
        if (sz && lockRect) {
          const rad = a.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad), r = lockRect;
          let x0 = -1e18, x1 = 1e18, y0 = -1e18, y1 = 1e18;
          [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].forEach(([px, py]) => {
            const qx = px * cs + py * sn, qy = -px * sn + py * cs;
            x0 = Math.max(x0, qx - a.scale * sz.w / 2); x1 = Math.min(x1, qx + a.scale * sz.w / 2);
            y0 = Math.max(y0, qy - a.scale * sz.h / 2); y1 = Math.min(y1, qy + a.scale * sz.h / 2);
          });
          if (x0 <= x1 && y0 <= y1) {
            const vx = Math.max(x0, Math.min(x1, cand.dx * cs + cand.dy * sn)), vy = Math.max(y0, Math.min(y1, -cand.dx * sn + cand.dy * cs));
            a.dx = vx * cs - vy * sn; a.dy = vx * sn + vy * cs;
          }
        }
        stage.classList.add("locked"); clearTimeout(lockFlash); lockFlash = setTimeout(() => stage.classList.remove("locked"), 300);
        return a.dx !== before.dx || a.dy !== before.dy;
      }
      // Girar além do limite: vai até o maior giro que ainda dá (como o tamanho e o mover), em vez de ficar parado
      // onde estava e só andar quando o mouse volta a um ângulo possível (gravação do dono, 2026-11-26)
      if (cand.rot !== a.rot && cand.dx === a.dx && cand.dy === a.dy) {
        const at = (t) => { const c = Object.assign({}, cand, { rot: Math.round((a.rot + (cand.rot - a.rot) * t) * 1000) / 1000 }); if (!autoGrow) return covers(pin(c)) ? c : null; if (!edgesClear(c)) return null; const need = minCoverScale(c, c.base || c.scale); if (need == null) return null; c.scale = need; return c; };
        let lo = 0, hi = 1, best = null;
        for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2, c = at(mid); if (c) { lo = mid; best = c; } else hi = mid; }
        stage.classList.add("locked"); clearTimeout(lockFlash); lockFlash = setTimeout(() => stage.classList.remove("locked"), 300);
        if (best && Math.abs(best.rot - a.rot) >= 0.005) { Object.assign(a, pin(best)); return true; }
        return false;
      }
      stage.classList.add("locked"); clearTimeout(lockFlash); lockFlash = setTimeout(() => stage.classList.remove("locked"), 300);
      return false;
    };
    let lockFlash = 0;
    const stepOnce = (change) => { lockStart(); tryApply(change); sync(); layout(); save(); };
    // Até onde a foto pode ir num eixo sem descobrir a área útil (procura a partir de onde está)
    const reach = (axis, dir) => {
      const sz = sizes[item.file]; if (!sz) return a[axis];
      let lo = a[axis], hi = a[axis] + dir * Math.max(sz.w, sz.h) * a.scale;
      if (!covers(Object.assign({}, a, { [axis]: lo }))) return a[axis];
      if (covers(Object.assign({}, a, { [axis]: hi }))) return hi;
      for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (covers(Object.assign({}, a, { [axis]: mid }))) lo = mid; else hi = mid; }
      return lo;
    };
    const placePhoto = (x, y) => {
      lockStart();
      const minX = reach("dx", -1), maxX = reach("dx", 1), minY = reach("dy", -1), maxY = reach("dy", 1);
      // Ponto da esquerda = a foto empurrada para a esquerda até o limite (o seu lado esquerdo cola no da área)
      a.dx = Math.round(minX + (maxX - minX) * x); a.dy = Math.round(minY + (maxY - minY) * y);
      sync(); layout(); save();
    };
    // O ponto aceso é onde a foto está dentro da folga (sem folga num eixo, conta como o meio)
    let posDots = null;
    const markPosDots = () => {
      if (!posDots || !sizes[item.file]) return;
      lockStart();
      const minX = reach("dx", -1), maxX = reach("dx", 1), minY = reach("dy", -1), maxY = reach("dy", 1);
      const fx = maxX - minX > 1 ? (a.dx - minX) / (maxX - minX) : 0.5, fy = maxY - minY > 1 ? (a.dy - minY) / (maxY - minY) : 0.5;
      [...posDots.children].forEach((d) => d.classList.toggle("on", Math.abs(+d.dataset.x - fx) < 0.02 && Math.abs(+d.dataset.y - fy) < 0.02));
    };
    // Segurar o − ou o + repete o passo (400 ms para começar, depois a cada 60 ms)
    const holdButton = (icon, title, step, bigStep, apply) => {
      const b = button("", () => {}, { icon, title, kind: "btn-secondary" });
      let timer = 0, repeat = 0;
      const stop = () => { clearTimeout(timer); clearInterval(repeat); timer = repeat = 0; };
      b.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); b.setPointerCapture(e.pointerId);
        const amount = e.shiftKey ? bigStep : step;
        lockStart(); tryApply((c) => apply(c, amount)); sync(); layout();
        timer = setTimeout(() => { repeat = setInterval(() => { if (!tryApply((c) => apply(c, amount))) stop(); sync(); layout(); }, 60); }, 400);
      });
      ["pointerup", "pointercancel", "lostpointercapture"].forEach((ev) => b.addEventListener(ev, () => { if (timer || repeat) { stop(); save(); } }));
      return b;
    };
    const control = (key, label, unit, step, bigStep, decimals, get, apply, neutral) => {
      const r = el("div", "align-ctl");
      const inp = document.createElement("input"); inp.type = "text"; inp.className = "lent-num align-num"; inp.value = get().toFixed(decimals);
      inp.setAttribute("aria-label", label);
      inp.inputMode = "decimal";
      // Caixa vazia confirmada = o valor neutro (0; no Size, 100). Só entram algarismos, "," ou "." (um só) e o sinal
      // de menos no começo (pedido do dono, 2026-11-24)
      const clean = (t) => { let neg = /^\s*[-−]/.test(t), seen = false; const d = t.replace(/[^0-9.,]/g, "").replace(/[.,]/g, (m) => (seen ? "" : ((seen = true), m))); return (neg ? "-" : "") + d; };
      inp.addEventListener("input", () => { const c = clean(inp.value); if (c !== inp.value) { const pos = Math.max(0, inp.selectionStart - (inp.value.length - c.length)); inp.value = c; try { inp.setSelectionRange(pos, pos); } catch (e) {} } });
      // Um caractere que não entra é barrado ANTES de mexer na caixa: com o número selecionado, a tecla apagava a
      // seleção e só depois o caractere era tirado, deixando a caixa vazia (gravação do dono, 2026-11-26)
      inp.addEventListener("beforeinput", (e) => {
        if (!/^insert/.test(e.inputType || "")) return;
        const data = e.data != null ? e.data : e.dataTransfer ? e.dataTransfer.getData("text/plain") : "";
        if (!data) return;
        const a = inp.selectionStart == null ? inp.value.length : inp.selectionStart, z = inp.selectionEnd == null ? a : inp.selectionEnd;
        const next = inp.value.slice(0, a) + data + inp.value.slice(z);
        if (clean(next) !== next) e.preventDefault();
      });
      const typed = () => {
        const t = inp.value.trim().replace(",", ".");
        const v = t === "" || t === "-" || t === "." || t === "-." ? neutral || 0 : parseFloat(t);
        if (!isNaN(v) && Math.abs(v - get()) > 1e-9) stepOnce((c) => apply(c, v - get())); else sync();
      };
      inp.addEventListener("change", typed);
      // Clicar na caixa seleciona o número inteiro (digitar já substitui); Esc desiste do que foi digitado
      // (na hora, sem esperar: selecionar depois de um instante apagava o que já tivesse sido digitado)
      inp.addEventListener("pointerdown", (e) => { if (document.activeElement !== inp && e.button === 0) { e.preventDefault(); inp.focus(); inp.select(); } });
      inp.addEventListener("focus", () => inp.select());
      inp.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); inp.value = get().toFixed(decimals); inp.blur(); } });
      // ⌘Z / ⇧⌘Z com o cursor nesta caixa: desfaz e refaz o ajuste da foto, como fora dela (decisão do dono, 2026-11-11;
      // nos outros campos de texto o desfazer é o do texto). Com um número digitado e ainda não confirmado, o primeiro
      // ⌘Z só descarta esse número.
      inp.addEventListener("keydown", (e) => {
        if (!(e.metaKey || e.ctrlKey) || e.altKey || (e.key !== "z" && e.key !== "Z" && e.key !== "y")) return;
        e.preventDefault();
        if (!ui.dialogOverlay.classList.contains("hidden")) return;
        if (inp.value !== get().toFixed(decimals)) { inp.value = get().toFixed(decimals); return; }
        inp.blur();
        if (e.key === "y" || e.shiftKey) doRedo(); else doUndo();
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { typed(); inp.blur(); } if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); stepOnce((c) => apply(c, (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? bigStep : step))); } e.stopPropagation(); });
      const minus = holdButton("minus", "−" + step + " (⇧ " + bigStep + "); hold to repeat", step, bigStep, (c, amt) => apply(c, -amt));
      const plus = holdButton("plus", "+" + step + " (⇧ " + bigStep + "); hold to repeat", step, bigStep, (c, amt) => apply(c, amt));
      inp.title = unit;  // a unidade e os passos ficam na dica (sem legenda ao lado; decisão do dono, 2026-11-03)
      r.append(el("span", "align-lab", label), minus, inp, plus);
      fields[key] = inp;
      self.appendChild(r);
    };
    control("dx", "Move X", "Pixels of the original · steps of 1 (⇧ 10)", 1, 10, 0, () => a.dx, (c, d) => { c.dx += d; });
    control("dy", "Move Y", "Pixels of the original · steps of 1 (⇧ 10)", 1, 10, 0, () => a.dy, (c, d) => { c.dy += d; });
    control("scale", "Size", "Percent of the original · steps of 0.1 (⇧ 1)", 0.1, 1, 1, () => a.scale * 100, (c, d) => { c.scale = Math.max(0.05, Math.min(20, c.scale + d / 100)); }, 100);
    control("rot", "Rotate", "Degrees, clockwise · steps of 0.05 (⇧ 0.5)", 0.05, 0.5, 2, () => a.rot, (c, d) => { c.rot = Math.round((c.rot + d) * 1000) / 1000; });
    // Flip (protótipo aprovado pelo dono, 2026-11-11): dois botões que ligam e desligam, da largura do "− número +" das
    // linhas de cima, e "Apply to all" embaixo deles, que dá a todas as fotos da sessão o espelhamento desta. O
    // espelhamento não mexe na posição: fica na entrada guardada da foto, sem passar pelo ajuste em curso.
    if (!rigStep) {  // (o alinhamento das câmeras não guarda espelhamento)
      const setFlip = (file, flip) => {
        const e = st.align.byFile[file];
        if (e) { e.flip = flip; if (alignBlank(e)) delete st.align.byFile[file]; }
        else if (flip) st.align.byFile[file] = Object.assign(ALIGN_ID(), { flip });
      };
      const flipRow = el("div", "flip-row");
      const pair = el("span", "flip-pair");
      [[1, "h", "Flip this photo left to right"], [2, "v", "Flip this photo top to bottom"]].forEach(([bit, key, tip]) => {
        const b = el("button", "btn btn-small btn-secondary flip-btn" + (alignFlip(a) & bit ? " on" : ""));
        b.type = "button"; b.title = tip; b.setAttribute("aria-label", tip); b.setAttribute("aria-pressed", alignFlip(a) & bit ? "true" : "false");
        b.dataset.flip = key; b.innerHTML = FLIP_SVG[key];
        b.addEventListener("click", () => {
          clearTimeout(saveTimer); clearTimeout(saveSoonTimer);
          a.flip = alignFlip(a) ^ bit;
          setFlip(item.file, a.flip);
          if (exp.alignAll) items.forEach((it) => { if (it.file !== item.file) setFlip(it.file, alignFlip(st.align.byFile[it.file]) ^ bit); });
          alignSave(session, st); expTrack(); rerender();
        });
        pair.appendChild(b);
      });
      const all = button("Apply to all", () => {
        clearTimeout(saveTimer); clearTimeout(saveSoonTimer);
        const flip = alignFlip(a);
        items.forEach((it) => setFlip(it.file, flip));
        alignSave(session, st); expTrack(); rerender();
        toast((flip ? "Flip of photo " + pad(item.order || cur + 1) + " on the " + plural(n, "photo", "photos") : "No photo is flipped now") + " · ⌘Z undoes");
      }, { kind: "btn-secondary", title: "Give every photo of this session the flip of this one" });
      all.classList.add("flip-all");
      flipRow.append(el("span", "align-lab", "Flip"), pair, all);
      self.appendChild(flipRow);
    }
    const resets = el("div", "align-resets");
    // Fit to canvas: a foto centrada, com o giro que tem, no menor tamanho que ainda cobre a área útil
    resets.appendChild(button("Fit to canvas", () => {
      if (!sizes[item.file]) return;
      lockStart();
      // Edição global ligada: vale para todas as fotos, cada uma encaixada por si (decisão do dono, 2026-11-27). O
      // segundo clique (quando o primeiro não mudaria nada em nenhuma) tira o giro de todas, como numa foto só.
      if (exp.alignAll) {
        const all = items.map((it, k) => { const zs = sizes[it.file]; if (!zs) return null; const al = k === cur ? Object.assign({}, a) : Object.assign({}, effectiveAlign(zs, alignOf(st, it.file), lockRect, st), { flip: alignFlip(st.align.byFile[it.file]) }); return { file: it.file, sz: zs, al, me: k === cur }; }).filter(Boolean);
        all.forEach((m) => { m.need = minCoverOf(m.sz.w, m.sz.h, Object.assign({}, m.al, { dx: 0, dy: 0 }), 0.05, lockRect); });
        if (all.some((m) => !m.need)) return;
        const still = all.every((m) => Math.abs(m.al.dx) < 0.5 && Math.abs(m.al.dy) < 0.5 && Math.abs(m.al.scale - m.need) < 5e-4);
        if (still && all.some((m) => Math.abs(m.al.rot) > 1e-9)) {
          all.forEach((m) => { m.flat = minCoverOf(m.sz.w, m.sz.h, Object.assign({}, m.al, { dx: 0, dy: 0, rot: 0 }), 0.05, lockRect); });
          if (all.every((m) => m.flat)) all.forEach((m) => { m.al.rot = 0; m.need = m.flat; });
        }
        all.forEach((m) => { const n = Object.assign({}, m.al, { dx: 0, dy: 0, scale: m.need, base: m.need }); if (m.me) Object.assign(a, n); else st.align.byFile[m.file] = n; });
        sync(); layout(); save();
        return;
      }
      const sz = sizes[item.file];
      let need = minCoverOf(sz.w, sz.h, Object.assign({}, a, { dx: 0, dy: 0 }), 0.05, lockRect);
      if (!need) return;
      // Pedido do dono (2026-11-26): se a foto já está centrada no menor tamanho (o clique não mudaria nada) e está
      // girada, o clique tira o giro e encaixa a foto reta no canvas
      if (Math.abs(a.dx) < 0.5 && Math.abs(a.dy) < 0.5 && Math.abs(a.scale - need) < 5e-4 && Math.abs(a.rot) > 1e-9) {
        const flat = minCoverOf(sz.w, sz.h, Object.assign({}, a, { dx: 0, dy: 0, rot: 0 }), 0.05, lockRect);
        if (flat) { a.rot = 0; need = flat; }
      }
      a.dx = 0; a.dy = 0; a.scale = need; a.base = need;
      sync(); layout(); save();
    }, { kind: "btn-secondary", title: "Centre this photo and make it the smallest size that still covers the canvas (the rotation stays). Click again to take the rotation off too." }));
    // (no passo 3 do Align cameras, "reset" é voltar ao valor da haste: sem valor nenhum a câmera ficaria sem alinhamento)
    // No Export, com "Rig" escolhido em Alignment, "reset" é voltar ao alinhamento do rig (defeito apontado pelo dono,
    // 2026-11-26: zerava tudo). O espelhamento sai junto, como no reset sem rig.
    const rigOn = () => !rigStep && !!rigOf(session) && alignModeOf(session, st) === "rig";
    const resetTo = (all) => {
      clearTimeout(saveTimer); clearTimeout(saveSoonTimer);
      if (rigStep) (all ? items : [item]).forEach((it) => { st.align.byFile[it.file] = rigStep.stickOf(it.file); });
      else if (all) st.align.byFile = {};
      else if (rigOn()) st.align.byFile[item.file] = ALIGN_ID();  // (fica no lugar na lista; o rigApply troca pelo valor do rig)
      else delete st.align.byFile[item.file];
      if (rigOn()) { rigApply(session, st, all).then((changed) => { if (!changed) alignSave(session, st); expTrack(); rerender(); }); return; }
      alignSave(session, st); expTrack(); rerender();
    };
    const resetOne = button("Reset photo", () => resetTo(false),
      { kind: "btn-secondary", title: rigStep ? "This photo goes back to the values from the stick" : rigOn() ? "This photo goes back to the alignment of the rig" : "" });
    resets.appendChild(resetOne);
    resets.appendChild(button("Reset all", () => resetTo(true),
      { kind: "btn-secondary", title: rigStep ? "Every photo goes back to the values from the stick" : rigOn() ? "Every photo goes back to the alignment of the rig" : "" }));
    self.appendChild(resets);
    const cf = el("div", "align-cf", "Measuring the photos…");  // o quadro comum numa linha, aqui mesmo
    self.appendChild(cf);
    // Proporção (a mesma da aba Framing; vale para a sessão inteira) e a posição da foto atual dentro da folga que
    // ela tem sobre a área útil (decisão do dono, 2026-11-03: o recorte não se move aqui; a foto, sim)
    const ar = rigStep ? block("New sessions") : block("");
    if (rigStep) ar.id = "alignNewSessions";
    const arRows = el("div", "align-rows");
    if (rigStep) {
      // Passo 3 do Align cameras (protótipo A1, aprovado em 2026-11-26): a proporção com que as sessões novas nascem
      const mixed = rigStep.mixed(), open = mixed && st.crop.ratio === "asshot";
      const r = row("Aspect ratio");
      const ratioSeg = segmented(ratioOptions(session.name, st), open ? "" : st.crop.ratio, (v) => rigStep.ratio(v, st.crop.orient),
        (v) => (v === "asshot" && mixed ? "The cameras shot in different shapes: choose a ratio. As shot is back when every camera shoots the same ratio." : ""));
      const group = el("span", "ratio-group");
      group.append(ratioSeg, orientControl(session, st, false, (v) => rigStep.ratio(st.crop.ratio, v)));
      r.appendChild(group);
      arRows.appendChild(r);
      addTip(arRows, "The shape every new session starts with. It is saved with the alignment; Export sessions can still change it for one session. The photos in Originals stay as the cameras shot them.", "Aspect ratio");
      // Resolução das sessões novas (decisão D; protótipo A1 refeito em 2026-11-27)
      const rr = row("Resolution"); rr.id = "alignNewRes";
      { const g = el("span", "ratio-group"); g.appendChild(resSegment(session, st, (v) => rigStep.res(v))); rr.appendChild(g); }
      arRows.appendChild(rr);
      addTip(arRows, RES_TIP + " It is saved with the alignment; Export sessions can still change it for one session.", "Resolution");
    } else {
      const info = ratioInfoCached(session.name);
      const r = row("Aspect ratio");
      const ratioSeg = segmented(ratioOptions(session.name, st), st.crop.ratio, (v) => { st.crop.ratio = v; cropShare(session, st); rerender(); },
        (v) => (v === "asshot" && sessionMixed(session) ? "Aligned photos need a ratio. To keep each photo as shot, go back to Framing and choose As shot there (the alignment is kept for later)." : ""));
      // Os dois botões da orientação também aqui, colados nas proporções como no passo 1 (pedido do dono, 2026-11-11)
      const group = el("span", "ratio-group");
      group.append(ratioSeg, orientControl(session, st, false, (v) => { st.crop.orient = v; cropShare(session, st); rerender(); }));
      r.appendChild(group);
      { const keep = keepShown(session.name, st); if (keep != null) r.appendChild(el("span", "export-keep", "keeps " + keep + "%")); }
      arRows.appendChild(r);
      addTip(arRows, "The shape every export gets, for the whole session; the crop frame stays where the Framing tab put it.", "Aspect ratio");
      // (o "Position" saiu daqui: decisão do dono, 2026-11-26. No lugar dele entra a âncora de cada foto; ele continua
      // só na aba Framing, para sessão sem alinhamento próprio)
    }
    ar.appendChild(arRows);
    wrap.appendChild(panel);
    outer.insertBefore(wrap, rows);
    panel.addEventListener("scroll", () => { alignScreen.panelScroll = panel.scrollTop; });
    if (keepPanel) { panel.scrollTop = keepPanel; requestAnimationFrame(() => { panel.scrollTop = keepPanel; }); }

    // (a etiqueta "Edited", com moldura; o T3, "· edited" no título, foi desfeito a pedido do dono em 2026-11-26)
    const rigTag = el("span", "align-edited-tag hidden", "Edited");
    self.querySelector("h3").insertBefore(rigTag, self.querySelector("h3 .align-cur"));
    // Âncora (protótipo AN2 aprovado, 2026-11-26): a grade de 9 pontos da foto no título do painel, como atalho, e o
    // losango "Anchor" na foto, que se arrasta para qualquer ponto dela
    const anchorWrap = el("span", "align-anchor");
    const anchorGrid = el("span", "align-anchor-grid");
    const ANCHOR_NAMES = ["Top left", "Top", "Top right", "Left", "Center", "Right", "Bottom left", "Bottom", "Bottom right"];
    for (let i = 0; i < 9; i++) {
      const d = el("button", "align-anchor-dot"); d.type = "button"; d.dataset.x = (i % 3) / 2; d.dataset.y = Math.floor(i / 3) / 2;
      d.title = "Anchor for Size and Rotate: " + ANCHOR_NAMES[i].toLowerCase() + " of the photo"; d.setAttribute("aria-label", d.title);
      d.addEventListener("click", () => {
        if (exp.alignAll) { exp.alignAllAnchor = { x: +d.dataset.x, y: +d.dataset.y }; anchorShow(); layout(); return; }  // (global: os 9 pontos do canvas)
        a.ax = +d.dataset.x; a.ay = +d.dataset.y; anchorShow(); layout(); save();
      });
      anchorGrid.appendChild(d);
    }
    // Âncora atrás de um ícone (decisão do dono, 2026-11-26: protótipo A1, a caixa embaixo do ícone, com o conteúdo
    // do A3): o botão com a âncora fica no título; clicar abre a caixa com "Canvas center" e a grade dos 9 pontos
    // da foto. Fecha ao clicar fora, no botão de novo ou com Esc.
    const ANCHOR_SVG = '<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="square" aria-hidden="true"><circle cx="7" cy="2.7" r="1.5"/><path d="M7 4.2v8.6M4.6 6.4h4.8M2.4 8.2a4.6 4.6 0 0 0 9.2 0"/></svg>';
    const CENTER_SVG = '<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.5" y="2.5" width="11" height="9"/><path d="M7 5v4M5 7h4"/></svg>';
    const anchorBtn = el("button", "align-anchor-btn"); anchorBtn.type = "button"; anchorBtn.innerHTML = ANCHOR_SVG;
    anchorBtn.title = "Anchor: the point Size and Rotate act around"; anchorBtn.setAttribute("aria-label", anchorBtn.title); anchorBtn.setAttribute("aria-expanded", "false");
    anchorWrap.appendChild(anchorBtn);
    const anchorPop = el("div", "align-anchor-pop hidden");
    const anchorItem = (svg, name) => { const b = el("button", "align-fly-item align-anchor-item"); b.type = "button"; b.innerHTML = svg; b.appendChild(el("span", "align-fly-name", name)); anchorPop.appendChild(b); return b; };
    const anchorHome = anchorItem(CENTER_SVG, "Canvas center");
    anchorHome.addEventListener("click", () => {
      const fr = sizes[item.file] ? usefulRect() : null; if (!fr) return;
      if (exp.alignAll) { exp.alignAllAnchor = null; anchorShow(); layout(); return; }
      const f = anchorFracAt(fr.x + fr.w / 2, fr.y + fr.h / 2);
      a.ax = f.x; a.ay = f.y; anchorShow(); layout(); save();
    });
    // ("Photo center" saiu a pedido do dono, 2026-11-26: é o quadrado do meio da grade)
    { const row = el("div", "align-anchor-row"); row.append(el("span", "align-anchor-lab", "Photo"), anchorGrid); anchorPop.appendChild(row); }
    self.appendChild(anchorPop);
    const anchorPopOutside = (e) => { if (!anchorPop.contains(e.target) && !anchorBtn.contains(e.target)) anchorPopSet(false); };
    // (com a caixa aberta o Tab anda só dentro dela; Esc fecha e devolve o foco ao botão; teste do dono, 2026-11-27)
    const anchorPopKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); anchorPopSet(false); anchorBtn.focus(); return; }
      if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
      const list = [...anchorPop.querySelectorAll("button")].filter((b) => !b.disabled && b.getClientRects().length);
      if (!list.length) return;
      e.preventDefault(); e.stopImmediatePropagation();
      document.documentElement.classList.add("kbd-focus");
      const i = list.indexOf(document.activeElement);
      (i < 0 ? (e.shiftKey ? list[list.length - 1] : list[0]) : list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length]).focus();
    };
    const anchorPopSet = (on) => {
      anchorPop.classList.toggle("hidden", !on); anchorBtn.classList.toggle("on", on); anchorBtn.setAttribute("aria-expanded", on ? "true" : "false");
      document.removeEventListener("pointerdown", anchorPopOutside, true); window.removeEventListener("keydown", anchorPopKey, true);
      if (on) { document.addEventListener("pointerdown", anchorPopOutside, true); window.addEventListener("keydown", anchorPopKey, true); }  // (na janela: antes dos Esc do resto do app)
    };
    anchorBtn.addEventListener("click", () => anchorPopSet(anchorPop.classList.contains("hidden")));
    // ("Anchor", a grade, o botão e o número da foto andam juntos: em painel estreito descem juntos para a linha de baixo)
    { const h3 = self.querySelector("h3"), curTag = h3.querySelector(".align-cur"), right = el("span", "align-title-right");
      h3.insertBefore(right, curTag); right.append(anchorWrap, curTag); }
    const anchorMark = el("div", "align-anchor-mark");
    // (ícone I2 aprovado, 2026-11-26: quadrado com quatro traços, contorno preto por baixo; a etiqueta só aparece
    // com o mouse em cima ou arrastando)
    { const shape = (cls) => '<rect class="' + cls + ' ank-body" x="-5.5" y="-5.5" width="11" height="11"/><path class="' + cls + '" d="M-12 0h6.5M12 0h-6.5M0 -12v6.5M0 12v-6.5"/>';
      anchorMark.innerHTML = '<svg viewBox="-14 -14 28 28" width="28" height="28" aria-hidden="true">' + shape("ank-out") + shape("ank-line") + '<rect class="ank-core" x="-1.5" y="-1.5" width="3" height="3"/></svg><span class="align-anchor-tag">Anchor</span>'; }
    anchorMark.title = "Anchor: Size and Rotate act around this point of the photo. Drag it anywhere on the photo; hold " + (navigator.platform.indexOf("Mac") >= 0 ? "⌘" : "Ctrl") + " to snap to the center of the canvas and to the 9 points of the photo.";
    stage.appendChild(anchorMark);
    // O ponto da foto (frações) que está num ponto do canvas
    const anchorFracAt = (wx0, wy0) => {
      const sz = sizes[item.file], rad = a.rot * Math.PI / 180, cs = Math.cos(rad), sn = Math.sin(rad), wx = (wx0 - a.dx) / a.scale, wy = (wy0 - a.dy) / a.scale;
      const snap = (v) => (Math.abs(v) < 1e-6 ? 0 : Math.abs(v - 0.5) < 1e-6 ? 0.5 : Math.abs(v - 1) < 1e-6 ? 1 : v);
      return { x: snap(Math.max(0, Math.min(1, (wx * cs + wy * sn) / sz.w + 0.5))), y: snap(Math.max(0, Math.min(1, (-wx * sn + wy * cs) / sz.h + 0.5))) };
    };
    // Onde a âncora está, em palavras: "canvas center" (tem prioridade), um dos 9 pontos da foto, ou nada
    const anchorWhere = () => {
      if (!sizes[item.file]) return "";
      if (exp.alignAll) {
        const q = exp.alignAllAnchor || { x: 0.5, y: 0.5 }, gi = [0, 0.5, 1].findIndex((v) => Math.abs(v - q.x) < 0.002), gj = [0, 0.5, 1].findIndex((v) => Math.abs(v - q.y) < 0.002);
        return gi === 1 && gj === 1 ? "canvas center" : gi >= 0 && gj >= 0 ? "canvas " + ANCHOR_NAMES[gj * 3 + gi].toLowerCase() : "";
      }
      const f = anchorFrac(), at = anchorAt(a, f), fr = usefulRect();
      if (fr && Math.hypot(at.x - (fr.x + fr.w / 2), at.y - (fr.y + fr.h / 2)) < 0.75) return "canvas center";
      const i = [0, 0.5, 1].findIndex((v) => Math.abs(v - f.x) < 0.004), j = [0, 0.5, 1].findIndex((v) => Math.abs(v - f.y) < 0.004);
      return i >= 0 && j >= 0 ? "photo " + ANCHOR_NAMES[j * 3 + i].toLowerCase() : "";
    };
    // Põe o ícone da âncora no lugar (e a etiqueta, a cruz do centro e o item "Canvas center" em dia)
    const anchorPlace = () => {
      if (!sizes[item.file]) return;
      const at = anchorAt(a, anchorFrac()); anchorMark.style.left = (cx + at.x * scaleK) + "px"; anchorMark.style.top = (cy + at.y * scaleK) + "px"; anchorMark.style.display = playing ? "none" : "";  // (o guia "Handles and what is outside the canvas" desligado também a esconde: no CSS, classe "clean")
        const where = anchorWhere(), tagEl = anchorMark.querySelector(".align-anchor-tag"), text = "Anchor" + (where ? " · " + where : "");
        if (tagEl.textContent !== text) tagEl.textContent = text;
        anchorMark.classList.toggle("at-point", !!where);
        // (na caixa da âncora: "Canvas center" fica aceso quando a âncora está lá; pedido do dono, 2026-11-26)
        // (a cruz do centro do canvas some, só na foto, enquanto a âncora está em cima dela: as duas nem sempre caíam
        // no mesmo pixel; o botão da cruz na barra continua como está; ideia do dono, 2026-11-26)
        cross.classList.toggle("under-anchor", where === "canvas center" && !playing);
        anchorHome.classList.toggle("on", where === "canvas center"); anchorHome.setAttribute("aria-pressed", where === "canvas center" ? "true" : "false");
    };
    const anchorShow = () => {
      const f = exp.alignAll ? exp.alignAllAnchor || { x: 0.5, y: 0.5 } : sizes[item.file] ? anchorFrac() : { x: 0.5, y: 0.5 };
      [...anchorGrid.children].forEach((d) => d.classList.toggle("on", Math.abs(+d.dataset.x - f.x) < 0.004 && Math.abs(+d.dataset.y - f.y) < 0.004));
    };
    anchorMark.addEventListener("pointerdown", (e) => {
      // (com a barra de espaço apertada o gesto é da vista: a âncora não se mexe; pedido do dono, 2026-11-26)
      if (e.button !== 0 || !sizes[item.file] || exp.spaceDown) return;
      e.preventDefault(); e.stopPropagation();
      anchorMark.setPointerCapture(e.pointerId);
      const sz = sizes[item.file];
      // (só o ícone é reposto a cada movimento: refazer a tela inteira deixava a âncora para trás do cursor. E o
      // cursor some enquanto ela é arrastada, porque o ícone É o ponto: o cursor do sistema anda sempre um quadro à
      // frente de qualquer desenho da página, e os dois nunca ficavam exatamente juntos; retornos do dono, 2026-11-26/27)
      const move = (ev) => step(ev);
      const step = (ev) => {
        const r = stage.getBoundingClientRect();
        let mx = (ev.clientX - r.left - stage.clientLeft - cx) / scaleK, my = (ev.clientY - r.top - stage.clientTop - cy) / scaleK;  // (o mouse no canvas)
        // Ctrl apertado: prende nos atalhos (pedido do dono, 2026-11-26): o centro do canvas, que tem prioridade, e os
        // 9 pontos da foto
        // (a mesma tecla do After Effects: ⌘ no Mac, Ctrl no Windows)
        if (exp.alignAll) {  // (global: um ponto do canvas; a tecla prende no centro e nos 9 pontos do canvas)
          const fr = usefulRect(); if (!fr) return;
          let qx = Math.max(0, Math.min(1, (mx - fr.x) / fr.w)), qy = Math.max(0, Math.min(1, (my - fr.y) / fr.h));
          if (navigator.platform.indexOf("Mac") >= 0 ? ev.metaKey : ev.ctrlKey) {
            const near = 14 / scaleK;
            [0, 0.5, 1].forEach((v) => { if (Math.abs(qx - v) * fr.w <= near) qx = v; if (Math.abs(qy - v) * fr.h <= near) qy = v; });
          }
          exp.alignAllAnchor = { x: qx, y: qy }; anchorShow(); anchorPlace(); return;
        }
        if (navigator.platform.indexOf("Mac") >= 0 ? ev.metaKey : ev.ctrlKey) {
          const near = 14 / scaleK, fr = usefulRect();
          const cc = fr ? { x: fr.x + fr.w / 2, y: fr.y + fr.h / 2 } : null;
          if (cc && Math.hypot(mx - cc.x, my - cc.y) <= near) { mx = cc.x; my = cc.y; }
          else {
            let best = null;
            for (let i = 0; i < 9; i++) { const q = anchorAt(a, { x: (i % 3) / 2, y: Math.floor(i / 3) / 2 }), d = Math.hypot(mx - q.x, my - q.y); if (d <= near && (!best || d < best.d)) best = { d, q }; }
            if (best) { mx = best.q.x; my = best.q.y; }
          }
        }
        const f = anchorFracAt(mx, my);
        a.ax = f.x; a.ay = f.y;
        anchorShow(); anchorPlace();
      };
      const end = () => { anchorMark.removeEventListener("pointermove", move); anchorMark.removeEventListener("pointerup", end); anchorMark.removeEventListener("pointercancel", end); anchorMark.classList.remove("dragging"); layout(); if (!exp.alignAll) save(); };
      anchorMark.classList.add("dragging");
      anchorMark.addEventListener("pointermove", move); anchorMark.addEventListener("pointerup", end); anchorMark.addEventListener("pointercancel", end);
    });
    // ---- Ferramenta do canvas (decisões do dono, 2026-11-26; protótipo C1): no grupo do Resize photo; não amplia
    // foto nenhuma (o canvas só diminui e anda dentro do canvas calculado), a saída fica com menos pixels, e o canvas
    // não passa de onde todas as fotos cobrem. Com a ferramenta escolhida, o bloco "Canvas" entra no lugar do
    // "This photo" e o canvas ganha quatro alças, nos cantos (as da foto somem).
    self.classList.add("for-photo");
    const canvasCur = el("span", "align-cur", "");
    const canvasBlock = block("Canvas", canvasCur);
    // (o nome ocupa a largura de "This photo": o seletor fica no mesmo lugar nos dois blocos; pedido do dono, 2026-11-27)
    { const h3 = canvasBlock.querySelector("h3"), name = el("span", "align-title-name", h3.firstChild.textContent); h3.replaceChild(name, h3.firstChild); }
    canvasBlock.classList.add("for-canvas");
    self.after(canvasBlock);
    const canvasFull = () => { const f = usefulRect(); return f ? f.base || f : null; };
    const canvasNow = () => { const f = usefulRect(), B = f && (f.base || f); return f ? { cx: f.x + f.w / 2, cy: f.y + f.h / 2, k: f.w / B.w } : null; };
    const canvasOk = (c) => {
      const B = canvasFull(), now = usefulRect(); if (!B || !now || !(c.k > 0) || c.k > 1 + 1e-9) return false;
      const w = B.w * c.k, h = B.h * c.k, x = c.cx - w / 2, y = c.cy - h / 2, e = 0.01;
      if (w < 64 || h < 64 || x < B.x - e || y < B.y - e || x + w > B.x + B.w + e || y + h > B.y + B.h + e) return false;
      // (cada foto como está valendo agora, sem crescer: tem de cobrir o canvas pedido)
      return items.every((it, k2) => { const sz = sizes[it.file]; if (!sz) return true; return photoCovers(sz.w, sz.h, effectiveAlign(sz, k2 === cur ? a : alignOf(st, it.file), now, st), { x, y, w, h }); });
    };
    const canvasPut = (c) => {
      st.align.canvas = c.k > 1 - 1e-9 && Math.abs(c.cx) < 1e-6 && Math.abs(c.cy) < 1e-6 ? null : { cx: c.cx, cy: c.cy, k: Math.min(1, c.k) };
      lockRect = null; layout(); canvasShow();
    };
    // Vai até onde dá no caminho entre o canvas de agora e o pedido; true se mudou
    const canvasTry = (want) => {
      const from = canvasNow(); if (!from) return false;
      const at = (t) => ({ cx: from.cx + (want.cx - from.cx) * t, cy: from.cy + (want.cy - from.cy) * t, k: from.k + (want.k - from.k) * t });
      if (canvasOk(want)) { canvasPut(want); return true; }
      let lo = 0, hi = 1;
      for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if (canvasOk(at(mid))) lo = mid; else hi = mid; }
      stage.classList.add("locked"); clearTimeout(lockFlash); lockFlash = setTimeout(() => stage.classList.remove("locked"), 300);
      if (lo < 1e-4) return false;
      canvasPut(at(lo)); return true;
    };
    const canvasFields = {};
    const canvasShow = () => {
      const f = usefulRect(), c = canvasNow(); if (!f || !c) return;
      canvasCur.textContent = Math.round(f.w) + " × " + Math.round(f.h) + " px";
      if (canvasFields.k) canvasFields.k.value = (c.k * 100).toFixed(1);
      if (typeof paintMode === "function") paintMode();
    };
    const canvasRow = (key, label, unit, step, big, decimals, get, want) => {
      const r = el("div", "align-ctl");
      const inp = document.createElement("input"); inp.type = "text"; inp.className = "lent-num align-num"; inp.inputMode = "decimal"; inp.setAttribute("aria-label", "Canvas " + label); inp.title = unit;
      const go = (v) => { const c = canvasNow(); if (!c || isNaN(v)) { canvasShow(); return; } if (canvasTry(want(c, v))) save(); canvasShow(); };
      inp.addEventListener("change", () => go(parseFloat(inp.value.trim().replace(",", "."))));
      inp.addEventListener("focus", () => inp.select());
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") inp.blur(); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); canvasShow(); inp.blur(); } });
      const stepBtn = (icon, sign) => button("", (e) => { const c = canvasNow(); if (c) go(get(c) + sign * (e && e.shiftKey ? big : step)); }, { icon, kind: "btn-secondary", title: (sign > 0 ? "+" : "−") + step + " (⇧ " + big + ")" });
      r.append(el("span", "align-lab", label), stepBtn("minus", -1), inp, stepBtn("plus", 1));
      canvasFields[key] = inp; canvasBlock.appendChild(r);
    };
    // (mover o canvas saiu: decisão do dono, 2026-11-27; escolher outra parte da cena é mover as fotos)
    canvasRow("k", "Size", "Percent of the full canvas (100 = the largest; it never goes above) · steps of 0.1 (⇧ 1)", 0.1, 1, 1, (c) => c.k * 100, (c, v) => ({ cx: c.cx, cy: c.cy, k: Math.max(0.02, Math.min(1, v / 100)) }));
    { const row = el("div", "align-resets");
      // (o maior canvas que as fotos ainda cobrem, em volta do centro de agora; e de volta ao canvas inteiro, até onde as fotos deixam)
      row.appendChild(button("Fit to photos", () => {
        const c = canvasNow(), B = canvasFull(); if (!c || !B) return;
        let lo = c.k, hi = 1;
        const centered = (k) => { const w = B.w * k, h = B.h * k; return { cx: Math.max(B.x + w / 2, Math.min(B.x + B.w - w / 2, c.cx)), cy: Math.max(B.y + h / 2, Math.min(B.y + B.h - h / 2, c.cy)), k }; };
        if (canvasOk(centered(1))) lo = 1; else for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (canvasOk(centered(mid))) lo = mid; else hi = mid; }
        if (lo > c.k + 1e-6) { canvasPut(centered(lo)); save(); }
      }, { kind: "btn-secondary", title: "Make the canvas as large as the photos still cover, around where it is now" }));
      // Reset canvas: de volta ao canvas inteiro. Se alguma foto já não o cobre (foi diminuída ou movida depois de o
      // canvas diminuir), avisa e oferece voltar tudo junto, canvas e fotos (decisão do dono, 2026-11-27)
      row.appendChild(button("Reset canvas", () => {
        if (!canvasSet(st)) return;
        if (canvasOk({ cx: 0, cy: 0, k: 1 })) { canvasPut({ cx: 0, cy: 0, k: 1 }); save(); return; }
        dialog("Reset the canvas and the photos?",
          "The canvas cannot go back to its full size as the photos are now: some of them no longer cover it, and no photo is enlarged. \"Fit to photos\" makes the canvas as large as they still cover. To get the full canvas back, the photos go back to where they started too.",
          [{ label: "Cancel", primary: true, cancel: true }, { label: "Reset canvas and photos", onClick: () => { st.align.canvas = null; lockRect = null; resetTo(true); } }]);
      }, { kind: "btn-secondary", title: "Back to the full canvas" }));
      canvasBlock.appendChild(row); }
    // (a explicação fica num "?" ao lado do nome, na caixa padrão; pedido do dono, 2026-11-27)
    canvasBlock.querySelector(".align-title-name").appendChild(makeTip("The canvas cannot go past the photos. A smaller canvas means fewer pixels in the output; no photo is enlarged."));
    // Seletor "foto / canvas" à direita do título (pedido do dono, 2026-11-27: no lugar da ferramenta na barra): um
    // ícone de fotografia e um de canvas; o escolhido decide o bloco do painel e o que as alças da foto grande mexem
    const modeSegs = [];
    const modeSeg = () => {
      const seg = el("span", "align-mode-seg");
      // (ícones próprios, de traço fino; pedido do dono, 2026-11-27: a fotografia, e o canvas como a prancheta do
      // Illustrator, um quadro com as linhas passando dos cantos)
      const thin = (inner) => '<svg viewBox="0 0 16 14" width="16" height="14" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' + inner + "</svg>";
      [["photo", thin('<rect x="1.5" y="1.5" width="13" height="11"/><path d="M1.5 10.5l3.8-3.8 2.6 2.6 1.9-1.9 4.7 4.7"/><circle cx="10.8" cy="4.6" r="1.1"/>'), "Photo: move, resize and rotate the photo"], ["canvas", thin('<path d="M4.5 0.5v13M11.5 0.5v13M0.5 3.5h15M0.5 10.5h15"/>'), "Canvas: make the canvas smaller. No photo is enlarged; a smaller canvas means fewer pixels in the output"]].forEach(([key, svg, title]) => {
        const b = el("button", "align-mode-btn"); b.type = "button"; b.dataset.mode = key; b.innerHTML = svg; b.title = title; b.setAttribute("aria-label", title);
        b.addEventListener("click", () => { exp.alignCanvasMode = key === "canvas"; paintMode(); });
        seg.appendChild(b);
      });
      modeSegs.push(seg); return seg;
    };
    const paintMode = () => {
      const on = !!exp.alignCanvasMode && !rigStep;
      // (a largura do nome "This photo", medida enquanto ele está à vista, vai para o nome "Canvas")
      { const tn = self.querySelector("h3").firstChild, nameEl = canvasBlock.querySelector(".align-title-name");
        if (tn && tn.nodeType === 3 && self.offsetParent) { const rg = document.createRange(); rg.selectNodeContents(tn); const w = rg.getBoundingClientRect().width; if (w > 0 && !exp.alignAll) exp.alignTitleW = w; }
        if (nameEl && exp.alignTitleW) nameEl.style.minWidth = exp.alignTitleW + "px"; }
      stage.dataset.canvas = on ? "1" : "";
      modeSegs.forEach((seg) => { [...seg.children].forEach((b) => { const sel = (b.dataset.mode === "canvas") === on; b.classList.toggle("on", sel); b.setAttribute("aria-pressed", sel ? "true" : "false"); }); seg.classList.toggle("canvas-changed", canvasSet(st)); });
    };
    if (!rigStep) {
      { const h3 = self.querySelector("h3"); h3.insertBefore(modeSeg(), h3.childNodes[1] || null); }
      { const h3 = canvasBlock.querySelector("h3"); h3.insertBefore(modeSeg(), h3.childNodes[1] || null); }
    }
    paintMode();
    if (rigStep) canvasBlock.remove();  // (no passo 3 do Align cameras a ferramenta não existe: o canvas é o do rig)
    // Alças do canvas (só as quatro dos cantos; pedido do dono, 2026-11-27) e o gesto
    [[0, 0], [1, 0], [0, 1], [1, 1]].forEach(([fx, fy]) => {
      const h = el("div", "align-canvas-handle"); h.dataset.fx = fx; h.dataset.fy = fy; h.style.left = fx * 100 + "%"; h.style.top = fy * 100 + "%";
      h.style.cursor = fx === 0.5 ? "ns-resize" : fy === 0.5 ? "ew-resize" : fx === fy ? "nwse-resize" : "nesw-resize";
      ratio.appendChild(h);
    });
    const canvasDown = (e) => {
      const f = usefulRect(), c0 = canvasNow(); if (!f || !c0) return;
      const r = stage.getBoundingClientRect();
      const world = (ev) => ({ x: (ev.clientX - r.left - stage.clientLeft - cx) / scaleK, y: (ev.clientY - r.top - stage.clientTop - cy) / scaleK });
      const handle = e.target.classList && e.target.classList.contains("align-canvas-handle") ? e.target : null;
      if (!handle) return;
      let moved = false;
      const fx = handle ? +handle.dataset.fx : 0, fy = handle ? +handle.dataset.fy : 0;
      // (pela alça: a mesma proporção, em volta do centro do canvas, que não sai do lugar; pedido do dono, 2026-11-27)
      const O = { x: c0.cx, y: c0.cy }, H0 = { x: f.x + f.w * fx, y: f.y + f.h * fy }, d0 = Math.max(1, Math.hypot(H0.x - O.x, H0.y - O.y));
      const move = (ev) => {
        const p = world(ev);
        // (a distância do mouse ao centro, medida na direção da alça)
        const proj = ((p.x - O.x) * (H0.x - O.x) + (p.y - O.y) * (H0.y - O.y)) / d0;
        const k = Math.max(0.02, Math.min(1, c0.k * Math.max(0.01, proj) / d0));
        moved = canvasTry({ cx: c0.cx, cy: c0.cy, k }) || moved;
      };
      const end = () => { stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", end); stage.removeEventListener("pointercancel", end); stage.classList.remove("canvas-drag"); if (moved) save(); };
      stage.classList.add("canvas-drag");
      stage.addEventListener("pointermove", move); stage.addEventListener("pointerup", end); stage.addEventListener("pointercancel", end);
    };
    const curTagEl = self.querySelector("h3 .align-cur"), curTagText = curTagEl.textContent;
    const paintAll = (first) => {
      const on = !!exp.alignAll;
      allBtn.classList.toggle("on", on); allBtn.setAttribute("aria-pressed", on ? "true" : "false");
      allBtn.title = on ? "Editing all photos: every change made here goes to all of them. Click to go back to one photo at a time." : "Edit all photos: every change made to a photo goes to all of them";
      allBtn.setAttribute("aria-label", allBtn.title);
      self.classList.toggle("all-on", on); strip.classList.toggle("all-on", on); stage.classList.toggle("all-on", on);
      self.querySelector("h3").firstChild.textContent = on ? "All photos" : "This photo";
      curTagEl.textContent = on && items.length > 1 ? pad(items[0].order || 1) + "–" + pad(items[items.length - 1].order || items.length) : curTagText;
      const rowLab = anchorPop.querySelector(".align-anchor-lab"); if (rowLab) rowLab.textContent = on ? "Canvas" : "Photo";
      [...anchorGrid.children].forEach((d, i) => { d.title = "Anchor for Size and Rotate: " + ANCHOR_NAMES[i].toLowerCase() + " of the " + (on ? "canvas" : "photo"); d.setAttribute("aria-label", d.title); });
      resetOne.disabled = on;  // (com a edição global ligada, "Reset photo" fica desligado; pedido do dono, 2026-11-26)
      if (!first) { anchorShow(); layout(); }
    };
    const rigNotes = () => {
      const txt = rigMode && st.align.auto ? st.align.auto[item.file] : "";
      const v = txt ? txt.split(",").map(Number) : null;
      const show = { dx: v && v[0].toFixed(0), dy: v && v[1].toFixed(0), scale: v && (v[2] * 100).toFixed(1), rot: v && v[3].toFixed(2) };
      const now = { dx: a.dx.toFixed(0), dy: a.dy.toFixed(0), scale: (a.scale * 100).toFixed(1), rot: a.rot.toFixed(2) };
      // (a etiqueta acompanha a miniatura: espelhada também conta; decisão do dono, 2026-11-26)
      let any = rigEdited(item.file, a);
      ["dx", "dy", "scale", "rot"].forEach((key, i) => {
        const inp = fields[key], row = inp && inp.closest(".align-ctl");
        if (!row) return;
        const on = !!v && Number(now[key]) !== Number(show[key]);  // (o número mostrado é outro; "-0" e "0" são o mesmo)
        inp.classList.toggle("rig-edited", on);
        let note = row.querySelector(".align-rig");
        if (on && !note) { note = el("span", "align-rig"); row.appendChild(note); }
        if (note) { note.textContent = on ? "Rig " + String(Number(show[key]) === 0 ? show[key].replace("-", "") : show[key]) : ""; note.classList.toggle("hidden", !on); }
      });
      rigTag.classList.toggle("hidden", !any);
    };
    const sync = () => { fields.dx.value = a.dx.toFixed(0); fields.dy.value = a.dy.toFixed(0); fields.scale.value = (a.scale * 100).toFixed(1); fields.rot.value = a.rot.toFixed(2); markPosDots(); rigNotes(); anchorShow(); };
    rigNotes();
    paintAll(true);
    let saveTimer = 0;
    // Fim de uma mudança: vai para a sessão, para session.json (logo em seguida) e vira um passo do desfazer
    const save = () => {
      clearTimeout(saveSoonTimer);
      if (alignBlank(a)) delete st.align.byFile[item.file]; else st.align.byFile[item.file] = Object.assign({}, a);
      clearTimeout(saveTimer);
      if (rigStep) rigStep.changed();  // (passo 3 do Align cameras: nada vai para o disco; cada mudança vira logo um passo do ⌘Z)
      else saveTimer = setTimeout(() => alignSave(session, st), 150);
      expTrack();
    };
    // Para gestos contínuos (roda): um passo só depois de parar
    let saveSoonTimer = 0;
    const saveSoon = () => { clearTimeout(saveSoonTimer); saveSoonTimer = setTimeout(save, 350); };

    // Tamanhos reais e as imagens das camadas
    const sizes = {};
    let scaleK = 1, cx = 0, cy = 0, baseK = 1;  // canvas (px do original) → tela; baseK: a escala com zoom 100%
    // Zoom e deslocamento da prévia (só a vista; não mexe nas fotos): a roda aproxima e afasta, espaço + arrastar desloca
    if (!exp.alignView) exp.alignView = { zoom: 1, px: 0, py: 0 };
    const view = exp.alignView;
    const layerOf = {};
    const makeLayer = (it, key) => {
      const l = el("div", "align-layer" + (key ? " align-ref" : " align-current"));
      const im = document.createElement("img"); im.alt = "";
      l.appendChild(im);
      if (key) { const tint = el("div", "align-tint"); tint.style.background = REF_COLORS[key]; l.appendChild(tint); }
      photoUrl(it.file, 1600).then((url) => { if (url) im.src = url; });
      return l;
    };
    // Na ordem da lista References (pedido do dono, 2026-11-16): a Previous photo por cima, a atual no meio e a Next
    // photo embaixo; as referências tingidas. Cada camada com a sua opacidade (onion skin)
    const order = [];
    if (!playing) ["prev", "next"].forEach((key) => { const k = refIndex[key]; if (alignPrefs[key] && k >= 0 && k < n && k !== cur && !order.some((o) => o.k === k)) order.push({ k, key }); });
    const refKeyOf = {};
    order.forEach((o) => { layerOf[o.k] = makeLayer(items[o.k], o.key); refKeyOf[o.k] = o.key; });
    layerOf[cur] = makeLayer(item, "");
    order.filter((o) => o.key === "next").forEach((o) => layers.appendChild(layerOf[o.k]));
    layers.appendChild(layerOf[cur]);
    order.filter((o) => o.key === "prev").forEach((o) => layers.appendChild(layerOf[o.k]));
    // Tocando: uma camada por foto, todas no lugar; só a da vez aparece
    let playAt = cur;
    const showFrame = (k) => {
      playAt = k;
      Object.keys(layerOf).forEach((j) => { layerOf[j].style.visibility = +j === k ? "visible" : "hidden"; });
      [...strip.children].filter((x) => !x.classList.contains("gone")).forEach((li, j) => li.classList.toggle("selected", j === k));
      where.textContent = (rigStep ? "Camera " : "Photo ") + pad(items[k].order || k + 1) + " of " + pad(n) + " · playing";
      tagText = "Photo " + pad(items[k].order || k + 1) + " of " + pad(n) + " · as it will be after the alignment";
      tag.textContent = tagText + (Math.abs(view.zoom - 1) > 0.001 ? " · zoom " + Math.round(view.zoom * 100) + "%" : "");
    };
    if (playing) {
      items.forEach((it, k) => { if (k !== cur) { layerOf[k] = makeLayer(it, ""); layerOf[k].classList.remove("align-current"); layers.appendChild(layerOf[k]); } });
      stage.classList.add("playing", "clean");
      panel.classList.add("playing");
    }

    // A área útil é o canvas (o recorte na proporção escolhida); a foto tem de cobri-lo sempre
    const usefulRect = () => commonFrame(items, sizes, st);  // o recorte é o canvas inteiro
    const layout = () => {
      const W = stage.clientWidth, H = stage.clientHeight;
      if (!W || !H || !sizes[item.file]) return;
      // Escala da tela: a maior foto (com margem) cabe inteira com zoom 100%
      let maxW = 0, maxH = 0;
      items.forEach((it) => { const sz = sizes[it.file]; if (sz) { maxW = Math.max(maxW, sz.w); maxH = Math.max(maxH, sz.h); } });
      baseK = Math.min(W / (maxW * 1.12), H / (maxH * 1.12)); scaleK = baseK * view.zoom;
      const frame = commonFrame(items, sizes, st);
      // Limite do deslocamento: sempre ao menos 80 px do canvas (ou metade dele, se for menor) à vista
      if (frame) {
        const fw = frame.w * scaleK, fh = frame.h * scaleK, mx = Math.min(80, fw / 2), my = Math.min(80, fh / 2);
        view.px = Math.max(mx - W / 2 - (frame.x * scaleK + fw), Math.min(W / 2 - mx - frame.x * scaleK, view.px));
        view.py = Math.max(my - H / 2 - (frame.y * scaleK + fh), Math.min(H / 2 - my - frame.y * scaleK, view.py));
      }
      cx = W / 2 + view.px; cy = H / 2 + view.py;
      tag.textContent = tagText + (Math.abs(view.zoom - 1) > 0.001 ? " · zoom " + Math.round(view.zoom * 100) + "%" : "");
      if (!frame) { common.style.display = "none"; ratio.style.display = "none"; box.style.display = "none"; cf.textContent = "Could not work out the canvas from the photo sizes."; cf.classList.add("exp-warn"); return; }
      cf.classList.remove("exp-warn");
      Object.keys(layerOf).forEach((k) => {
        const it = items[k], sz = sizes[it.file], l = layerOf[k]; if (!sz) { l.style.display = "none"; return; }
        const al = +k === cur ? a : effectiveAlign(sz, alignOf(st, it.file), frame, st);
        const w = sz.w * scaleK, h = sz.h * scaleK;
        l.style.display = ""; l.style.width = w + "px"; l.style.height = h + "px";
        l.style.left = (cx + al.dx * scaleK - w / 2) + "px"; l.style.top = (cy + al.dy * scaleK - h / 2) + "px";
        l.style.transform = "scale(" + al.scale + ") rotate(" + al.rot + "deg)";
        l.querySelector("img").style.transform = flipCss(alignFlip(al)).trim();  // (a moldura e as alças não espelham)
        l.style.opacity = playing ? 1 : l.classList.contains("align-ref") ? opOf(refKeyOf[k]) : alignPrefs.opacity;
        if (playing) box.style.display = "none";
        else if (+k === cur) { box.style.display = ""; box.style.width = w + "px"; box.style.height = h + "px"; box.style.left = l.style.left; box.style.top = l.style.top; box.style.transform = l.style.transform;
          // alças com o mesmo tamanho na tela, seja qual for o zoom da foto
          const inv = 1 / al.scale; [...box.children].forEach((hd) => { hd.style.setProperty("--inv", inv); }); }
      });
      anchorPlace();
      canvasShow();
      // Proporção de um tamanho: a mais próxima das quatro; "~" quando não é exata
      // (em pé, 3:2 é 2:3: o mesmo nome dos botões do Aspect ratio)
      const rn = (w, h) => { const n = ratioName(w, h); const exact = Math.abs(Math.max(w, h) / Math.min(w, h) - RATIOS[n]) < 0.01; const shown = h > w ? RATIO_TURNED[n] || n : n; return exact ? shown : "~" + shown; };
      // Um quadro só: o canvas, que é o recorte (neon, sólido); fora dele a prévia escurece
      common.style.display = "none";
      ratio.style.display = ""; ratio.classList.add("free");
      ratio.style.left = (cx + frame.x * scaleK) + "px"; ratio.style.top = (cy + frame.y * scaleK) + "px"; ratio.style.width = (frame.w * scaleK) + "px"; ratio.style.height = (frame.h * scaleK) + "px";
      ratio.setAttribute("data-size", "Canvas · " + Math.round(frame.w) + " × " + Math.round(frame.h) + " px · " + rn(frame.w, frame.h));
      // Guia "cabos e o que está fora do canvas" desligada: as fotos aparecem só dentro do canvas
      { const fl = cx + frame.x * scaleK, ft = cy + frame.y * scaleK, fw2 = frame.w * scaleK, fh2 = frame.h * scaleK;
        layers.style.clipPath = stage.classList.contains("clean") || playing ? "inset(" + Math.max(0, ft) + "px " + Math.max(0, W - fl - fw2) + "px " + Math.max(0, H - ft - fh2) + "px " + Math.max(0, fl) + "px)" : ""; }
      const sz = sizes[item.file];
      cf.textContent = "Canvas " + Math.round(frame.w) + " × " + Math.round(frame.h) + " px (" + rn(frame.w, frame.h) + ")" + (sz ? " · this photo " + sz.w + " × " + sz.h + " px (" + rn(sz.w, sz.h) + ")" : "");
      cf.title = "The canvas is what every export gets: what every photo covers as shot and, with an aspect ratio, the largest frame in that ratio inside it. No photo is enlarged on its own; each one is moved, resized and rotated behind the canvas.";
    };
    Promise.all(items.map((it) => alignSizeOf(session, st, it.file).then((sz) => { if (sz) sizes[it.file] = sz; }))).then(() => {
      wait.remove();
      if (!sizes[item.file]) { cf.textContent = "Could not read the size of this photo."; cf.classList.add("exp-warn"); return; }
      const frame0 = commonFrame(items, sizes, st);
      if (frame0) Object.assign(a, effectiveAlign(sizes[item.file], a, frame0, st));  // o que vale para esta foto (só grava quando a pessoa mexer)
      sync(); layout(); markPosDots();
      if (playing) pl.attach({ show: showFrame, at: () => playAt });
    });
    if (window.ResizeObserver) new ResizeObserver(() => { layout(); fitTools(); }).observe(stage);
    fitTools();

    // Etiquetas da prévia (o tamanho do canvas e a instrução embaixo): somem enquanto o mouse se mexe sobre a prévia ou
    // o espaço está seguro, e voltam 2 s depois de parar
    let quietTimer = 0;
    const quiet = () => { stage.classList.add("quiet"); clearTimeout(quietTimer); quietTimer = setTimeout(() => { if (exp.spaceDown) quiet(); else stage.classList.remove("quiet"); }, 2000); };
    stage.addEventListener("pointermove", quiet);
    stage.addEventListener("wheel", quiet, { passive: true });
    exp.alignQuiet = quiet;
    exp.alignLayout = layout;
    // Gestos na prévia: mover (arrastar a prévia ou o meio da caixa), redimensionar (cantos da caixa ou a roda),
    // girar (alça de cima ou ⌥ + roda). Todos presos à área útil (lockStart/tryApply).
    let drag = null;
    const centerOnScreen = () => { const r = stage.getBoundingClientRect(); return { x: r.left + cx + a.dx * scaleK, y: r.top + cy + a.dy * scaleK }; };
    // O mouse está em cima da foto que está sendo alinhada? (conta o giro e o tamanho dela)
    const overPhoto = (e) => {
      const c = centerOnScreen(); const t = -(a.rot || 0) * Math.PI / 180;
      const dx = e.clientX - c.x, dy = e.clientY - c.y;
      const x = dx * Math.cos(t) - dy * Math.sin(t), y = dx * Math.sin(t) + dy * Math.cos(t);
      return Math.abs(x) <= box.offsetWidth * a.scale / 2 && Math.abs(y) <= box.offsetHeight * a.scale / 2;
    };
    stage.addEventListener("pointermove", (e) => { if (!drag && sizes[item.file]) stage.dataset.over = overPhoto(e) ? "in" : "out"; });
    // Zoom da vista (30% a 800%) mantendo no lugar o ponto da foto que está sob o mouse
    const zoomAnchor = (e) => { const r = stage.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top; return { mx, my, ux: (mx - cx) / scaleK, uy: (my - cy) / scaleK }; };
    const zoomTo = (p, zoom) => {
      view.zoom = Math.max(0.3, Math.min(8, zoom));
      const k = baseK * view.zoom, W = stage.clientWidth, H = stage.clientHeight;
      view.px = p.mx - W / 2 - p.ux * k; view.py = p.my - H / 2 - p.uy * k;
      layout();
    };
    const zoomAt = (e, factor) => zoomTo(zoomAnchor(e), view.zoom * factor);
    stage.addEventListener("pointermove", (e) => { stage.classList.toggle("alt", e.altKey); });
    exp.alignAlt = (on) => stage.classList.toggle("alt", on);  // (a tecla muda o cursor na hora, sem mexer o mouse)
    // Enquanto o botão está apertado o cursor é o mesmo na tela toda, não só em cima da foto grande
    const holdCursor = (value) => { document.body.style.setProperty("--drag-cursor", value || getComputedStyle(stage).cursor); document.body.classList.add("align-drag"); };
    stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("button") || e.target.closest(".align-tools, .align-play, .align-flyout") || !sizes[item.file]) return;
      e.preventDefault();
      // Tocando a sequência: clicar ou arrastar na foto grande sai do modo de tocar, e o mesmo gesto, se a pessoa
      // segurar e arrastar, já desloca a vista (pedidos do dono, 2026-11-25). A tela é refeita ao parar, então quem
      // continua o gesto é o editor novo (exp.alignStartPan).
      if (playing) { const ev = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY }; pl.playStop(); if (exp.alignStartPan) exp.alignStartPan(ev); return; }
      const toolNow = alignPrefs.tool || "handles";
      stage.setPointerCapture(e.pointerId);
      // Zoom: um clique aproxima (com Alt, afasta); segurar e arrastar para a direita aproxima, para a esquerda afasta
      if (toolNow === "zoom" && !exp.spaceDown && !playing) { drag = { kind: "zoom", x: e.clientX, zoom: view.zoom, at: zoomAnchor(e), moved: false, alt: e.altKey, ev: e }; return; }
      // Modo "Canvas" (o seletor do painel): as alças do canvas mudam o tamanho dele; arrastar em qualquer outro
      // lugar desloca a vista (a foto não se mexe nesse modo)
      if (exp.alignCanvasMode && !playing) {
        if (!exp.spaceDown && e.target.classList.contains("align-canvas-handle")) { canvasDown(e); return; }
        document.body.classList.add("photo-drag");
        drag = { kind: "pan", x: e.clientX, y: e.clientY, px: view.px, py: view.py }; stage.classList.add("panning"); holdCursor("grabbing"); return;
      }
      // Pointer: fora da foto que está sendo alinhada, arrastar desloca a vista (pedido do dono, 2026-11-24)
      const onPart = e.target === rotHandle || e.target.classList.contains("align-handle");
      if (toolNow === "handles" && !onPart && !exp.spaceDown && !playing) return;  // só as alças: arrastar em outro lugar não faz nada
      if (playing || exp.spaceDown || toolNow === "pan" || (toolNow === "pointer" && !onPart && !overPhoto(e))) {
        document.body.classList.add("photo-drag");  // a mão fechada continua fora da prévia
        drag = { kind: "pan", x: e.clientX, y: e.clientY, px: view.px, py: view.py }; stage.classList.add("panning"); holdCursor("grabbing"); return; }
      lockStart();
      const c = centerOnScreen();
      const byHandle = toolNow === "pointer" || toolNow === "handles";
      if (toolNow === "rotate" || (byHandle && e.target === rotHandle)) {
        // (o gesto é medido a partir do centro da foto como estava no começo, e o giro é aplicado em volta da âncora:
        // medido a partir da âncora, com ela perto da alça, um movimento pequeno do mouse virava um giro enorme;
        // gravação do dono, 2026-11-26)
        drag = { kind: "rot", rot: a.rot, c, angle: Math.atan2(e.clientY - c.y, e.clientX - c.x) }; stage.classList.add("rotating");
      } else if (toolNow === "scale" || (byHandle && e.target.classList.contains("align-handle"))) {
        drag = { kind: "scale", scale: a.scale, c, dist: Math.max(1, Math.hypot(e.clientX - c.x, e.clientY - c.y)) }; stage.classList.add("resizing");
        // (o cursor fica o mesmo enquanto o botão está apertado, esteja o mouse em cima do que estiver)
        stage.dataset.resize = e.target.classList.contains("align-handle-tr") || e.target.classList.contains("align-handle-bl") ? "nesw" : "nwse";
      } else {
        drag = { kind: "move", x: e.clientX, y: e.clientY, dx: a.dx, dy: a.dy }; stage.classList.add("dragging");
      }
      // O cursor do gesto, e não o que a foto grande tinha naquele ponto: girando pela alça com o Select, o cursor
      // virava a mão (era o da área fora da foto); visto na gravação do dono, 2026-11-25
      holdCursor(drag.kind === "rot" ? getComputedStyle(rotHandle).cursor : drag.kind === "scale" ? (stage.dataset.resize === "nesw" ? "nesw-resize" : "nwse-resize") : "move");
    });
    let moveEv = null, moveRaf = 0;
    stage.addEventListener("pointermove", (e) => {
      if (!drag) return;
      moveEv = e;
      if (!moveRaf) moveRaf = requestAnimationFrame(() => { moveRaf = 0; if (drag && moveEv) dragMove(moveEv); });
    });
    const dragMove = (e) => {
      if (drag.kind === "pan") { view.px = drag.px + e.clientX - drag.x; view.py = drag.py + e.clientY - drag.y; layout(); return; }
      if (drag.kind === "zoom") {
        if (!drag.moved && Math.abs(e.clientX - drag.x) < 4) return;
        if (!drag.moved) { drag.moved = true; stage.classList.add("zooming"); holdCursor(); }
        zoomTo(drag.at, drag.zoom * Math.exp((e.clientX - drag.x) * 0.008));
        return;
      }
      const c = drag.c || centerOnScreen();
      if (drag.kind === "move") {
        const tx = drag.dx + (e.clientX - drag.x) / scaleK, ty = drag.dy + (e.clientY - drag.y) / scaleK;
        tryApply((cand) => { cand.dx = tx; cand.dy = ty; });
        // Encostou no limite: o gesto passa a contar a partir daqui. Voltando o mouse, a foto já volta junto, sem a
        // pessoa ter de refazer o caminho até o ponto em que ela parou (pedido do dono, 2026-11-26)
        if (Math.abs(a.dx - tx) > 1e-6 || Math.abs(a.dy - ty) > 1e-6) { drag.x = e.clientX; drag.y = e.clientY; drag.dx = a.dx; drag.dy = a.dy; }
      }
      else if (drag.kind === "scale") tryApply((cand) => { cand.scale = Math.max(0.05, Math.min(20, drag.scale * Math.max(1, Math.hypot(e.clientX - c.x, e.clientY - c.y)) / drag.dist)); });
      else { const ang = Math.atan2(e.clientY - c.y, e.clientX - c.x); let d = (ang - drag.angle) * 180 / Math.PI; if (e.shiftKey) d = Math.round(d / 15) * 15; tryApply((cand) => { cand.rot = Math.round((drag.rot + d) * 100) / 100; }); }
      sync(); layout();
    };
    const endDrag = (e) => {
      if (!drag) return;
      if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; if (moveEv) dragMove(moveEv); }  // a última posição do mouse vale
      const pan = drag.kind === "pan" || drag.kind === "zoom";
      if (drag.kind === "zoom" && !drag.moved && e && e.type === "pointerup") zoomTo(drag.at, drag.zoom * (drag.alt ? 1 / 1.5 : 1.5));
      drag = null; stage.classList.remove("dragging", "resizing", "rotating", "panning", "zooming"); document.body.classList.remove("photo-drag", "align-drag");
      if (pan) return;  // deslocar a vista não muda a foto
      a.dx = Math.round(a.dx); a.dy = Math.round(a.dy); sync(); layout(); save();
    };
    stage.addEventListener("pointerup", endDrag); stage.addEventListener("pointercancel", endDrag); stage.addEventListener("lostpointercapture", endDrag);
    stage.addEventListener("dragstart", (e) => e.preventDefault());
    stage.addEventListener("wheel", (e) => {
      if (!sizes[item.file]) return;
      e.preventDefault();
      const d = Math.max(-40, Math.min(40, e.deltaY));
      // Pinça do trackpad (chega como roda + Ctrl, sem a tecla Ctrl apertada): zoom da vista
      if (e.ctrlKey && !exp.ctrlDown && !e.metaKey) { zoomAt(e, Math.exp(-d * 0.012)); return; }
      // Ctrl (ou ⌘) + roda: desloca a vista para cima e para baixo; com Alt junto, para os lados. A foto não se mexe
      // (correção do dono, 2026-11-24: é a vista, como nos programas da Adobe)
      if (e.ctrlKey || e.metaKey) { if (e.altKey) view.px -= d * 1.5; else view.py -= d * 1.5; layout(); return; }
      if (e.altKey && !playing) {  // ⌥ + roda: gira a foto
        lockStart();
        tryApply((cand) => { cand.rot = Math.round((cand.rot - d * 0.01) * 100) / 100; });
        sync(); layout(); saveSoon();
        return;
      }
      // Roda: zoom da vista (30% a 800%), em volta do ponto sob o mouse
      zoomAt(e, Math.exp(-d * 0.004));
    }, { passive: false });
    exp.keyMove = (ddx, ddy, big) => { const step = big ? 10 : 1; stepOnce((cand) => { cand.dx += ddx * step; cand.dy += ddy * step; }); };
    exp.alignStartPan = (ev) => {
      try { stage.setPointerCapture(ev.pointerId); } catch (_) { /* (o botão já foi solto) */ }
      document.body.classList.add("photo-drag");
      drag = { kind: "pan", x: ev.clientX, y: ev.clientY, px: view.px, py: view.py }; stage.classList.add("panning"); holdCursor("grabbing");
    };
    // Passo 3 do Align cameras: os controles de tocar ficam sobre a foto grande, no canto de cima à direita, como na
    // tela cheia da janela principal (forma Y4, escolha do dono em 2026-11-25)
    // Ela se comporta como a barra de ferramentas, só que em cima: fica no lugar, apagada, e acende com o mouse na
    // área dela; em foto grande estreita, os controles quebram de linha (pedidos do dono, 2026-11-25)
    {
      const bar = el("div", "align-play"); bar.id = "alignPlayBar"; pl.transport(bar);
      stage.append(bar);
      const playNear = (near) => { alignScreen.playNear = near; stage.classList.toggle("play-near", near); };
      if (alignScreen.playNear) stage.classList.add("play-near");
      stage.addEventListener("pointermove", (e) => {
        const r = stage.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
        const inBar = y < bar.offsetTop + bar.offsetHeight + TOOLS_PAD && x > bar.offsetLeft - TOOLS_PAD && x < bar.offsetLeft + bar.offsetWidth + TOOLS_PAD;
        playNear(inBar);
      });
      stage.addEventListener("pointerleave", () => playNear(false));
    }
    // Tocando: as setas trocam de foto (pausando) e as teclas das ferramentas e de mover não valem
    if (playing) { exp.keyMove = null; exp.alignToolKey = null; exp.keyNav = (d) => pl.playStep(d); }
  }

  function lentSizeRow(l, box, rerender, label) {
      const size = row(label || "Print size");
      const unitIn = l.unit === "in";
      const wField = numField(unitIn ? inText(l.widthCm) : cmText(l.widthCm), (v) => { l.widthCm = unitIn ? v * CM_PER_IN : v; rerender(); }, { width: "64px" });
      const hField = numField(unitIn ? inText(l.heightCm) : cmText(l.heightCm), (v) => { l.heightCm = unitIn ? v * CM_PER_IN : v; rerender(); }, { width: "64px" });
      size.append(wField, el("span", "lent-x", "×"), hField);
      size.appendChild(segmented([["cm", "cm"], ["in", "in"]], l.unit, (v) => { l.unit = v; rerender(); }));
      const swap = button("", () => { const w = l.widthCm; l.widthCm = l.heightCm; l.heightCm = w; rerender(); }, { icon: "swap", title: "Swap width and height" });
      swap.classList.add("btn-small");
      size.appendChild(swap);
      const presets = el("span", "chips lent-presets");
      // Em cm: tamanhos de foto métricos; em polegadas: os americanos (4 × 6, 5 × 7, 8 × 10, Letter)
      const presetList = unitIn
        ? [["4 × 6", 4 * CM_PER_IN, 6 * CM_PER_IN], ["6 × 4", 6 * CM_PER_IN, 4 * CM_PER_IN], ["5 × 7", 5 * CM_PER_IN, 7 * CM_PER_IN], ["8 × 10", 8 * CM_PER_IN, 10 * CM_PER_IN], ["Letter", 8.5 * CM_PER_IN, 11 * CM_PER_IN]]
        : [["10 × 15", 10, 15], ["15 × 10", 15, 10], ["20 × 30", 20, 30], ["30 × 20", 30, 20], ["A4", 21, 29.7]];
      presetList.forEach(([t, w, h]) => {
        const c = el("button", "chip" + (Math.abs(l.widthCm - w) < 0.05 && Math.abs(l.heightCm - h) < 0.05 ? " on" : ""), t);
        c.addEventListener("click", () => { l.widthCm = w; l.heightCm = h; rerender(); });
        presets.appendChild(c);
      });
      size.appendChild(presets);
      box.appendChild(size);
  }

  // Deslizar a altura de um bloco de "antes" para a altura de agora (o conteúdo novo já está lá).
  // Com fade: o conteúdo novo aparece aos poucos.
  const EASE_MS = 220;
  function slideHeight(node, from, opts) {
    if (!node || !node.animate || node.classList.contains("hidden")) return;
    const to = node.offsetHeight;
    if (Math.abs(to - from) < 2) return;
    // flex-grow 0 durante a animação: um bloco que estica (a prévia no teatro) seguiria a altura
    node.animate([{ height: from + "px", overflow: "hidden", flexGrow: 0, flexShrink: 0 }, { height: to + "px", overflow: "hidden", flexGrow: 0, flexShrink: 0 }], { duration: EASE_MS, easing: "ease" });
    if (opts && opts.fade) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: EASE_MS, easing: "ease" });
  }
  // Fechar deslizando até 0 e então esconder (done: o que fazer no fim)
  function slideClosed(node, done) {
    if (!node || !node.animate || node.classList.contains("hidden")) { if (done) done(); return; }
    const a = node.animate([{ height: node.offsetHeight + "px", opacity: 1, overflow: "hidden" }, { height: "0px", opacity: 0, overflow: "hidden" }],
      { duration: EASE_MS, easing: "ease", fill: "forwards" });
    a.onfinish = () => { if (done) done(); a.cancel(); };
  }
  // Abrir deslizando de 0 (o bloco já visível)
  function slideOpen(node) {
    if (!node || !node.animate) return;
    node.animate([{ height: "0px", opacity: 0, overflow: "hidden" }, { height: node.offsetHeight + "px", opacity: 1, overflow: "hidden" }], { duration: EASE_MS, easing: "ease" });
  }

  // Prévia grande e fileira de miniaturas: abrem e fecham deslizando em vez de aparecer e sumir
  // de uma vez (a coluna é redesenhada a cada mudança; o que sai volta por um instante e fecha).
  // A fileira anima por uma caixa em volta dela (.export-strip-slot): a área que rola fica
  // intacta, com a barra de rolagem, e não muda de altura no fim. Depois, um empurrão na
  // rolagem: o WebKit do Mac às vezes desenha a fileira cortada até ela rolar.
  const SLIDE_MS = 240;
  function slideBlocks(outer, before, rows) {
    const nudge = (s) => { if (s) { s.scrollLeft += 1; s.scrollLeft -= 1; } };
    [".export-preview", ".export-strip-slot"].forEach((sel) => {
      const now = outer.querySelector(sel + ":not(.leaving)");
      const old = before[sel];
      // Entrando, ou redesenhada no meio da entrada (continua de onde a anterior estava)
      const midway = now && old.el && old.el.classList.contains("slide") && old.h < now.offsetHeight;
      if (now && (!old.el || midway)) {
        // Fecha sem transição, e só então liga a transição e abre (com a transição já ligada,
        // fechar também animaria, de 200 para 0, e a abertura não sairia do lugar)
        const h = now.offsetHeight;
        if (midway) now.style.height = old.h + "px"; else now.classList.add("slide-closed");
        void now.offsetHeight;
        now.classList.add("slide");
        now.classList.remove("slide-closed");
        now.style.height = h + "px";
        setTimeout(() => { now.classList.remove("slide"); now.style.height = ""; nudge(now.querySelector(".export-strip-scroll")); }, SLIDE_MS + 30);
      } else if (!now && old.el) {
        old.el.classList.add("leaving", "slide");
        old.el.style.height = old.h + "px";
        outer.insertBefore(old.el, rows);
        void old.el.offsetHeight;
        old.el.style.height = "";
        old.el.classList.add("slide-closed");
        setTimeout(() => old.el.remove(), SLIDE_MS + 30);
      }
    });
    const strip = outer.querySelector(".export-strip-slot:not(.leaving) .export-strip-scroll");
    if (strip) {
      setTimeout(() => nudge(strip), 50);
      strip.querySelectorAll("img").forEach((i) => i.addEventListener("load", () => nudge(strip), { once: true }));
    }
  }

  function renderExportSettings() {
    stopPreview();
    rigRefreshAll((session) => { framedCache.clear(); if (session.name === exp.active && !$("exportOverlay").classList.contains("hidden")) renderExportSettings(); });
    // Uma janela, três saídas (decisão do dono, 2026-10-30, opção A): Photos, Sequence e
    // Lenticular são seções com interruptor; as marcadas abrem as configurações, as
    // desmarcadas ficam recolhidas. A prévia de cima é a da seção em foco (exp.mode).
    // outer: prévia e fileira de miniaturas (não rolam); rows: o resto, que rola se faltar
    // altura. A fileira rola para o lado e não pode ficar dentro de outra área que rola
    // (o WebKit do Mac pinta as miniaturas deslocadas nesse caso).
    const outer = $("exportSettings");
    // O que está na tela agora, medido antes de sair (para a animação)
    const before = {};
    [".export-preview", ".export-strip-slot"].forEach((sel) => {
      const e = outer.querySelector(sel + ":not(.leaving)");
      before[sel] = { el: e, h: e ? e.offsetHeight : 0 };
    });
    const prevRows = outer.querySelector(".export-rows");
    const keepScroll = prevRows ? prevRows.scrollTop : 0;  // a coluna é redesenhada a cada mudança: mantém a rolagem
    outer.innerHTML = "";
    // (o teatro e o tocar do Framing só valem na aba Framing do passo 1)
    if (!(exp.step === 1 && !exp.aligning)) { if (outer.dataset.frTheater) { outer.classList.remove("theater", "theater-strip"); delete outer.dataset.frTheater; } exp.framingPlaying = false; }
    const rows = el("div", "export-rows");
    outer.appendChild(rows);
    renderExportSettings.restoreScroll = () => { if (keepScroll) { rows.scrollTop = keepScroll; requestAnimationFrame(() => { rows.scrollTop = keepScroll; }); } };
    // As caixas terminam no mesmo ponto que a prévia: o espaço da direita (18 px) é dividido
    // entre a barra de rolagem, quando ela existe e ocupa lugar, e um respiro até as caixas
    const fitRows = () => {
      const bar = rows.offsetWidth - rows.clientWidth - (parseFloat(getComputedStyle(rows).borderLeftWidth) || 0) - (parseFloat(getComputedStyle(rows).borderRightWidth) || 0);
      rows.style.paddingRight = Math.max(0, 18 - Math.max(0, bar)) + "px";
    };
    if (exp.rowsObserver) exp.rowsObserver.disconnect();
    if (window.ResizeObserver) {
      exp.rowsObserver = new ResizeObserver(() => fitRows());
      exp.rowsObserver.observe(rows);
      requestAnimationFrame(() => { [...rows.children].forEach((c) => exp.rowsObserver && exp.rowsObserver.observe(c)); fitRows(); });
    }
    const session = sessions.find((s) => s.name === exp.active);
    if (!session) return;
    const items = sessionItems(session).filter((i) => i.previewable);
    const st = settingsFor(session.name);
    const label = sessionTitle(sessions.find((x) => x.name === session.name) || session);
    const rerender = () => { syncAll(); renderExportSettings(); if (renderExportSettings.restoreScroll) renderExportSettings.restoreScroll(); refreshSummaries(); rememberExportPrefs(); };

    // Passo 3 (Review): tabela, nome e pasta; sem prévia nem lista
    if (exp.step === 4) { exp.keyNav = null; exp.aligning = false; outer.classList.remove("aligning", "theater", "theater-strip"); renderReview(outer, rows, rerender); return; }
    // Passo 2 (Edit): prévia que toca, fileira e o bloco do Lightroom Classic (protótipo A, 2026-11-07)
    if (exp.step === 2) { exp.aligning = false; outer.classList.remove("aligning"); editStep(session, items, st, outer, rows, rerender); return; }
    if (exp.step === 1) exp.mode = "framing";
    else if (!OUTPUT_KINDS.includes(exp.mode)) exp.mode = "sequence";
    // Barra de cima: no passo 1 o nome da sessão aberta; no 2, mesma configuração para todas (padrão) ou uma por
    // sessão; nos dois, mostrar/esconder a prévia (foto grande e miniaturas)
    const top = el("div", "export-scope");
    if (exp.step === 1) top.appendChild(el("span", "export-step1-title", "Framing · " + label));
    top.appendChild(el("span", "spacer"));
    const pv = button(exp.previewHidden ? "Show preview" : "Hide preview", () => {
      exp.previewHidden = !exp.previewHidden;
      if (exp.previewHidden) { exp.theater = false; }
      rerender();
    }, { kind: "btn-link", icon: exp.previewHidden ? "down" : "up", title: exp.previewHidden ? "Show the photo and the thumbnails" : "Hide the photo and the thumbnails: more room for the settings" });
    pv.classList.add("export-preview-toggle");
    // Passo 2: sem barra de cima; "Hide preview" vai para a linha das abas, encostado à direita (decisão do dono, 2026-11-04)
    if (exp.step === 1) outer.insertBefore(top, rows);  // passo 1: sem "Hide preview" (decisão do dono, 2026-11-04)
    // (o modo de cada passo já foi fixado acima)
    // Modo teatro (Photos, Sequence e Lenticular): vale para a aba onde foi ligado; trocar de aba ou de passo desliga
    if (exp.theaterKind !== exp.mode || exp.step !== 3) exp.theater = false;
    if (!exp.theater) outer.classList.remove("theater", "theater-strip");
    exp.keyMove = null;
    // Tela "Align photos" (pedaço 2 do Framing): toma a coluna inteira no lugar das abas
    if (exp.mode !== "framing") exp.aligning = false;
    outer.classList.toggle("aligning", !!exp.aligning);
    const body = document.querySelector(".export-body");
    if (body) body.classList.toggle("aligning", !!exp.aligning);  // lista de sessões só com as miniaturas (como a barra da tela cheia)
    // Na tela de alinhamento a caixa de cada sessão some: a lista vira uma parada só do Tab (a sessão aberta) e
    // ↑ ↓ trocam de sessão (decisão do dono, 2026-11-03)
    // (no passo 2 a linha da lista é o próprio controle do Tab: quem cuida é o exportRoving)
    if (exp.step === 1 || exp.step === 4) [...$("exportList").children].forEach((li) => { li.tabIndex = exp.aligning && li.dataset.name === exp.active ? 0 : -1; });
    // Entrar ou sair da tela de alinhamento: a coluna surge num fade curto (a lista estreita/alarga com transição no CSS)
    if (exp.aligningShown !== !!exp.aligning) {
      exp.aligningShown = !!exp.aligning;
      exp.alignView = { zoom: 1, px: 0, py: 0 };  // cada entrada começa sem zoom
      alignPrefs.tool = "pointer";  // e com a ferramenta Select (decisão do dono, 2026-11-26; antes era a Direct select); as guias continuam guardadas
      if (exp.aligning) { const sx = sessions.find((x) => x.name === exp.active); if (sx) rigDiag(sx, settingsFor(sx.name)); }
      outer.classList.remove("layout-change"); void outer.offsetWidth; outer.classList.add("layout-change");
      setTimeout(() => outer.classList.remove("layout-change"), 400);
    }
    if (exp.aligning && needsRatio(session, st)) exp.aligning = false;  // sessão misturada sem proporção não alinha (ex.: depois de um ⌘Z)
    if (exp.aligning) { exp.keyNav = null; alignScreen(session, items, st, outer, rows, top, rerender); return; }
    expPlayOff();  // (fora do Align photos, o tocador dele para)

    // Monta a prévia (só a da seção em foco entra na tela) e as configurações de uma saída
    exp.keyNav = null;
    const buildKind = (kind, box, focused) => {
      const preview = el("div", "export-preview");
      const img = document.createElement("img");
      img.alt = "";
      const caption = el("div", "stage-caption");
      preview.append(img, caption);
      if (focused && (exp.step === 1 || !exp.previewHidden)) outer.insertBefore(preview, rows);
      if (focused && exp.step === 3 && (kind === "photos" || kind === "sequence")) {
        // Modo teatro também em Photos e Sequence (decisão do dono, 2026-11-04); em Photos as miniaturas ficam
        const tb = button("", () => { const from = preview.offsetHeight; exp.theater = !exp.theater; exp.theaterKind = kind; applyT(); slideHeight(preview, from);
          if (!exp.theater) { const n = outer.querySelector(".export-rows"); if (n && n.animate) n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: EASE_MS, easing: "ease" }); } },
          { icon: "theaterIn", title: "Theater mode: larger preview, settings hidden", kind: "btn-secondary" });
        tb.classList.add("lent-theater-btn");
        tb.addEventListener("pointerdown", (e) => e.stopPropagation());
        preview.appendChild(tb);
        theaterFade(preview);
        const applyT = () => {
          outer.classList.toggle("theater", !!exp.theater);
          outer.classList.toggle("theater-strip", !!exp.theater && kind === "photos");
          tb.classList.toggle("on", !!exp.theater);
          tb.innerHTML = icon(exp.theater ? "theaterOut" : "theaterIn");
          tb.title = exp.theater ? "Leave theater mode" : "Theater mode: larger preview, settings hidden";
        };
        applyT();
      }
      const show = (i, text, file) => {
        const item = items[i];
        if (!item) return;
        // Passo 2: a prévia já com o Framing do passo 1 (proporção, posição e alinhamento), como sai na exportação
        sessionPhoto(session.name, item.file, 1600).then((url) => (url && exp.step === 3 ? framedUrl(session, items, st, item, url) : mirroredUrl(url, flipInUse(session, st, item.file), 1600)))
          .then((url) => { if (url && exp.active === session.name) img.src = url; });
        caption.innerHTML = "";
        caption.append(el("b", "", text[0]), document.createTextNode(text[1]));
        if (file) caption.appendChild(el("span", "caption-file", file));
      };
      if (kind === "framing") {
        cropLoad(session, st);
        // Em foco: a prévia (o recorte sobre a foto) em cima, as linhas embaixo, a fileira de miniaturas entre as duas.
        // Sem modo teatro nesta aba (decisão do dono, 2026-11-03): o ⤢ amplia a prévia, mas as linhas do Framing
        // (Aspect ratio, Same size, Position) continuam à vista; o resto da janela (Name etc.) some. ⤡ volta.
        if (focused && (exp.step === 1 || !exp.previewHidden)) {  // passo 1: a prévia está sempre à vista
          preview.remove();
          const locked = framingLocked(session);
          const stage = cropStage(session, items, st, st.crop.ratio !== "asshot" ? RATIOS[st.crop.ratio] : 0, (changed) => { cropShare(session, st); if (changed) rerender(); }, locked);
          if (locked) stage.classList.add("locked");
          stage.classList.add("export-preview", "framing-stage");
          // "Align photos" (pedaço 2): abre a tela de alinhamento no lugar do ⤢ (decisão do dono, 2026-11-03, protótipo X1)
          const alignBtn = button("Align photos", () => { if (needsRatio(session, st)) askRatioForAlign(session, st, rerender); else { exp.aligning = true; exp.alignAll = false; exp.alignAllAnchor = null; exp.alignCanvasMode = false; rerender(); } },
            { icon: "alignPhotos", title: "Align photos: move, resize and rotate each photo over the others", kind: "btn-secondary" });
          alignBtn.classList.add("framing-align-btn");
          if (locked) { alignBtn.disabled = true; alignBtn.classList.add("locked-ctl"); alignBtn.title = FRAMING_LOCKED_WHY; }
          alignBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
          stage.appendChild(alignBtn);
          if (sessionAligned(session, st)) stage.appendChild(el("span", "framing-aligned-tag", "Aligned"));
          outer.insertBefore(stage, rows);
          // Modo teatro e tocar a sequência também no Framing (pedido do dono, 2026-11-27; antes, sem teatro nesta aba)
          const tb = button("", () => { const from = stage.offsetHeight; exp.framingTheater = !exp.framingTheater; applyFT(); slideHeight(stage, from);
            if (!exp.framingTheater) { const r = outer.querySelector(".export-rows"); if (r && r.animate) r.animate([{ opacity: 0 }, { opacity: 1 }], { duration: EASE_MS, easing: "ease" }); } },
            { icon: "theaterIn", title: "Theater mode: larger preview, settings hidden", kind: "btn-secondary" });
          tb.classList.add("lent-theater-btn");
          tb.addEventListener("pointerdown", (e) => e.stopPropagation());
          const applyFT = () => {
            const on = !!exp.framingTheater;
            outer.classList.toggle("theater", on); outer.classList.toggle("theater-strip", on);
            if (on) outer.dataset.frTheater = "1"; else delete outer.dataset.frTheater;
            tb.classList.toggle("on", on); tb.innerHTML = icon(on ? "theaterOut" : "theaterIn");
            tb.title = on ? "Leave theater mode" : "Theater mode: larger preview, settings hidden"; tb.setAttribute("aria-label", tb.title);
          };
          // ("Align photos" à esquerda e o teatro ao lado: lados trocados a pedido do dono, 2026-11-27)
          { const topLeft = el("div", "framing-top"); stage.insertBefore(topLeft, alignBtn); topLeft.append(alignBtn, tb); topLeft.addEventListener("pointerdown", (e) => e.stopPropagation()); }
          applyFT();
          theaterFade(stage);
          const nPhotos = items.length;
          const setPhoto = (k) => { exp.photo = k; stage.showPhoto(k); const lis = [...outer.querySelectorAll(".export-strip > li")]; lis.forEach((li, i) => li.classList.toggle("selected", i === k)); if (lis[k]) lis[k].scrollIntoView({ block: "nearest", inline: "nearest" }); };
          const playBtn = button("", () => { if (exp.timer) pauseF(); else playF(); }, { icon: "play", title: "Play / pause the sequence", kind: "btn-overlay" });
          playBtn.classList.add("preview-play", "framing-play");
          playBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
          let ctrlPlayF = null;
          const paintPlay = () => { const ic = icon(exp.timer ? "pause" : "play"); playBtn.innerHTML = ic; if (ctrlPlayF) ctrlPlayF.innerHTML = ic; };
          const tickF = () => {
            if (!stage.isConnected) { stopPreview(); return; }
            if (nPhotos < 2) return;
            let i = exp.photo || 0;
            if (!editPlay.reverse) i = (i + 1) % nPhotos;
            else { i += exp.framingDir || 1; if (i >= nPhotos) { exp.framingDir = -1; i = nPhotos - 2; } else if (i < 0) { exp.framingDir = 1; i = 1; } }
            setPhoto(i);
          };
          const playF = () => { stopPreview(); exp.framingPlaying = true; if (nPhotos > 1) exp.timer = setInterval(tickF, Math.round(220 / PLAY_SPEEDS[editPlay.speed])); paintPlay(); };
          const pauseF = () => { stopPreview(); exp.framingPlaying = false; paintPlay(); };
          exp.framingPause = pauseF;
          exp.framingToggle = () => { if (!stage.isConnected) return; if (exp.timer) pauseF(); else playF(); };
          stage.appendChild(playBtn);
          // No teatro: ‹ ▶ › Speed e Reverse loop sobre a foto, como no 2 Edit (pedido do dono, 2026-11-27)
          {
            const ctrls = el("div", "cs-review-ctrls stage-ctrls edit-ctrls");
            ctrlPlayF = button("", () => { if (exp.timer) pauseF(); else playF(); }, { icon: "play", title: "Play the sequence" });
            const speedLabel = el("span", "play-speed"); speedLabel.title = "Playback speed";
            const slower = button("", () => changeSpeed(-1), { icon: "minus", title: "Slower" });
            const faster = button("", () => changeSpeed(1), { icon: "plus", title: "Faster" });
            const renderSpeed = () => { const v = PLAY_SPEEDS[editPlay.speed]; speedLabel.textContent = (v % 1 === 0 ? v.toFixed(1) : String(v)) + "x"; slower.disabled = editPlay.speed === 0; faster.disabled = editPlay.speed === PLAY_SPEEDS.length - 1; };
            const changeSpeed = (d) => { editPlay.speed = Math.max(0, Math.min(PLAY_SPEEDS.length - 1, editPlay.speed + d)); renderSpeed(); if (exp.timer) playF(); };
            renderSpeed();
            const group = el("div", "play-group");
            group.append(el("span", "play-group-caption", "Speed"), slower, speedLabel, faster);
            const loop = el("label", "log-option play-option"); loop.title = "Play back and forth (1, 2, 3, 2, 1...)";
            const loopBox = document.createElement("input"); loopBox.type = "checkbox"; loopBox.checked = editPlay.reverse;
            loopBox.addEventListener("change", () => { editPlay.reverse = loopBox.checked; exp.framingDir = 1; });
            loop.append(loopBox, document.createTextNode(" Reverse loop"));
            const stepTo = (d) => { pauseF(); setPhoto((((exp.photo || 0) + d) % nPhotos + nPhotos) % nPhotos); };
            ctrls.append(button("", () => stepTo(-1), { icon: "left", title: "Previous photo" }), ctrlPlayF, button("", () => stepTo(1), { icon: "right", title: "Next photo" }), group, loop);
            fadeControls(stage, ctrls);
          }
          stage.preload();
          if (exp.framingPlaying) playF(); else paintPlay();  // (a tela é refeita a cada mudança: continua tocando)
          const stripScroll = el("div", "export-strip-scroll");
          const strip = el("ul", "export-strip fit-strip");
          stripScroll.appendChild(strip);
          items.forEach((item, k) => {
            const li = el("li", "frame" + (k === (exp.photo || 0) ? " selected" : ""));
            li.innerHTML = '<div class="frame-img"><img alt=""><span class="frame-badge"></span></div>';
            li.querySelector(".frame-badge").textContent = pad(item.order || k + 1);
            // Com o recorte escolhido (pedido do dono, 2026-11-07), sempre sobre a original (2026-11-10)
            sessionPhotoOriginal(session.name, item.file, 320).then((url) => (url ? framedUrl(session, items, st, item, url, 320, true) : url))
              .then((url) => { if (url) li.querySelector("img").src = url; });
            li.addEventListener("click", () => { exp.framingPlaying = false; exp.photo = k; photoRerender(); });
            strip.appendChild(li);
          });
          exp.keyNav = (d) => { const n = items.length, k = (((exp.photo || 0) + d) % n + n) % n; if (k === exp.photo) return; exp.framingPlaying = false; exp.photo = k; photoRerender(); };  // (dá a volta; trocar de foto à mão para de tocar)
          const slot = el("div", "export-strip-slot");
          slot.appendChild(stripScroll);
          outer.insertBefore(slot, rows);
        }
        framingRows(session, st, box, rerender);  // as configurações embaixo da prévia, em linhas (decisão do dono, 2026-11-03)
      } else if (kind === "photos") {
      const s = st.photos;
      // A fileira (ul) fica dentro de uma caixa que rola (div): o WebKit do Mac pintava os
      // filhos diretos da área de rolagem deslocados (sem a borda e o espaço interno deles)
      const stripScroll = el("div", "export-strip-scroll");
      const strip = el("ul", "export-strip fit-strip");
      stripScroll.appendChild(strip);
      const showPhoto = () => {
        const item = items[exp.photo];
        if (!item) return;
        const stem = item.file.replace(/\.[^.]+$/, "");
        const target = s.convert ? " → " + stem + "." + s.format : "";
        show(exp.photo, [pad(item.order), item.title + (item.subtitle ? " · " + item.subtitle : "")], item.file + target);
        [...strip.children].forEach((li, k) => li.classList.toggle("selected", k === exp.photo));
      };
      items.forEach((item, k) => {
        const li = el("li", "frame");
        const thumb = el("div", "frame-img");
        // Miniatura como <img> (não como imagem de fundo): no WebKit do Mac o fundo desta fileira
        // era pintado maior que a caixa até algo forçar um redesenho
        const pic = document.createElement("img"); pic.alt = "";
        thumb.appendChild(pic);
        thumb.appendChild(el("span", "frame-badge", pad(item.order)));
        li.appendChild(thumb);
        // Passo 2: a miniatura também com o Framing do passo 1, inteira na caixa (sem cortar de novo)
        sessionPhoto(session.name, item.file, 320).then((url) => (url && exp.step === 3 ? framedUrl(session, items, st, item, url, 320) : mirroredUrl(url, flipInUse(session, st, item.file), 320)))
          .then((url) => {
            if (!url) return;
            // A caixa fica na forma de sempre e a imagem recortada entra inteira (pedido do dono, 2026-11-07; antes a
            // caixa acompanhava a forma do recorte)
            pic.src = url;
          });
        li.addEventListener("click", () => { exp.photo = k; showPhoto(); });
        strip.appendChild(li);
      });
      if (focused) exp.keyNav = (d) => { const n = items.length, k = ((exp.photo + d) % n + n) % n; if (k === exp.photo) return; exp.photo = k; showPhoto(); const li = strip.children[k]; if (li) li.scrollIntoView({ block: "nearest", inline: "nearest" }); };
      if (focused && !exp.previewHidden) {
        const slot = el("div", "export-strip-slot");
        slot.appendChild(stripScroll);
        outer.insertBefore(slot, rows);
        showPhoto();
      }
      // Originais e/ou uma cópia convertida, independentes; com os dois, Photos/Originals/ e Photos/<FORMATO>/
      const ro = row("Originals");
      ro.appendChild(checkOption("Keep the originals, exactly as each camera sent them (RAW and non-RAW)", s.original, (v) => { s.original = v; rerender(); }));
      box.appendChild(ro);
      const r = row("Converted");
      r.appendChild(checkOption("", s.convert, (v) => { s.convert = v; rerender(); }));
      const fmts = segmented(PHOTO_FORMATS.filter(([f]) => f !== "original"), s.format, (v) => { s.format = v; s.convert = true; rerender(); },
        (v) => (v === "heic" && !exp.heic.ok ? exp.heic.reason || "Not available on this computer" : ""));
      if (!s.convert) fmts.classList.add("dimmed");
      r.appendChild(fmts);
      box.appendChild(r);
      if (s.original && s.convert) {
        const o = settingsFor(session.name).outputs;
        const pre = o.sequence || o.lenticular ? "Photos/" : "";
        box.appendChild(el("div", "export-note", "Both are exported, each in its own folder: " + pre + "Originals/ and " + pre + s.format.toUpperCase() + "/."));
      }
      if (!s.original && !s.convert) box.appendChild(el("div", "export-note exp-none", "Choose the originals, a format, or both."));
      if (s.convert && LOSSY_PHOTOS.includes(s.format)) {
        const q = row("Quality");
        q.appendChild(segmented(QUALITIES, s.quality, (v) => { s.quality = v; rerender(); }));
        box.appendChild(q);
        const max = { jpg: "JPG at the highest quality, with full color detail.", webp: "Lossless: every pixel is kept.",
                      heic: "HEIC at the highest quality." };
        addTip(box, "Standard: smaller files, good for sharing online. High: very close to the original photos, with smaller files; good for most uses. " +
          "Maximum: " + max[s.format] + " Largest files.", "Quality");
      } else if (s.convert && (s.format === "png" || s.format === "tiff")) {
        addTip(box, s.format.toUpperCase() + " keeps every pixel: no quality is lost in the conversion.", "Converted");
      }
      addTip(box, "The originals are the highest quality: each file exactly as the camera saved it. A converted copy makes one file per camera; RAW photos are converted from the " +
        "full-size image the camera keeps inside them, and when a camera saved RAW + JPG, the JPG is used.", "Originals");
      } else if (kind === "lenticular") {
      const l = st.lent;
      const n = items.length;
      const plan = lentPlan(l, n);
      // Prévia do efeito: arrastar para os lados troca a foto, como inclinar a lâmina
      preview.classList.add("lent-preview");
      // Animação: as lentes ficam deitadas e o efeito aparece inclinando a folha para cima e para
      // baixo; 3D: lentes em pé, girando para os lados
      const vertical = l.effect !== "3d";
      preview.classList.toggle("tilt-vertical", vertical);
      // Tilt: a foto dentro de um "papel" com a proporção da impressão (cabe na prévia); Fill cobre o papel na
      // posição do recorte da Framing, Fit mostra inteira com a faixa
      const paper = el("div", "lent-paper");
      paper.style.aspectRatio = l.widthCm + " / " + l.heightCm;
      paper.style.background = lentBand === "white" ? "#fff" : "#000";
      paper.classList.toggle("place-fit", (l.placement || "fill") === "fit");
      img.remove(); paper.appendChild(img); preview.insertBefore(paper, caption);
      // O papel cabe inteiro na prévia mantendo a proporção da impressão, no tamanho normal e no teatro (como o
      // Interlaced): só CSS deformava o papel quando a prévia era mais estreita do que ele pedia
      const fitPaper = () => {
        const W = preview.clientWidth, H = preview.clientHeight;
        if (!W || !H) return;
        const r = l.widthCm / l.heightCm;
        let w = W, h = W / r;
        if (h > H) { h = H; w = H * r; }
        paper.style.width = Math.floor(w) + "px"; paper.style.height = Math.floor(h) + "px";
      };
      fitPaper();
      new ResizeObserver(fitPaper).observe(preview);
      img.style.objectPosition = Math.round(st.crop.x * 100) + "% " + Math.round(st.crop.y * 100) + "%";
      const order = l.reverse ? items.map((_, i) => n - 1 - i) : items.map((_, i) => i);
      let frameAt = Math.min(exp.frame >= 0 ? exp.frame : 0, Math.max(0, n - 1));
      const showFrame = (k) => {
        frameAt = Math.max(0, Math.min(n - 1, k));
        exp.frame = frameAt;
        const i = order[frameAt];
        show(i, ["Tilt preview", " " + label + " · photo " + (i + 1) + " of " + n + (vertical ? " · drag up and down" : " · drag left and right")]);
      };
      if (focused) showFrame(frameAt);
      if (focused) exp.keyNav = (d) => { if (exp.lentView !== "interlaced") showFrame(frameAt + d); };
      items.forEach((item) => sessionPhoto(session.name, item.file, 1600));
      let drag = null;
      preview.addEventListener("pointerdown", (e) => {
        // Interlaced: o clique não arrasta a imagem nem seleciona (no Mac isso tirava a mira da lupa)
        if (exp.lentView === "interlaced" && !e.target.closest("button")) {
          e.preventDefault();
          if (e.button === 0) loupePressed = true;  // segurando: a lupa sem a mira
          requestAnimationFrame(() => preview.dispatchEvent(new PointerEvent("pointermove", { clientX: e.clientX, clientY: e.clientY })));
          return;
        }
        if (exp.lentView === "interlaced" || e.target.closest("button")) return;  // botões (teatro, vistas) não começam arrasto
        drag = { x: e.clientX, y: e.clientY, start: frameAt }; preview.setPointerCapture(e.pointerId); e.preventDefault();
        document.documentElement.classList.add(vertical ? "drag-ns" : "drag-ew");
      });
      preview.addEventListener("pointermove", (e) => {
        if (!drag) return;
        // Metade do tamanho da prévia por foto (no sentido do arrasto)
        const span = vertical ? preview.clientHeight : preview.clientWidth;
        const step = Math.max(vertical ? 12 : 24, span / Math.max(2, n) / 2);
        showFrame(drag.start + Math.round(((vertical ? e.clientY - drag.y : e.clientX - drag.x)) / step));
      });
      const endDrag = () => { drag = null; document.documentElement.classList.remove("drag-ns", "drag-ew"); };
      // Soltou (ou saiu): a mira volta
      const releaseLoupe = (e) => {
        if (!loupePressed) return;
        loupePressed = false;
        if (exp.lentView === "interlaced" && e && e.clientX !== undefined) preview.dispatchEvent(new PointerEvent("pointermove", { clientX: e.clientX, clientY: e.clientY }));
      };
      preview.addEventListener("pointerup", releaseLoupe);
      preview.addEventListener("pointerleave", () => { loupePressed = false; });
      preview.addEventListener("pointerup", endDrag); preview.addEventListener("pointercancel", endDrag);

      // Segunda vista: o arquivo entrelaçado em si — a imagem inteira como vai sair impressa (reduzida
      // para caber; a olho nu as faixas se misturam, como no papel sem a lâmina) e uma lupa que mostra
      // o ponto sob o mouse em pixels reais. Montada na página com as mesmas contas do app.
      const canvas = document.createElement("canvas");
      canvas.className = "lent-canvas hidden";
      preview.insertBefore(canvas, caption);
      const loupe = document.createElement("canvas");
      loupe.className = "lent-loupe hidden"; loupe.width = 180; loupe.height = 180;
      preview.appendChild(loupe);
      const loupeTag = el("span", "lent-loupe-tag hidden", "2×");
      preview.appendChild(loupeTag);
      const views = el("div", "segmented lent-views");
      let full = null;  // canvas com a imagem entrelaçada inteira (ou reduzida, se for grande demais)
      const setView = (v) => {
        exp.lentView = v;
        [...views.children].forEach((b) => b.classList.toggle("on", b.dataset.view === v));
        const inter = v === "interlaced";
        img.classList.toggle("hidden", inter);
        canvas.classList.toggle("hidden", !inter);
        if (!inter) { loupe.classList.add("hidden"); loupeTag.classList.add("hidden"); }
        preview.classList.toggle("interlaced", inter);
        if (inter) drawInterlaced(); else showFrame(frameAt);
      };
      [["interlaced", "Interlaced"], ["tilt", "Tilt"]].forEach(([v, t]) => {  // Interlaced primeiro e padrão (decisão do dono, 2026-11-03)
        const b = el("button", "", t); b.dataset.view = v; b.title = v === "tilt" ? "Drag to see the photos change, as when tilting the print" : "The whole interlaced file, as it prints; move the mouse over it for a close-up";
        b.addEventListener("click", (e) => { e.stopPropagation(); setView(v); });
        views.appendChild(b);
      });
      views.addEventListener("pointerdown", (e) => e.stopPropagation());
      preview.appendChild(views);
      // Modo teatro: a prévia ocupa a coluna toda e as configurações somem; o botão de novo volta
      const theater = button("", () => {
        const from = preview.offsetHeight;
        exp.theater = !exp.theater; exp.theaterKind = "lenticular";
        applyTheater();
        slideHeight(preview, from);
        if (!exp.theater) [outer.querySelector(".export-rows"), outer.querySelector(".export-scope")].forEach((n) => n && n.animate && n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: EASE_MS, easing: "ease" }));
        if (exp.lentView === "interlaced") setTimeout(() => requestAnimationFrame(fitCanvas), EASE_MS + 20);
      }, { icon: "theaterIn", title: "Theater mode: larger preview, settings hidden", kind: "btn-secondary" });
      theater.classList.add("lent-theater-btn");
      theaterFade(preview);
      theater.addEventListener("pointerdown", (e) => e.stopPropagation());
      preview.insertBefore(theater, views);  // à esquerda na tela: vem antes de Tilt / Interlaced no Tab
      const applyTheater = () => {
        outer.classList.toggle("theater", !!exp.theater);
        theater.classList.toggle("on", !!exp.theater);
        theater.innerHTML = icon(exp.theater ? "theaterOut" : "theaterIn");  // ângulos para fora = entrar; para dentro = sair
        theater.title = exp.theater ? "Leave theater mode" : "Theater mode: larger preview, settings hidden";
        if (exp.lentView === "interlaced") requestAnimationFrame(fitCanvas);
      };
      if (window.ResizeObserver) { let lastSize = ""; const ro = new ResizeObserver(() => { const now = preview.clientWidth + "x" + preview.clientHeight; if (now === lastSize) return; lastSize = now; if (full && exp.lentView === "interlaced") fitCanvas(); }); ro.observe(preview); }
      const fitCanvas = () => {
        if (!full) return;
        // Cabe na prévia mantendo a proporção do arquivo (com margem e marcas); o navegador reduz
        // (as faixas se misturam, como a olho nu)
        const pw = Math.max(50, preview.clientWidth - 2), ph = Math.max(50, preview.clientHeight - 2);
        const scale = Math.min(pw / plan.fileW, ph / plan.fileH);
        canvas.width = Math.max(1, Math.round(plan.fileW * scale)); canvas.height = Math.max(1, Math.round(plan.fileH * scale));
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
        ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
        // Marcas de novo, na escala da tela (no arquivo elas têm ~0,1 mm e somem ao reduzir)
        const ds = canvas.width / plan.fileW;
        const bleedPx = Math.round((l.bleedMm || 0) / 25.4 * l.dpi), marginPx = l.cropMarks || l.alignMarks ? Math.round(0.4 * l.dpi) : 0;
        drawPrintMarks(ctx, l, ds, { fw: canvas.width, fh: canvas.height, margin: marginPx * ds, bleed: bleedPx * ds, w: plan.w * ds, h: plan.h * ds });
      };
      const drawInterlaced = () => {
        const horizontal = l.effect !== "3d";
        // A imagem inteira é cara de montar: fica guardada enquanto nada que entra nela muda (sessão, fotos,
        // lâmina, tamanho, marcas, recorte, Placement, faixa)
        const cacheKey = [session.name, items.map((i) => i.file).join(","), JSON.stringify(l), cropKey(st), st.crop.x, st.crop.y, alignText(st), lentBand].join("|");
        const cached = exp.lentFull;
        if (cached && cached.key === cacheKey && cached.full) {
          full = cached.full; lentBuiltAt = cached.builtAt; setLoupeTag();
          caption.innerHTML = ""; caption.append(el("b", "", "Interlaced"), interCaptionText(), interCaptionMore());
          fitCanvas();
          if (!cached.ready) cached.waiters.push(fitCanvas);  // as fotos ainda estão entrando na imagem guardada
          return;
        }
        // Imagem inteira em pixels reais; acima de ~24 Mpx monta reduzida (a lupa avisa)
        const limit = 24e6;
        const f = plan.fileW * plan.fileH > limit ? Math.sqrt(limit / (plan.fileW * plan.fileH)) : 1;
        // O arquivo inteiro: margem branca com as marcas e, no meio, a imagem com a sangria
        const bleed = Math.round((l.bleedMm || 0) / 25.4 * l.dpi), margin = l.cropMarks || l.alignMarks ? Math.round(0.4 * l.dpi) : 0;
        const FW = Math.max(1, Math.round(plan.fileW * f)), FH = Math.max(1, Math.round(plan.fileH * f));
        const off = Math.round(margin * f), b = bleed * f;
        const W = Math.max(1, Math.round((plan.w + 2 * bleed) * f)), H = Math.max(1, Math.round((plan.h + 2 * bleed) * f));
        const perLens = plan.cols * f;
        const ownerOf = (i) => { const pos = (i - b + 0.5) / perLens, frac = pos - Math.floor(pos); let k = Math.min(n - 1, Math.floor(frac * n)); return l.reverse ? n - 1 - k : k; };
        const token = (drawInterlaced.token = (drawInterlaced.token || 0) + 1);
        full = document.createElement("canvas"); full.width = FW; full.height = FH;
        const fctx = full.getContext("2d");
        fctx.fillStyle = "#fff"; fctx.fillRect(0, 0, FW, FH);
        const fitPlace = (l.placement || "fill") === "fit";
        fctx.fillStyle = fitPlace && lentBand === "white" ? "#fff" : "#000"; fctx.fillRect(off, off, W, H);
        drawPrintMarks(fctx, l, f, { fw: FW, fh: FH, margin: margin * f, bleed: b, w: plan.w * f, h: plan.h * f });
        lentBuiltAt = f;
        setLoupeTag();
        caption.innerHTML = "";
        caption.append(el("b", "", "Interlaced"), interCaptionText(), interCaptionMore());
        fitCanvas();
        const cacheEntry = exp.lentFull = { key: cacheKey, full, builtAt: f, ready: false, waiters: [] };
        // Faixas de cada foto: desenha a foto (cobrindo o papel) só nas linhas/colunas dela
        const lines = horizontal ? H : W;
        const runs = [];  // [início, comprimento, foto]
        for (let i = 0; i < lines;) { const k = ownerOf(i); let j = i + 1; while (j < lines && ownerOf(j) === k) j++; runs.push([i, j - i, k]); i = j; }
        let loaded = 0;
        items.forEach((item, k) => {
          // Cada foto já com o Framing do passo 1 (canvas, posição e alinhamento), como no arquivo exportado
          sessionPhoto(session.name, item.file, 1600).then((url) => (url ? framedUrl(session, items, st, item, url) : url)).then((url) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = url || ""; })).then((im) => {
            if (token !== drawInterlaced.token) return;
            if (im) {
              const s = fitPlace ? Math.min(W / im.naturalWidth, H / im.naturalHeight) : Math.max(W / im.naturalWidth, H / im.naturalHeight);
              const fw = im.naturalWidth * s, fh = im.naturalHeight * s;
              // Fill: a parte escolhida (posição do recorte da sessão); Fit: centrada (sobra a faixa)
              const ox = fitPlace ? (fw - W) / 2 : (fw - W) * st.crop.x, oy = fitPlace ? (fh - H) / 2 : (fh - H) * st.crop.y;
              fctx.imageSmoothingEnabled = true;
              runs.forEach(([start, len, owner]) => {
                if (owner !== k) return;
                if (horizontal) fctx.drawImage(im, ox / s, (oy + start) / s, W / s, len / s, off, off + start, W, len);
                else fctx.drawImage(im, (ox + start) / s, oy / s, len / s, H / s, off + start, off, len, H);
              });
            }
            if (++loaded === n) { fitCanvas(); cacheEntry.ready = true; cacheEntry.waiters.forEach((fn) => { try { fn(); } catch (e) {} }); cacheEntry.waiters = []; }
          });
        });
      };
      // Legenda do Interlaced recolhida (decisão do dono, 2026-11-03): uma linha curta; clicar nela mostra o resto
      const interCaptionText = () => document.createTextNode(" " + plan.fileW + " × " + plan.fileH + " px · " + lentSizeText(l));
      const interCaptionMore = () => {
        const horizontal = l.effect !== "3d";
        const more = el("span", "caption-more", " · " + (plan.cols ? plan.cols.toFixed(2).replace(/\.?0+$/, "") : "—") + " px per lens · strips " + (horizontal ? "horizontal" : "vertical") +
          " · move the mouse for a close-up, scroll to zoom, hold the left button to hide the crosshair");
        return more;
      };
      caption.classList.add("collapsible");
      caption.title = "Click for details";
      caption.addEventListener("pointerdown", (e) => e.stopPropagation());
      caption.addEventListener("click", (e) => { e.stopPropagation(); caption.classList.toggle("open"); });
      // Lupa: segue o mouse; mostra o ponto em pixels reais ampliados (2× de início; a roda do
      // mouse aproxima e afasta, de 1× a 8×)
      let lentBuiltAt = 1, lastMove = null;
      const setLoupeTag = () => {
        const z = exp.loupeZoom || 2;
        loupeTag.textContent = lentBuiltAt < 1 ? zoomText(z) + " · built at " + Math.round(lentBuiltAt * 100) + "%" : zoomText(z) + " · real pixels";
        loupeTag.title = (lentBuiltAt < 1 ? "The preview of the file was built at " + Math.round(lentBuiltAt * 100) + "% of the real size. " : "") + "Scroll to zoom in and out";
      };
      preview.addEventListener("wheel", (e) => {
        if (exp.lentView !== "interlaced" || !full || loupe.classList.contains("hidden")) return;
        e.preventDefault();
        exp.loupeZoom = loupeZoomStep(exp.loupeZoom || 2, e.deltaY, e.deltaMode);
        setLoupeTag();
        if (lastMove) preview.dispatchEvent(new PointerEvent("pointermove", { clientX: lastMove.x, clientY: lastMove.y }));
      }, { passive: false });
      preview.addEventListener("pointermove", (e) => {
        if (exp.lentView !== "interlaced" || !full) return;
        lastMove = { x: e.clientX, y: e.clientY };
        // Área desenhada de fato (no teatro o canvas ocupa a caixa toda com object-fit: contain)
        const box = canvas.getBoundingClientRect();
        const sc = Math.min(box.width / canvas.width, box.height / canvas.height);
        const r = { left: box.left + (box.width - canvas.width * sc) / 2, top: box.top + (box.height - canvas.height * sc) / 2, width: canvas.width * sc, height: canvas.height * sc };
        const inside = e.clientX >= r.left && e.clientX <= r.left + r.width && e.clientY >= r.top && e.clientY <= r.top + r.height;
        loupe.classList.toggle("hidden", !inside); loupeTag.classList.toggle("hidden", !inside || loupePressed);
        if (!inside) return;
        const fx = (e.clientX - r.left) / r.width * full.width, fy = (e.clientY - r.top) / r.height * full.height;
        // Tamanho conforme a prévia (fora do teatro ela tem 200 px de altura): sempre cabe
        const pr = preview.getBoundingClientRect();
        const size = Math.round(Math.max(80, Math.min(180, pr.height - 40, pr.width / 3)));
        if (loupe.width !== size) { loupe.width = size; loupe.height = size; }
        const half = loupe.width / 2 / (exp.loupeZoom || 2);  // zoom: cada pixel real vira z na tela
        const lctx = loupe.getContext("2d");
        lctx.imageSmoothingEnabled = false;
        lctx.fillStyle = "#000"; lctx.fillRect(0, 0, loupe.width, loupe.height);
        lctx.drawImage(full, fx - half, fy - half, half * 2, half * 2, 0, 0, loupe.width, loupe.height);
        drawLoupeCross(loupe);
        let lx = e.clientX - pr.left + 18, ly = e.clientY - pr.top + 18;
        if (lx + size > pr.width - 8) lx = e.clientX - pr.left - size - 18;
        if (ly + size > pr.height - 8) ly = e.clientY - pr.top - size - 18;
        lx = Math.max(8, Math.min(lx, pr.width - size - 8)); ly = Math.max(8, Math.min(ly, pr.height - size - 8));
        loupe.style.left = lx + "px"; loupe.style.top = ly + "px";
        // A etiqueta vai dentro da lupa, no canto de cima (embaixo ela saía da prévia)
        loupeTag.style.left = (lx + 4) + "px"; loupeTag.style.top = (ly + 4) + "px";
      });
      preview.addEventListener("pointerleave", () => { loupe.classList.add("hidden"); loupeTag.classList.add("hidden"); });
      if (focused) {
        applyTheater();
        setView(exp.lentView === "tilt" ? "tilt" : "interlaced");
      }

      // Leitura: o que a combinação lâmina + impressora dá para esta sessão
      const read = el("div", "lent-readout" + (plan.warn ? " " + plan.warn : ""));
      const cols = el("div", "lent-cols");
      cols.append(el("b", "", plan.cols ? plan.cols.toFixed(2).replace(/\.?0+$/, "") : "—"), el("span", "", " columns per lens"),
                  el("span", "lent-dim", " (" + l.dpi + " dpi ÷ " + lentPitch(l) + " LPI)"));
      read.appendChild(cols);
      const perText = plan.per ? plan.per.toFixed(2).replace(/\.?0+$/, "") : "—";
      read.appendChild(el("div", "", plural(n, "photo", "photos") + " → " + perText + " printer " + (plan.per === 1 ? "dot" : "dots") + " per photo in each lens"));
      read.appendChild(el("div", "lent-dim", plan.w + " × " + plan.h + " px · " + plural(plan.lenses, "lens", "lenses") + " across the print · TIFF, no compression" +
        (plan.fileW !== plan.w ? " · file " + plan.fileW + " × " + plan.fileH + " px with " + [l.bleedMm ? l.bleedMm + " mm bleed" : "", l.cropMarks || l.alignMarks ? "marks" : ""].filter(Boolean).join(" and ") : "")));
      if (plan.warn === "bad") read.appendChild(el("div", "lent-warn", "Less than one printer dot per photo: the printer cannot separate the strips. Use a higher dpi, a coarser lens (fewer LPI), or a session with fewer photos."));
      else if (plan.warn === "tight") read.appendChild(el("div", "lent-warn", "Under 2 dots per photo: it works, but some photos get 1 dot and others 2, so the change between them is less even. A higher dpi (1440 instead of 720), a coarser lens or fewer photos gives a cleaner result."));
      if (!l.pitch) read.appendChild(el("div", "lent-note", "Using the nominal LPI. Real sheets differ a little (59.8 instead of 60, say): print a pitch test to measure yours and type it in \"Measured pitch\"."));
      box.appendChild(read);

      // Efeito, lâmina, impressora e tamanho: os mesmos controles da folha de teste de pitch
      lentEffectRows(l, box, rerender);
      lentLensRows(l, box, rerender, { measured: true });
      lentPrinterRows(l, box, rerender);
      lentSizeRow(l, box, rerender);
      // Placement (Parte 4 da Proporção): Fill cobre o papel e corta (a posição escolhe a parte); Fit mostra a foto
      // inteira com uma faixa (cor em Settings, igual para todas as sessões)
      cropLoad(session, st);
      const place = row("Placement");
      place.appendChild(segmented([["fill", "Fill"], ["fit", "Fit"]], l.placement || "fill", (v) => { l.placement = v; rerender(); }));
      if ((l.placement || "fill") === "fit") {
        const note = el("span", "export-note-inline", "Band: " + lentBand + " · change it in ");
        const go = el("button", "note-link", "Settings › Export"); go.type = "button";
        go.title = "Open Settings at the Lenticular band color (Export tab)";
        go.addEventListener("click", () => openSettings("export"));
        note.appendChild(go);
        place.appendChild(note);
      }
      box.appendChild(place);
      // Framing e papel com formas diferentes (decisão do dono, 2026-11-04, opção A): em Fill o papel manda e corta
      // o Framing de novo; o aviso diz isso e lembra o Fit (o Framing inteiro, com faixa)
      if (st.crop.ratio !== "asshot" && (l.placement || "fill") === "fill" && l.widthCm > 0 && l.heightCm > 0) {
        const fr = RATIOS[st.crop.ratio], pr = l.widthCm / l.heightCm;
        const prL = Math.max(pr, 1 / pr), landscapePaper = pr >= 1;
        const off = Math.abs(prL - fr) / fr > 0.01 || (fr > 1.001 && !landscapePaper);
        if (off) {
          const paperName = ratioName(l.widthCm, l.heightCm);
          const cut = !landscapePaper || prL < fr ? "the sides" : "the top and bottom";
          box.appendChild(mixedWarn("Framing " + st.crop.ratio + " · paper " + lentSizeText(l) + " (" + (Math.abs(Math.max(l.widthCm, l.heightCm) / Math.min(l.widthCm, l.heightCm) - RATIOS[paperName]) < 0.01 ? paperName : "~" + paperName) + (landscapePaper ? "" : ", portrait") +
            "): in Fill the paper shape wins, so " + cut + " of the framing are cut. Choose Fit to keep the whole framing, with a band."));
        }
      }
      addTip(box, "Fill: the photo covers the sheet and is cropped at the position chosen in Framing. Fit: the whole photo, with a band where it does not reach the edge of the sheet.", "Placement");
      // Marcas de impressão (entrega 2)
      const marks = row("Marks");
      marks.appendChild(checkOption("Crop marks", !!l.cropMarks, (v) => { l.cropMarks = v; rerender(); }));
      marks.appendChild(checkOption("Alignment marks", !!l.alignMarks, (v) => { l.alignMarks = v; rerender(); }));
      marks.appendChild(el("span", "export-label lent-sub", "Bleed"));
      marks.appendChild(segmented([["0", "None"], ["3", "3 mm"]], String(l.bleedMm || 0), (v) => { l.bleedMm = Number(v); rerender(); }));
      box.appendChild(marks);
      addTip(box, "Crop marks: short lines in the margin showing where to cut. Alignment marks: crosses on each side to place the lens sheet. " +
        "Bleed: the picture goes a little past the cut line, so a cut slightly off leaves no white edge. With marks, the file has a white margin around the print.", "Marks");
      addTip(box, "The photos are scaled to cover this size exactly (cropped at the edges if the shape differs). " +
        "Print at 100% / actual size, never \"fit to page\": the file already has the right dpi and size.", "Print size");
      } else {
      const s = st.seq;
      const order = cycleOrder(items.length, s.reverse);
      const play = button("", () => { if (exp.timer) stopPreview(); else startPreview(); setPlayIcon(); }, { icon: "pause", title: "Play / pause", kind: "btn-overlay" });
      play.classList.add("preview-play");
      preview.appendChild(play);
      const setPlayIcon = () => { play.innerHTML = icon(exp.timer ? "pause" : "play"); };
      const step = () => {
        if (!order.length) return;
        exp.frame = (exp.frame + 1) % order.length;
        const i = order[exp.frame];
        show(i, ["Preview", " " + label + " · photo " + (i + 1) + " of " + items.length + " · " + s.fps + " fps"]);
      };
      const startPreview = () => { stopPreview(); exp.timer = setInterval(step, 1000 / s.fps); };
      if (focused) exp.seqToggle = () => { if (!play.isConnected) return; if (exp.timer) stopPreview(); else startPreview(); setPlayIcon(); };
      if (focused) {
        exp.frame = -1;
        step();
        startPreview();
        setPlayIcon();
      }
      // Carrega todas as prévias antes, para tocar sem falhas
      items.forEach((item) => sessionPhoto(session.name, item.file, 1600));

      const formats = row("Formats");
      const chips = el("span", "chips");
      SEQ_FORMATS.forEach((f) => {
        const c = el("button", "chip" + (s.formats.includes(f) ? " on" : ""), f.toUpperCase());
        c.addEventListener("click", () => {
          s.formats = s.formats.includes(f) ? s.formats.filter((x) => x !== f) : SEQ_FORMATS.filter((x) => x === f || s.formats.includes(x));
          rerender();
        });
        chips.appendChild(c);
      });
      formats.appendChild(chips);
      box.appendChild(formats);

      const k = FPS_STEPS.indexOf(s.fps);
      const speed = row("Speed");
      speed.appendChild(stepper(s.fps + " fps", (1 / s.fps).toFixed(2) + " s per photo",
        () => { s.fps = FPS_STEPS[Math.max(0, k - 1)]; rerender(); },
        () => { s.fps = FPS_STEPS[Math.min(FPS_STEPS.length - 1, k + 1)]; rerender(); },
        k <= 0, k >= FPS_STEPS.length - 1));
      const loopsLabel = el("span", "export-label", "Loops");
      loopsLabel.style.minWidth = "auto";
      speed.appendChild(loopsLabel);
      speed.appendChild(stepper(String(s.loops), "",
        () => { s.loops = Math.max(1, s.loops - 1); rerender(); },
        () => { s.loops = Math.min(20, s.loops + 1); rerender(); }, s.loops <= 1, s.loops >= 20));
      speed.appendChild(checkOption("Reverse loop", s.reverse, (v) => { s.reverse = v; rerender(); }));
      box.appendChild(speed);

      const size = row("Size");
      size.appendChild(segmented(SIZES, s.height, (v) => { s.height = v; rerender(); }));
      box.appendChild(size);
      addTip(box, "4K only for MP4 and MOV. GIF, WEBP and AVIF go up to 1080p.", "Size");

      const quality = row("Quality");
      quality.appendChild(segmented(QUALITIES, s.quality, (v) => { s.quality = v; rerender(); }));
      box.appendChild(quality);
      addTip(box, "Standard: smaller files, good for sharing online. High: very close to the photos, with smaller files; good for most uses. " +
        "Maximum: as close to the photos as each format allows (WEBP keeps every pixel; MP4, MOV and AVIF get much more detail); large files, and AVIF takes longer. " +
        "GIF always has 256 colors, at any quality.", "Quality");

      const t = seqTotal(session, s);
      const total = el("div", "export-total");
      const path = order.length > 1 ? (s.reverse && items.length > 2 ? "1 → " + items.length + " → 2" : "1 → " + items.length) : "1";
      total.append(el("span", "", "1 loop: " + path + " · " + plural(t.cycle, "frame", "frames")),
                   el("span", "", "× " + plural(s.loops, "loop", "loops")), el("span", "spacer"));
      const sum = el("span", "", "Total ");
      sum.appendChild(el("b", "", seconds(t.seconds)));
      total.appendChild(sum);
      box.appendChild(total);
      addTip(box, "MP4 and MOV have the loops inside the video. GIF, WEBP and AVIF repeat without stopping. Reverse loop: plays forward and back (1 → 9 → 2) instead of starting over.", "Speed");
          }
    };

    // Abas (decisão do dono, 2026-11-03, protótipo W1): Framing · Photos · Sequence · Lenticular, no topo da coluna,
    // acima da prévia; chips, com a caixa de ligar/desligar dentro da aba de cada saída. Só o conteúdo da aba atual
    // aparece, abaixo da prévia.
    const tabs = el("div", "export-tabs");
    tabs.setAttribute("role", "tablist");
    // Passo 2: Photos · Sequence · Lenticular (o Framing é o passo 1)
    (exp.step === 3 ? OUTPUTS : []).forEach(([kind, title, sub]) => {
      const always = kind === "framing";
      const on = always || !!st.outputs[kind];
      const current = kind === exp.mode;
      const tab = el("button", "export-tab" + (current ? " on" : "") + (on ? "" : " off"), ""); tab.type = "button";
      tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", current ? "true" : "false"); tab.tabIndex = 0;  // o Tab passa por todas as abas
      if (!always) {
        const check = el("label", "export-check export-tab-check");
        const input = document.createElement("input");
        input.type = "checkbox"; input.checked = on; input.setAttribute("aria-label", "Export " + title);
        check.append(input, el("span", "save-check"));
        check.addEventListener("click", (e) => e.stopPropagation());
        input.addEventListener("change", () => { st.outputs[kind] = input.checked; if (input.checked) exp.mode = kind; rerender(); });
        tab.appendChild(check);
      }
      tab.appendChild(document.createTextNode(title));
      // Esta sessão difere das outras nesta saída (só com "Same settings for all sessions" desligado): marca na aba
      const differs = differentSessions(2, kind).size > 0;
      if (differs) { tab.classList.add("different"); tab.appendChild(el("span", "export-tab-diff", "")); }
      tab.title = sub + (always ? "" : on ? " · exported" : " · not exported") + (differs ? " · different from the other sessions" : "");
      tab.addEventListener("click", () => { if (!current) { exp.mode = kind; rerender(); } });
      tab.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const all = [...tabs.children]; const i = all.indexOf(tab); const n = all[(i + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length];
        if (n) { e.preventDefault(); n.click(); setTimeout(() => { const t = outer.querySelector(".export-tab.on"); if (t) t.focus(); }, 0); }
      });
      tabs.appendChild(tab);
    });
    if (exp.step === 3) { pv.classList.add("export-tabs-end"); tabs.appendChild(pv); outer.insertBefore(tabs, rows); }
    {
      const kind = exp.mode;
      const always = kind === "framing";
      const on = always || !!st.outputs[kind];
      const body = el("div", "export-tab-body");
      if (!always) {
        const sum = el("div", "export-tab-sum");
        // O resumo lembra o Framing do passo 1 (não muda aqui)
        const cut = st.crop.ratio !== "asshot" && kind !== "lenticular" ? " · cut to " + ratioShown(session.name, st) + " (step 1)" : "";
        setWarnText(sum, on ? outputText(session, kind) + cut : "Off · tick the box in the tab to export it");
        body.appendChild(sum);
      }
      buildKind(kind, body, true);
      if (kind === "lenticular") {
        // "Print pitch test" mora na aba Lenticular (ferramenta dela), não mais no rodapé
        const pr = el("div", "export-pitch-row");
        const b = button("Print pitch test", () => { const n = lentSession(); if (n) openPitchTest(settingsFor(n).lent); },
          { kind: "btn-secondary", title: "A sheet to measure the real LPI of your lens sheet with your printer" });
        b.disabled = !lentSession();
        pr.append(b, el("span", "export-note", "Measure the real LPI of your lens sheet with your printer."));
        body.appendChild(pr);
      }
      if (always && chosenSessions().length > 1) {
        // Passo 1: "Same framing for all ticked sessions" (ligada por padrão; o alinhamento é por foto e não é copiado)
        // As travadas não contam: marcar a caixa não muda o Framing delas (pedido do dono, 2026-11-10)
        const free = chosenSessions().filter((o) => !framingLocked(o)), keptN = chosenSessions().length - free.length;
        let nd = 0;
        if (free.length > 1) {
          const keys = free.map((o) => stepConfig(o.name, 1)), count = {};
          keys.forEach((k) => { count[k] = (count[k] || 0) + 1; });
          let common = keys[0]; keys.forEach((k) => { if (count[k] > count[common]) common = k; });
          nd = keys.filter((k) => k !== common).length;
        }
        body.appendChild(sameBox("Same framing for all ticked sessions", nd > 0 ? "mixed" : exp.sameFraming ? "on" : "off", () => {
          exp.sameFraming = true;
          chosenSessions().forEach((o) => { if (o.name === session.name || framingLocked(o)) return; const ost = settingsFor(o.name); cropLoad(o, ost); ost.crop = Object.assign({}, st.crop, { loaded: true }); cropSave(o, ost); });
          toast("Same framing on " + plural(free.length, "session", "sessions") + (keptN ? " · " + plural(keptN, "locked session", "locked sessions") + " kept" : "") + " · ⌘Z undoes");
          rerender();
        }, () => { exp.sameFraming = false; rerender(); }, nd, "The aspect ratio and the crop position. The photo alignment stays per session."));
        const sameRow = body.lastElementChild;
        if (framingLocked(session)) { sameRow.classList.add("locked-ctl"); sameRow.querySelectorAll("input, button").forEach((x) => { x.disabled = true; }); }
        else {
          // As travadas ficam como estão (decisão do dono, 2026-11-10)
          const kept = chosenSessions().filter((o) => o.name !== session.name && framingLocked(o)).length;
          if (kept) { const k = el("div", "keep-note"); k.innerHTML = LOCK_SVG; k.appendChild(document.createTextNode(plural(kept, "ticked session keeps its framing: it has", "ticked sessions keep their framing: they have") + " edits, " + (kept === 1 ? "is" : "are") + " in Lightroom Classic, or " + (kept === 1 ? "has" : "have") + " a photo sent to Photoshop.")); body.appendChild(k); }
        }
      }
      if (!always && chosenSessions().length > 1) {
        // Passo 2: a mesma caixa, uma por saída, na última linha da aba
        const kd = kind, key = OUTPUT_KEY_OF[kd], nd = differentSessions(2, kd).size;
        body.appendChild(sameBox("Same settings for all sessions", sameState(exp.same[kd], 2, kd), () => {
          exp.same[kd] = true;
          chosenSessions().forEach((o) => { if (o.name === session.name) return; const t = settingsFor(o.name); t[key] = JSON.parse(JSON.stringify(st[key])); t.outputs[kd] = st.outputs[kd]; });
          toast(OUTPUTS.find(([k]) => k === kd)[1] + ": same settings on " + plural(chosenSessions().length, "session", "sessions") + " · ⌘Z undoes");
          rerender();
        }, () => { exp.same[kd] = false; rerender(); }, nd));
      }
      // ("Use edited photos" saiu daqui: fica no bloco Lightroom Classic do passo 2, Edit — protótipo A, 2026-11-07)
      rows.appendChild(body);
    }
    if (exp.step === 3 && !OUTPUT_KINDS.some((k) => st.outputs[k])) rows.appendChild(el("div", "export-note exp-none", "Tick at least one output: Photos, Sequence or Lenticular."));
    slideBlocks(outer, before, rows);
    if (exp.step === 1) return;  // nome e pasta: passo 3; "Apply to all sessions": passo 2

    // ("Apply to all sessions" saiu: a caixa "Same settings for all sessions" da aba faz isso)
  }

  // ---- Passo 2 · Edit (protótipo A "Editar dentro do Export", aprovado pelo dono em 2026-11-07) ----
  // Em cima, Original / Edited (a mesma chave da etiqueta Edited n / m e do "Use edited photos"). A prévia abre tocando,
  // com play e Reverse loop ligados, e mostra só o play/pause e o modo teatro; no teatro aparecem ‹ ▶ › Speed − + e
  // Reverse loop, como na tela cheia da janela principal (a mesma velocidade: 1x = 220 ms por foto). Na fileira, LR
  // (no Lightroom agora) e ED (tem editada); botão direito numa miniatura: só essa foto no Lightroom, Delete edit….
  // Embaixo, o bloco "Lightroom Classic" com os botões do estado da sessão.
  const editPlay = { speed: PLAY_SPEEDS.indexOf(1), reverse: true, dir: 1, playing: true };
  function openExportEdit(s) {
    if (!s || !sessions.length) return;
    if (!$("projectOverlay").classList.contains("hidden")) closeProjectWindow();
    exp.exitAfter = false;
    openExport();
    if (!exportable().some((x) => x.name === s.name)) return;
    if (!exp.selected.has(s.name)) { exp.selected.add(s.name); exp.selectedTouched = true; rememberSelection(); }
    exp.active = s.name; exp.photo = 0; exp.step = 2; exp.aligning = false;
    renderExport();
  }
  function editStep(session, items, st, outer, rows, rerender) {
    exp.keyNav = null; exp.keyMove = null; exp.alignToolKey = null; exp.alignAlt = null;
    cropLoad(session, st);
    const name = session.name;
    const hasEd = session.inProject && session.edited > 0;
    const showingEdited = hasEd && session.showEdited !== false;
    const editedFile = (item) => { const p = session.photos.find((x) => x.file === item.file); return !!(p && p.edited); };
    const inLr = (item) => editingOf(name, item.group) === "lr";
    const photoOf = (item) => session.photos.find((x) => x.file === item.file) || {};
    // Foto com acabamento do Photoshop: fica fora do Lightroom (decisão do dono, 2026-11-12, caminho A)
    const psKept = (item) => !!(photoOf(item).psEdited && editedFile(item));
    // Uma janela só (decisão do dono, 2026-11-12): o botão já reverte; o que a confirmação de sempre dizia fica num "?"
    const askRevertForLightroom = (item) => {
      const num = pad(photoOf(item).order || 0);
      dialog("Photo " + num + " was edited in Photoshop",
        "Lightroom Classic would work on the original, without the Photoshop work. To edit it there, revert it to the original first.", [
          { label: "Cancel", link: true },
          { label: "Revert to original", danger: true, onClick: () => deleteEditsNow(session, [item.file], true) },
        ]);
      ui.dialogTitle.appendChild(makeTip("Photo " + num + " goes back to the original. The edited file goes to the Stillpoint trash: ⌘Z or the Trash brings it back."));
    };
    const inPs = (item) => !!photoOf(item).psOpen;       // aberta no Photoshop, ainda não salva
    let psUpdate = null;                                  // o bloco Photoshop acompanha a foto selecionada
    const n = items.length;
    if (!(exp.photo >= 0 && exp.photo < n)) exp.photo = 0;
    outer.classList.toggle("theater", !!exp.editTheater);
    outer.classList.toggle("theater-strip", !!exp.editTheater);

    // Barra de cima: a sessão e Original / Edited
    const top = el("div", "export-scope");
    top.appendChild(el("span", "export-step1-title", "Edit · " + sessionTitle(sessions.find((x) => x.name === name) || session)));
    top.appendChild(el("span", "spacer"));
    const view = segmented([["original", "Original"], ["edited", "Edited"]], showingEdited ? "edited" : "original",
      (v) => { if ((v === "edited") === showingEdited) return; Promise.resolve(setShowEdited(session, v === "edited")).then(() => rerender()); },
      () => (hasEd ? "" : "No edited photos in this session yet"));
    view.classList.add("edit-view");
    view.title = "Which version the previews and the export use";
    top.appendChild(view);
    outer.insertBefore(top, rows);

    // Prévia grande
    const preview = el("div", "export-preview edit-preview");
    const img = document.createElement("img"); img.alt = "";
    const caption = el("div", "stage-caption");
    preview.append(img, caption);
    outer.insertBefore(preview, rows);
    // Fileira
    const stripScroll = el("div", "export-strip-scroll");
    const strip = el("ul", "export-strip fit-strip");
    stripScroll.appendChild(strip);
    const show = (k) => {
      const item = items[k];
      if (!item) return;
      exp.photo = k;
      // Com o recorte do passo 1, como sai na exportação e como chega ao Lightroom (pedido do dono, 2026-11-07)
      sessionPhoto(name, item.file, 1600).then((url) => (url ? framedUrl(session, items, st, item, url) : url))
        .then((url) => { if (url && exp.step === 2 && exp.active === name && exp.photo === k) img.src = url; });
      caption.innerHTML = "";
      caption.appendChild(el("b", "", pad(item.order || k + 1)));
      if (inLr(item)) {
        const d = el("span", "caption-app" + (lrLive.has(name) ? " live" : ""));
        d.dataset.session = name; d.title = "In Lightroom Classic"; d.innerHTML = '<i class="edit-dot"></i>';
        caption.appendChild(d);
      }
      caption.appendChild(el("span", "", item.title + (item.subtitle ? " · " + item.subtitle : "") + (hasEd && editedFile(item) ? (showingEdited ? " · edited" : " · original") : "")));
      caption.appendChild(el("span", "caption-file", item.file));
      [...strip.children].forEach((li, i) => li.classList.toggle("selected", i === k));
      if (psUpdate) psUpdate();
    };
    // Tocar (como o play da janela principal)
    let playBtn = null, ctrlPlay = null;
    const setIcons = () => { const ic = icon(exp.timer ? "pause" : "play"); if (playBtn) playBtn.innerHTML = ic; if (ctrlPlay) ctrlPlay.innerHTML = ic; };
    const tick = () => {
      if (n < 2) return;
      let i = exp.photo;
      if (!editPlay.reverse) i = (i + 1) % n;
      else { i += editPlay.dir; if (i >= n) { editPlay.dir = -1; i = n - 2; } else if (i < 0) { editPlay.dir = 1; i = 1; } }
      show(i);
    };
    const play = () => { stopPreview(); editPlay.playing = true; if (n > 1) exp.timer = setInterval(tick, Math.round(220 / PLAY_SPEEDS[editPlay.speed])); setIcons(); };
    const pause = () => { stopPreview(); editPlay.playing = false; setIcons(); };
    const toggle = () => { if (exp.timer) pause(); else play(); };  // (o sentido do vai-e-volta continua o de antes da pausa)
    exp.editToggle = toggle;
    const go = (k) => { pause(); show(Math.max(0, Math.min(n - 1, k))); const li = strip.children[exp.photo]; if (li) li.scrollIntoView({ block: "nearest", inline: "nearest" }); };
    exp.keyNav = (d) => go(((exp.photo + d) % n + n) % n);  // (dá a volta)

    items.forEach((item, k) => {
      const li = el("li", "frame");
      li.innerHTML = '<div class="frame-img"><img alt=""><span class="frame-badge"></span></div>';
      li.querySelector(".frame-badge").textContent = pad(item.order || k + 1);
      // Com o recorte do passo 1, inteira na caixa de sempre (pedido do dono, 2026-11-07)
      sessionPhoto(name, item.file, 320).then((url) => (url ? framedUrl(session, items, st, item, url, 320) : url))
        .then((url) => { if (url) li.querySelector("img").src = url; });
      const corner = el("span", "frame-corner");
      if (inLr(item)) {
        const b = el("span", "frame-app" + (lrLive.has(name) ? " live" : ""));
        b.dataset.session = name; b.title = "In Lightroom Classic"; b.innerHTML = '<i class="edit-dot"></i>LR';
        corner.appendChild(b);
      }
      if (inPs(item)) {
        const b = el("span", "frame-app live");
        b.title = "Sent to Photoshop: save there to bring the edited photo here"; b.innerHTML = '<i class="edit-dot"></i>PS';
        corner.appendChild(b);
      }
      // Etiquetas por programa (protótipo aprovado pelo dono em 2026-11-12, forma Y): o ED saiu. Verde = a foto foi
      // editada lá (LR, PS, ou os dois quando o Photoshop salvou por cima da editada do Lightroom); âmbar (acima) = está
      // lá agora. Enquanto a foto está no Lightroom, só o LR âmbar.
      if (editedFile(item)) {
        const ph = photoOf(item);
        if ((!ph.psEdited || ph.psLr) && !inLr(item)) { const b = el("span", "frame-app ed", "LR"); b.title = "Edited in Lightroom Classic"; corner.appendChild(b); }
        if (ph.psEdited) { const b = el("span", "frame-app ps-done", "PS"); b.title = "Edited in Photoshop"; corner.appendChild(b); }
      }
      {
        // Editada com outra proporção: não é usada (a miniatura mostra a original, com o triângulo)
        const ph = session.photos.find((x) => x.file === item.file);
        if (ph && ph.refused) {
          const b = el("span", "frame-app refused"); b.innerHTML = ALERT_SVG;
          b.title = "The edited file is " + ph.refused + " and the session is " + (ph.refusedWant || "another shape") + ": it is not used";
          corner.appendChild(b);
        }
      }
      if (corner.childNodes.length) li.appendChild(corner);
      li.dataset.file = item.file;
      li.addEventListener("click", () => go(k));
      // Botão direito: só esta foto no Lightroom Classic; Revert to original… nas que têm editada (o Export não apaga
      // fotos: decisão L1 do dono, 2026-11-10)
      li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        go(k);
        popupMenuAt(e.clientX, e.clientY, [
          { label: "Edit just this photo in Lightroom Classic", onClick: () => { if (psKept(item)) askRevertForLightroom(item); else if (!adobeMissingBuild()) startLightroom(session, item.group, "photo"); } },
          { label: "Edit just this photo in Photoshop", onClick: () => startPhotoshop(session, item) },
          ...(editedFile(item) || photoOf(item).refused ? ["-", { label: "Revert to original…", danger: true, onClick: () => deleteEdits(session, [item.file]) }] : []),
        ]);
      });
      strip.appendChild(li);
    });
    const slot = el("div", "export-strip-slot");
    slot.appendChild(stripScroll);
    outer.insertBefore(slot, rows);

    // Play / pause (fora do teatro) e o modo teatro
    playBtn = button("", toggle, { icon: "pause", title: "Play / pause (space)", kind: "btn-overlay" });
    playBtn.classList.add("preview-play", "edit-play");
    preview.appendChild(playBtn);
    const tb = button("", () => {
      const from = preview.offsetHeight;
      exp.editTheater = !exp.editTheater;
      applyT();
      slideHeight(preview, from);
      if (exp.editTheater) reveal(CTRLS_REVEAL_MS);
      else { const r = outer.querySelector(".export-rows"); if (r && r.animate) r.animate([{ opacity: 0 }, { opacity: 1 }], { duration: EASE_MS, easing: "ease" }); }
    }, { icon: "theaterIn", title: "Theater mode: larger preview, settings hidden", kind: "btn-secondary" });
    tb.classList.add("lent-theater-btn");
    preview.appendChild(tb);
    theaterFade(preview);
    // No teatro: ‹ ▶ › Speed e Reverse loop sobre a foto, no canto de cima à direita (somem 2 s depois de o mouse parar)
    const ctrls = el("div", "cs-review-ctrls stage-ctrls edit-ctrls");
    ctrlPlay = button("", toggle, { icon: "play", title: "Play the sequence (space)" });
    const speedLabel = el("span", "play-speed");
    speedLabel.title = "Playback speed";
    const slower = button("", () => changeSpeed(-1), { icon: "minus", title: "Slower" });
    const faster = button("", () => changeSpeed(1), { icon: "plus", title: "Faster" });
    const renderSpeed = () => {
      const v = PLAY_SPEEDS[editPlay.speed];
      speedLabel.textContent = (v % 1 === 0 ? v.toFixed(1) : String(v)) + "x";
      slower.disabled = editPlay.speed === 0;
      faster.disabled = editPlay.speed === PLAY_SPEEDS.length - 1;
    };
    const changeSpeed = (d) => { editPlay.speed = Math.max(0, Math.min(PLAY_SPEEDS.length - 1, editPlay.speed + d)); renderSpeed(); if (exp.timer) play(); };
    renderSpeed();
    const group = el("div", "play-group");
    group.append(el("span", "play-group-caption", "Speed"), slower, speedLabel, faster);
    const loop = el("label", "log-option play-option");
    loop.title = "Play back and forth (1, 2, 3, 2, 1...)";
    const loopBox = document.createElement("input"); loopBox.type = "checkbox"; loopBox.checked = editPlay.reverse;
    loopBox.addEventListener("change", () => { editPlay.reverse = loopBox.checked; editPlay.dir = 1; });
    loop.append(loopBox, document.createTextNode(" Reverse loop"));
    ctrls.append(button("", () => go(exp.photo - 1), { icon: "left", title: "Previous photo" }), ctrlPlay,
      button("", () => go(exp.photo + 1), { icon: "right", title: "Next photo" }), group, loop);
    const reveal = fadeControls(preview, ctrls);
    const applyT = () => {
      outer.classList.toggle("theater", !!exp.editTheater);
      outer.classList.toggle("theater-strip", !!exp.editTheater);
      tb.classList.toggle("on", !!exp.editTheater);
      tb.innerHTML = icon(exp.editTheater ? "theaterOut" : "theaterIn");
      tb.title = exp.editTheater ? "Leave theater mode" : "Theater mode: larger preview, settings hidden";
      tb.setAttribute("aria-label", tb.title);
    };
    applyT();
    // Todas antes (já recortadas), para tocar sem falhas
    items.forEach((item) => sessionPhoto(name, item.file, 1600).then((url) => (url ? framedUrl(session, items, st, item, url) : url)));
    show(exp.photo);
    if (editPlay.playing) play(); else setIcons();

    // Bloco Lightroom Classic
    const box = el("div", "lr-block");
    const head = el("div", "lr-head");
    head.appendChild(el("span", "lr-title", "Lightroom Classic"));
    const actions = el("div", "lr-actions");
    const kept = items.filter(psKept), going = items.length - kept.length;
    // (a foto aberta, se for das que vão; senão a primeira que vai)
    // Com fotos que ficam fora: uma janela na primeira vez de cada sessão (e quando as fotos protegidas mudam); nos
    // envios seguintes, só o aviso âmbar depois de enviar (decisão do dono, 2026-11-12, opção C)
    const keptWords = () => { const nums = kept.map((x) => pad(photoOf(x).order || 0)); return kept.length > 3 ? kept.length + " photos stay" : kept.length > 1 ? "Photos " + nums.join(", ") + " stay" : "Photo " + nums[0] + " stays"; };
    const sendNow = (asked) => {
      const cur = items[exp.photo]; const it = (cur && !psKept(cur) ? cur : items.find((x) => !psKept(x))) || {};
      lrKeptNote = kept.length && !asked ? { session: name, text: plural(going, "photo", "photos") + " sent to Lightroom Classic · " + keptWords() + " out: edited in Photoshop" } : null;
      startLightroom(session, it.group || "", "session");
    };
    const send = () => {
      if (adobeMissingBuild()) return;
      const key = kept.map((x) => x.group).join(",");
      if (!kept.length || !going || psKeptWarned[name] === key) { sendNow(); return; }
      dialog(keptWords() + " out of Lightroom Classic",
        (kept.length > 1 ? "They were" : "It was") + " edited in Photoshop: Lightroom Classic would work on the original, without the Photoshop work. To edit " + (kept.length > 1 ? "one" : "it") + " there, revert it to the original first.", [
          { label: "Cancel", link: true },
          { label: "Send " + plural(going, "photo", "photos"), primary: true, onClick: () => { psKeptWarned[name] = key; savePsKeptWarned(); sendNow(true); } },
        ]);
    };
    const lrEdited = items.some((x) => editedFile(x) && !psKept(x));
    const total = session.photos.length;
    const lrN = Object.values(editingBySession[name] || {}).filter((x) => x === "lr").length;
    let note = null, lockNote = null, help = "";
    // Editadas que chegaram com outra proporção (não usadas)
    const refused = session.photos.filter((x) => x.refused);
    // Revert to original… também leva a editada que não foi usada (pedido do dono, 2026-11-12: um corte salvo no
    // Photoshop não tem como ser desfeito depois de fechar o documento). Sem recusadas: as editadas da sessão, como antes.
    const revertFiles = () => (refused.length ? items.filter((it) => photoOf(it).edited || photoOf(it).refused).map((it) => it.file) : []);
    if (lrN) {
      const state = el("span", "lr-state" + (lrLive.has(name) ? " live" : ""));
      state.dataset.session = name;
      state.innerHTML = '<i class="edit-dot"></i>';
      state.appendChild(document.createTextNode("In Lightroom Classic · " + plural(lrN, "photo", "photos")));
      head.appendChild(state);
      // O Lightroom está aberto em outro catálogo: qual abrir para ver as fotos; o texto é um link que manda o Lightroom
      // abrir esse catálogo (decisões do dono, 2026-11-10)
      if (lrElsewhere[name]) {
        const cat = lrElsewhere[name];
        const link = button("open the catalog " + cat + " to see " + (lrN === 1 ? "it" : "them"), () => {
          if (typeof window.adobeOpenCatalog !== "function") { toast("This build cannot do that yet. Build the app again.", 8000); return; }
          Promise.resolve(window.adobeOpenCatalog(name)).then((r) => {
            if (r && r.ok) toast("Opening the catalog " + cat + " in Lightroom Classic · click Relaunch there", 7000);
            else toast((r && r.error) || "Could not open the catalog.", 8000, { warn: true });
          });
        }, { title: "Open the catalog " + cat + " in Lightroom Classic (Lightroom asks to relaunch)" });
        link.classList.add("lr-catalog-link");
        head.appendChild(link);
      }
      actions.appendChild(button("Done editing", () => doneEditing(session), { title: "Take the session out of Lightroom Classic: its collection leaves the catalog" }));
      help = "Edit the photos in Lightroom Classic, then click Export to Stillpoint in the Stillpoint panel: the edited photos come back here by themselves.";
    } else if (hasEd) {
      const again = button(lrEdited ? "Edit again in Lightroom Classic" : "Edit in Lightroom Classic", send, { title: lrEdited ? "Send the session to Lightroom Classic again, with its edits" : "Send the session to Lightroom Classic" });
      if (!going) again.disabled = true;
      actions.appendChild(again);
      // (a caixa "Use edited photos" saiu: fica só o Original / Edited de cima, que é a mesma chave; decisão do dono, 2026-11-10)
      if (session.edited < total && showingEdited) note = el("div", "export-note lr-warn", "Edited and original photos will be mixed in the export.");
      help = !kept.length ? "Sends the session to Lightroom Classic again, with its edits. Edit there, then click Export to Stillpoint in the Stillpoint panel."
        : !going ? "Photos edited in Photoshop do not go to Lightroom Classic: it would work on the original, without the Photoshop work. To edit one there, right-click it and choose Revert to original…"
        : "Sends " + plural(going, "photo", "photos") + " to Lightroom Classic" + (lrEdited ? ", with the edits" : "") + ". Photos edited in Photoshop stay out: to edit one there, right-click it and choose Revert to original…";
      lockNote = el("div", "export-note", "Framing locked (" + framingWords(st, session.name) + ") while there are edited photos.");
    } else {
      // (sem "Not edited": a falta de etiqueta já diz, como nas miniaturas; decisão do dono, 2026-11-10)
      actions.appendChild(button("Edit in Lightroom Classic", send, { title: "Send the session to Lightroom Classic" }));
      const framing = st.crop.ratio === "asshot" ? "As shot: nothing is cut" : ratioShown(session.name, st) + ", " + placeText(st.crop.x, st.crop.y);
      help = "Sends the " + plural(total, "photo", "photos") + " to Lightroom Classic, cut to this session's framing (" + framing + "). Edit them there, then click Export to Stillpoint in the Stillpoint panel.";
    }
    // A explicação fica num "?" ao lado do título (pedido do dono, 2026-11-11); o aviso âmbar e a linha do Framing
    // travado continuam à vista
    if (help) head.querySelector(".lr-title").after(makeTip(help));
    box.append(head, actions);
    if (kept.length) {
      const nums = kept.map((x) => pad(photoOf(x).order || 0));
      box.appendChild(el("div", "export-note stay-note", (!going ? "All photos stay" : kept.length > 3 ? kept.length + " photos stay" : kept.length > 1 ? "Photos " + nums.join(", ") + " stay" : "Photo " + nums[0] + " stays") + " out: edited in Photoshop."));
    }
    // Faixa "Edited photos" (protótipo aprovado pelo dono em 2026-11-12): o que é das editadas em geral fica acima dos
    // dois programas, e não dentro do Lightroom: o estado, Revert to original… e os avisos. Some sem editada nem
    // recusada. Com a sessão no Lightroom não há Revert to original… (como antes; o botão direito da miniatura tem).
    if (session.edited > 0 || refused.length) {
      const strip = el("div", "lr-block ed-strip"), sHead = el("div", "lr-head");
      sHead.appendChild(el("span", "lr-title", "Edited photos"));
      sHead.appendChild(el("span", "lr-state", [session.edited > 0 ? session.edited + " of " + plural(total, "photo", "photos") + " edited" : "", refused.length ? refused.length + " not used" : ""].filter(Boolean).join(" · ")));
      if (!lrN) sHead.appendChild(button("Revert to original…", () => deleteEdits(session, revertFiles()), { kind: "btn-danger",
        title: "Put the edited photos of this session back to the original: the edited files go to the trash" }));
      strip.appendChild(sHead);
      if (note) strip.appendChild(note);
      if (lockNote) strip.appendChild(lockNote);
      refused.forEach((x) => strip.appendChild(el("div", "export-note lr-warn", "Photo " + pad(x.order || 0) + " not used: it is " + x.refused + ", the session is " + (x.refusedWant || "another shape") +
        ". Fix the crop and save again, or revert it.")));
      rows.appendChild(strip);
    }
    // Os dois programas lado a lado (decisão do dono, 2026-11-12); com a janela estreita o Photoshop desce
    const pair = el("div", "app-pair");
    pair.appendChild(box);
    rows.appendChild(pair);

    // Bloco Photoshop (protótipo "Photoshop no Export" aprovado pelo dono em 2026-11-12): uma foto por vez, a selecionada
    // na fileira. O Photoshop é o acabamento, depois do Lightroom; a foto volta ao salvar lá (⌘S).
    {
      const ps = el("div", "lr-block ps-block");
      const psHead = el("div", "lr-head"), psActions = el("div", "lr-actions");
      psHead.appendChild(el("span", "lr-title", "Photoshop"));
      ps.append(psHead, psActions);
      pair.appendChild(ps);
      let shown = "";
      psUpdate = () => {
        const item = items[exp.photo] || items[0];
        if (!item) return;
        const num = pad(item.order || exp.photo + 1), open = inPs(item), edited = editedFile(item), fromPs = edited && !!photoOf(item).psEdited;
        const key = num + "|" + open + "|" + edited + "|" + fromPs;
        if (key === shown) return;
        shown = key;
        [...psHead.querySelectorAll(".lr-state, .info-tip")].forEach((x) => x.remove());
        psActions.innerHTML = "";
        const run = () => { stopPreview(); editPlay.playing = false; setIcons(); startPhotoshop(session, item); };
        let help;
        if (open) {
          const state = el("span", "lr-state live");
          state.innerHTML = '<i class="edit-dot"></i>';
          state.appendChild(document.createTextNode("Photo " + num + " sent to Photoshop · save there (⌘S) to bring it back"));
          psHead.appendChild(state);
          psActions.appendChild(button("Open photo " + num + " again", run, { title: "Open the working copy of photo " + num + " in Photoshop again" }));
          psActions.appendChild(button("Cancel", () => cancelPhotoshop(session, item), { kind: "btn-link", title: "Forget the working copy of photo " + num + " (it was not saved yet)" }));
          help = "Stillpoint made a working copy of photo " + num + " and asked Photoshop to open it. Save it there (⌘S) and the edited photo comes here. Cancel forgets the working copy, if it was not saved yet. The framing of this session stays locked in step 1 meanwhile.";
        } else if (edited) {
          if (fromPs) psHead.appendChild(el("span", "lr-state", "Photo " + num + " edited in Photoshop"));
          psActions.appendChild(button("Edit photo " + num + (fromPs ? " again" : "") + " in Photoshop", run, { title: "Open the edited file of photo " + num + " in Photoshop" }));
          help = fromPs ? "Opens the same file again, with what you saved. Every save in Photoshop updates the photo here."
            : "For the finishing touches, after Lightroom Classic: opens the edited photo " + num + " in Photoshop. Save it there (⌘S) and the photo is updated here.";
        } else {
          psActions.appendChild(button("Edit photo " + num + " in Photoshop", run, { title: "Open a working copy of photo " + num + " in Photoshop" }));
          help = "For the finishing touches, after Lightroom Classic. Opens a working copy of the photo selected above in Photoshop, cut to this session's framing. Edit it there and save (⌘S): the edited photo comes to Stillpoint. Every save updates it here.";
        }
        psHead.querySelector(".lr-title").after(makeTip(help));
      };
      psUpdate();
    }
  }
  // Edit in Photoshop (decisões do dono, 2026-11-11/12): a foto volta por cópia de trabalho e ⌘S
  function startPhotoshop(session, item, force) {
    if (typeof window.adobeEditInPhotoshop !== "function") { toast("This build cannot do that yet. Build the app again.", 8000); return; }
    const num = pad(item.order || 0);
    Promise.resolve(window.adobeEditInPhotoshop(session.name, item.group || "", force ? "force" : "")).then((r) => {
      if (r && r.ok) {
        const text = "Photo " + (r.number || num) + " sent to Photoshop" + (r.again ? "" : " · save there (⌘S) to bring the edit here");
        toast(text, r.again ? TOAST_MS : 7000);
        log("Edit in Photoshop: photo " + (r.number || num) + " · " + sessionShort(session) + " (" + r.opened + ")");
        return;
      }
      const again = () => startPhotoshop(session, item, force);
      if (r && r.problem === "missing") {
        dialog("Photoshop is not installed", "Edit in Photoshop needs Adobe Photoshop on this computer. If it is installed in another place, choose it with Locate.", [
          { label: "Cancel", link: true, left: true },
          { label: "Get Photoshop", onClick: () => window.adobeGetApp("photoshop") },
          { label: "Locate…", primary: true, onClick: () => locateAdobe("photoshop", again) },
        ]);
      } else if (r && r.problem === "raw") {
        // Decisão do dono (2026-11-11): RAW sem editada não abre; explica e oferece o Lightroom
        dialog("Photo " + (r.number || num) + " is a RAW file", "Photoshop needs a copy to work on, and Stillpoint cannot make one from a RAW file. Edit the photo in Lightroom Classic first: after Export to Stillpoint, Edit in Photoshop opens the edited photo.", [
          { label: "Cancel", link: true },
          { label: "Edit in Lightroom Classic", primary: true, onClick: () => { if (!adobeMissingBuild()) startLightroom(session, item.group, "photo"); } },
        ]);
      } else if (r && r.problem === "inlr") {
        dialog("Photo " + (r.number || num) + " is in Lightroom Classic", "When you save it in Photoshop, it leaves Lightroom Classic: the Photoshop version is the one that stays.", [
          { label: "Cancel", link: true },
          { label: "Open in Photoshop anyway", primary: true, onClick: () => startPhotoshop(session, item, true) },
        ]);
      } else {
        const text = (r && r.error) || "Could not open the photo in Photoshop.";
        toast(text, 9000, { warn: true });
        log("Edit in Photoshop: " + text, "warn");
      }
    });
  }
  function cancelPhotoshop(session, item) {
    if (typeof window.adobePhotoshopCancel !== "function") return;
    Promise.resolve(window.adobePhotoshopCancel(session.name, item.group || "")).then((r) => {
      if (r && r.ok) { toast("Photo " + pad(item.order || 0) + " · Photoshop editing cancelled"); log("Edit in Photoshop cancelled: photo " + pad(item.order || 0) + " · " + sessionShort(session)); }
    });
  }
  // Espaço nas outras telas com a sequência de uma sessão (pedido do dono, 2026-11-27): Export › Framing, Export ›
  // Outputs › Sequence e Camera settings › Match automatically. Na janela, antes dos tratadores das telas. No Align
  // photos e no passo 3 do Align cameras o espaço continua sendo "segurar e arrastar para mover a vista".
  window.addEventListener("keydown", (e) => {
    if (e.key !== " " || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!$("dialogOverlay").classList.contains("hidden") || !$("promptOverlay").classList.contains("hidden") || openMenu || selectMenu) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.tagName === "BUTTON" || t.tagName === "LABEL")) return;
    if (t && typeof t.keyAct === "function") return;
    if (alignEditOn()) return;
    let fn = null;
    if (!$("exportOverlay").classList.contains("hidden")) {
      if (exp.step === 1 && !exp.aligning) fn = exp.framingToggle;
      else if (exp.step === 3 && exp.mode === "sequence") fn = exp.seqToggle;
    } else if (!$("camSettingsOverlay").classList.contains("hidden") && !$("csMatch").classList.contains("hidden") && typeof csMatchTogglePlay === "function" && document.querySelector("#csMatch .cs-review-ctrls")) fn = csMatchTogglePlay;
    if (!fn) return;
    e.preventDefault(); e.stopImmediatePropagation();
    fn();
  }, true);
  // Espaço no Export › Edit: play / pause (como na janela principal); num botão com o foco, o próprio botão responde
  document.addEventListener("keydown", (e) => {
    if (e.key !== " " || e.repeat || exp.step !== 2 || $("exportOverlay").classList.contains("hidden") || !exp.editToggle) return;
    if (!$("dialogOverlay").classList.contains("hidden") || openMenu) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.tagName === "BUTTON" || t.tagName === "LABEL")) return;
    e.preventDefault(); e.stopImmediatePropagation();  // a janela principal, atrás, não toca junto
    exp.editToggle();
  }, true);

  // Passo 4 (Review): uma linha por sessão marcada, o nome das pastas e "Export to"
  function renderReview(outer, rows, rerender) {
    rows.remove();
    // O nome vale para todas as marcadas; a sessão "ativa" tem de ser uma delas (syncAll copia dela)
    if (!exp.selected.has(exp.active)) { const f = chosenSessions()[0]; if (f) exp.active = f.name; }
    const wrap = el("div", "export-review");
    const table = document.createElement("table");
    table.innerHTML = "<thead><tr><th></th><th>Session</th><th>Framing</th><th>Outputs</th><th>Folder</th></tr></thead>";
    const tbody = document.createElement("tbody");
    const chosen = chosenSessions();
    const editLink = (step, s, mode) => {
      const b = el("button", "review-edit", "Edit"); b.type = "button";
      b.title = step === 1 ? "Change the framing of this session (step 1)" : "Change the outputs of this session (step 3)";
      b.addEventListener("click", () => { exp.active = s.name; exp.photo = 0; if (mode) exp.mode = mode; exp.step = step; exp.aligning = false; renderExport(); });
      return b;
    };
    chosen.forEach((s) => {
      const st = settingsFor(s.name); cropLoad(s, st); alignLoad(s, st);
      const label = sessionLabel(s.name);
      const tr = document.createElement("tr");
      const tdT = document.createElement("td"); const th = el("span", "review-thumb"); tdT.appendChild(th);
      const first = sessionItems(s).find((i) => i.previewable);
      if (first) sessionPhoto(s.name, first.file, 320).then((url) => (url ? framedUrl(s, sessionItems(s).filter((i) => i.previewable), st, first, url, 320) : url))
        .then((url) => { if (url) th.style.backgroundImage = "url(" + url + ")"; });
      const tdS = document.createElement("td");
      tdS.append(document.createTextNode((s.label ? s.label + " · " : "") + label.date), document.createElement("br"), el("span", "dim", plural(sessionItems(s).length, "photo", "photos")));
      const tdF = document.createElement("td");
      const r = ratioInfoCached(s.name), aligned = needsRatio(s, st) ? 0 : Object.keys(st.align.byFile).filter((f) => !alignBlank(st.align.byFile[f])).length;
      const names = { 0: "left", 0.5: "centre", 1: "right" }, vnames = { 0: "top", 0.5: "", 1: "bottom" };
      const warned = st.crop.ratio === "asshot" && r && r.mixed && !aligned;
      if (warned) { const w = mixedWarn("As shot · mixed ratios: the sequence will jump and the lenticular subject changes size"); const e = editLink(1, s, "framing"); e.classList.add("in-warn"); w.lastChild.append(" ", e); tdF.appendChild(w); }
      else {
        const pos = st.crop.ratio === "asshot" ? "" : " · " + ([vnames[st.crop.y], names[st.crop.x]].filter((x) => x && x !== undefined).join(" ") || "custom position");
        tdF.appendChild(document.createTextNode(ratioShown(s.name, st) + pos));
        if (aligned) { tdF.appendChild(document.createElement("br")); tdF.appendChild(el("span", "dim", plural(aligned, "photo", "photos") + " aligned")); }
      }
      if (!warned) tdF.appendChild(editLink(1, s, "framing"));
      const tdO = document.createElement("td");
      const kinds = OUTPUT_KINDS.filter((k) => st.outputs[k]);
      if (!kinds.length) tdO.appendChild(el("span", "amb", "No output ticked"));
      kinds.forEach((k, i) => { if (i) tdO.appendChild(document.createElement("br")); const line = el("span", "", ""); setWarnText(line, outputText(s, k)); tdO.appendChild(line); });
      tdO.appendChild(editLink(3, s, kinds[0] || "photos"));
      const tdD = document.createElement("td"); tdD.textContent = folderName(s);
      tr.append(tdT, tdS, tdF, tdO, tdD);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    // Só a lista de sessões rola; "Name" e "Export to" ficam presos embaixo (decisão do dono, 2026-11-04)
    const listBox = el("div", "export-review-list");
    listBox.appendChild(table);
    wrap.appendChild(listBox);

    // Nome (vale para todas as sessões marcadas) e pasta
    const boxes = el("div", "export-review-boxes");
    const nameBox = el("div", "export-review-box"); nameBox.appendChild(el("h4", "", "Name"));
    const st = settingsFor(exp.active);
    const n = st.naming;
    const setAll = (fn) => { chosen.forEach((s) => fn(settingsFor(s.name).naming)); };
    const nameRow = row("Folders");
    const nameCol = el("div", "export-name-col");
    nameCol.appendChild(segmented([["date", "Date + time"], ["number", "Number"], ["custom", "Custom"]], n.kind, (v) => { setAll((x) => { x.kind = v; }); rerender(); }));
    nameRow.appendChild(nameCol);
    nameBox.appendChild(nameRow);
    if (n.kind === "custom") {
      const custom = el("div", "export-name-custom");
      const input = document.createElement("input");
      input.className = "export-name"; input.placeholder = "Name, e.g. Studio test"; input.maxLength = 80; input.value = n.text;
      input.addEventListener("input", () => {
        const v = input.value.replace(/\|/g, ""); setAll((x) => { x.text = v; });
        [...tbody.children].forEach((tr, i) => { tr.lastChild.textContent = folderName(chosen[i]); });
        refreshSummaries();
      });
      custom.appendChild(input);
      custom.appendChild(checkOption("Add date + time", n.date, (v) => { setAll((x) => { x.date = v; }); rerender(); }));
      if (n.date) custom.appendChild(segmented([["before", "Before"], ["after", "After"]], n.position, (v) => { setAll((x) => { x.position = v; }); rerender(); }));
      nameCol.appendChild(custom);
    }
    addTip(nameBox, "Date + time: each session folder is named after when it was shot. Number: 01, 02… continuing from the ones already in the destination folder. " +
      "Custom: a name you type; sessions with the same name get numbers (01, 02…). The name applies to every ticked session.", "Folders");
    // Onde salva: com Project aberto, <Project>/Exports; sem, <pasta do Stillpoint>/Exports.
    // "Choose another folder…" vale só para este salvamento (como no New project)
    const destBox = el("div", "export-review-box"); destBox.appendChild(el("h4", "", "Export to"));
    const where = exp.dest || exp.destDefault || "";
    const path = el("span", "export-dest", where ? "\u200E" + where + "\u200E" : "…"); path.title = where;
    destBox.appendChild(path);
    const destBtns = el("div", "export-pitch-row");
    destBtns.appendChild(button("Choose another folder…", () => {
      if (typeof window.chooseExportFolder !== "function") { toast("This build cannot do that yet. Build the app again.", 8000); return; }
      Promise.resolve(window.chooseExportFolder(where)).then((r) => { if (r && r.folder) { exp.dest = r.folder; rerender(); } });
    }, { kind: "btn-secondary" }));
    // Sempre à vista (decisão do dono, 2026-11-04); apagado quando já é a pasta padrão
    const resetDest = button("Use the default folder", () => { exp.dest = null; rerender(); },
      { kind: "btn-secondary", title: exp.dest ? "Back to " + (exp.destProject ? "the project's Exports folder" : "the default folder") + ": " + (exp.destDefault || "") : "Already the default folder" });
    resetDest.disabled = !exp.dest;
    destBtns.appendChild(resetDest);
    destBox.appendChild(destBtns);
    destBox.appendChild(el("span", "export-note", plural(chosen.length, "folder", "folders") + " · one per session"));
    boxes.append(nameBox, destBox);
    wrap.appendChild(boxes);
    outer.appendChild(wrap);
  }

  function exportSpec(name) {
    const st = settingsFor(name);
    const n = st.naming;
    const head = [name, n.kind, (n.text || "").replace(/\|/g, ""), n.date ? 1 : 0, n.position];
    // "outputs": fotos (formato|qualidade; formato vazio = não), sequência (formatos vazios = não)
    // e lenticular (1|0 e os valores), tudo numa linha por sessão
    const o = st.outputs, s = st.seq, l = st.lent;
    return [...head, "outputs",
      o.photos ? [st.photos.original ? "original" : "", st.photos.convert ? st.photos.format : ""].filter(Boolean).join(",") : "", st.photos.quality,
      o.sequence ? s.formats.join(",") : "", s.fps, s.loops, s.reverse ? 1 : 0, s.height, s.quality,
      o.lenticular ? 1 : 0, lentPitch(l), l.dpi, (l.widthCm / CM_PER_IN).toFixed(4), (l.heightCm / CM_PER_IN).toFixed(4), l.effect, l.reverse ? 1 : 0,
      l.cropMarks ? 1 : 0, l.alignMarks ? 1 : 0, l.bleedMm || 0, l.lpi,
      // Parte 4 da Proporção: 25 proporção | 26 posição x | 27 posição y | 28 same size | 29 placement | 30 faixa
      cropKey(st), st.crop.x.toFixed(3), st.crop.y.toFixed(3), 1, l.placement || "fill", lentBand,
      // 31 resolução com câmeras diferentes: "low" = pela de menor resolução (vazio = pela de maior)
      st.crop.res === "low" ? "low" : ""].join("|");
  }

  function runExport(deleteRest) {
    const names = exportable().filter((s) => exp.selected.has(s.name)).map((s) => s.name);
    exp.waiting = true;  // a janela fica aberta até salvar de fato
    // Project: "project" = direto para <Project>/Exports; "edited" = usar as editadas quando houver
    // "dest": o 3º argumento é a pasta (vazio = a padrão), sem perguntar
    // As editadas: cada sessão segue a etiqueta "Edited n / m" (ou "Use edited photos" em Outputs), lida pelo app
    const flags = [deleteRest ? "delete" : "", "dest"].filter(Boolean).join(",");
    if (exp.project) window.projectExportDefaults(JSON.stringify({ mode: exp.mode }));
    window.exportSessions(exp.project ? "project" : exp.exitAfter ? "exit" : "", flags, exp.dest || "", ...names.map(exportSpec));
  }

  // Formatos misturados: salvando como Original, umas câmeras mandaram RAW e outras só JPEG
  // (Quality diferente). Avisa antes, para a pessoa igualar em Camera settings se quiser.
  const RAW_RE = /\.(cr2|cr3|crw|nef|nrw|arw|srf|sr2|dng|raf|orf|rw2|pef|raw)$/i;
  function mixedFormats() {
    const raw = new Set(), jpeg = new Set();
    sessions.filter((s) => exp.selected.has(s.name) && settingsFor(s.name).outputs.photos && settingsFor(s.name).photos.original).forEach((s) => {
      const byCam = {};
      s.photos.forEach((p) => { if (!p.camera) return; byCam[p.camera] = byCam[p.camera] || { raw: false }; if (RAW_RE.test(p.file)) byCam[p.camera].raw = true; });
      Object.keys(byCam).forEach((cam) => (byCam[cam].raw ? raw : jpeg).add(cam));
    });
    jpeg.forEach((c) => { if (raw.has(c)) jpeg.delete(c); });
    return raw.size && jpeg.size ? { raw: [...raw].sort(), jpeg: [...jpeg].sort() } : null;
  }
  // Sessão escolhida com o Lenticular marcado (a aberta, se for o caso)
  function lentSession() {
    const names = [exp.active].concat([...exp.selected]).filter((n) => exp.selected.has(n));
    return names.find((n) => settingsFor(n).outputs.lenticular) || null;
  }
  let pitchAsk = true;  // "Don't ask again" (pref.pitchAsk = "off")
  function confirmExport() {
    const chosen = exp.selected.size;
    if (!chosen) return;
    // Lenticular com o LPI de fábrica (sem pitch medido): sugere a folha de teste antes
    const lentName = lentSession();
    if (lentName && pitchAsk && !exp.pitchChecked && !(settingsFor(lentName).lent.pitch > 0)) {
      const l = settingsFor(lentName).lent;
      dialog("Print a pitch test first?",
        "The lenticular print uses the LPI on the lens package (" + l.lpi + "). Real lens sheets differ a little with each printer, and a small " +
        "difference makes the effect blurry or striped. A pitch test (one sheet) shows the real value: type it in \"Measured pitch\" and then export.", [
        { label: "Don't ask again", link: true, onClick: () => { pitchAsk = false; window.savePref("pitchAsk", "off"); exp.pitchChecked = true; confirmExport(); exp.pitchChecked = false; } },
        { label: "Print pitch test", onClick: () => openPitchTest(l) },
        { label: "Export anyway", primary: true, onClick: () => { exp.pitchChecked = true; confirmExport(); exp.pitchChecked = false; } },
      ]);
      return;
    }
    const mixed = mixedFormats();
    if (mixed && !exp.formatsChecked) {
      dialog("Not every camera sent RAW",
        "RAW: " + mixed.raw.join(", ") + ". JPEG only: " + mixed.jpeg.join(", ") + ". Exported as Original, each camera keeps the format it shot. " +
        "To make them the same, set Quality in Camera settings before the next session, or export as JPG to convert all of them now.", [
        { label: "Back" },
        { label: "Export as is", primary: true, onClick: () => { exp.formatsChecked = true; confirmExport(); exp.formatsChecked = false; } },
      ]);
      return;
    }
    const left = exportable().length - chosen;
    if (!left || exp.project) return runExport(false);  // Project: exportar nunca apaga nada
    dialog("Delete the sessions you did not select?",
      plural(left, "session was", "sessions were") + " not selected. You can delete " + (left === 1 ? "it" : "them") +
      " after the others are exported, or keep " + (left === 1 ? "it" : "them") + " in the app to export later.", [
      { label: "Back" },
      { label: "Keep " + (left === 1 ? "it" : "them"), onClick: () => runExport(false) },
      { label: "Delete " + (left === 1 ? "it" : "them"), danger: true, onClick: () => runExport(true) },
    ]);
  }

  ui.saveBtn.addEventListener("click", () => startSave(false));
  $("exportSelectAll").addEventListener("click", () => { exp.selectedTouched = true; exp.selected = new Set(exportable().map((s) => s.name)); rememberSelection(); renderExportList(); updateExportCount(); photoRerender(); });
  $("exportUnselectAll").addEventListener("click", () => { exp.selectedTouched = true; exp.selected.clear(); rememberSelection(); renderExportList(); updateExportCount(); photoRerender(); });
  $("exportCancel").addEventListener("click", askCloseExport);
  $("exportConfirm").addEventListener("click", () => {
    if (exp.step === 1 && exp.aligning) { exp.aligning = false; renderExport(); return; }  // "Done aligning"
    if (exp.step < 4) goExportStep(exp.step + 1); else confirmExport();
  });
  $("exportBack").addEventListener("click", () => goExportStep(exp.step - 1));
  $("progressCancel").addEventListener("click", () => {
    $("progressCancel").disabled = true;
    $("progressStep").textContent = "Cancelling…";
    window.cancelExport();
  });

  function showProgress(e) {
    const overlay = $("progressOverlay");
    if (overlay.classList.contains("hidden")) {
      overlay.classList.remove("hidden");
      $("progressCancel").disabled = false;
    }
    const total = e.total || 1;
    $("progressTitle").textContent = "Exporting " + plural(total, "session", "sessions");
    const stepNames = { photos: "reading the photos", "photos-save": "saving the photos", lenticular: "interlacing the lenticular print", "lenticular-save": "saving the lenticular print", done: "done" };
    const step = stepNames[e.step] || (/^(MP4|MOV|GIF|WEBP|AVIF)$/.test(e.step) ? "making the " + e.step : "converting to " + String(e.step).toUpperCase());
    $("progressStep").textContent = sessionLabel(e.session).date + " · " + step;
    const pct = Math.round(((e.index + Math.min(1, e.fraction || 0)) / total) * 100);
    $("progressBar").style.width = pct + "%";
    $("progressSession").textContent = "Session " + (e.index + 1) + " of " + total;
    $("progressPercent").textContent = pct + "%";
  }

  function confirmExit(count) {
    // Salvando: continuar e fechar no fim, ou parar e fechar
    if (!$("progressOverlay").classList.contains("hidden")) {
      dialog("Export in progress",
        "Stillpoint is exporting your sessions. You can close when it finishes, or stop now: the sessions that were not exported yet stay in the app for next time.", [
        { label: "Stop and close", danger: true, onClick: () => { exp.closeWhenDone = "stop"; window.cancelExport(); } },
        { label: "Close when done", primary: true, onClick: () => { exp.closeWhenDone = "wait"; toast("Stillpoint will close when the export finishes"); } },
      ]);
      return;
    }
    // Janela de salvar aberta: voltar para ela ou apagar e fechar
    const exportOpen = !$("exportOverlay").classList.contains("hidden");
    if (exportOpen) {
      $("exportOverlay").classList.add("hidden");
      stopPreview();
      const back = () => { $("exportOverlay").classList.remove("hidden"); renderExportSettings(); };
      dialog("Export your sessions before closing?",
        plural(count, "session is", "sessions are") + " not exported yet. If you close without exporting, the photos are deleted.", [
        { label: "Delete and close", danger: true, onClick: () => window.exitApp(true) },
        { label: "Continue exporting", primary: true, onClick: back },
      ]);
      return;
    }
    dialog(
      "Export your sessions before closing?",
      plural(count, "session is", "sessions are") + " not exported yet. If you close without exporting, the photos are deleted.",
      [
        { label: "Cancel" },
        { label: "Delete and close", danger: true, onClick: () => window.exitApp(true) },
        { label: "Export and close", primary: true, onClick: () => startSave(true) },
      ]
    );
  }

  function offerRecovery(count) {
    dialog(
      "Sessions from last time",
      "The app closed before " + plural(count, "session was", "sessions were") + " exported. The photos are safe and shown in Sessions.",
      [
        { label: "Delete", link: true, onClick: () => dialog("Delete the kept sessions?", "Their photos will be deleted permanently.", [
          { label: "Cancel" },
          { label: "Delete", danger: true, onClick: () => window.deleteAllSessions() },
        ]) },
        { label: "Later" },
        { label: "Export", primary: true, onClick: () => startSave(false) },
      ]
    );
  }

  // =================== Avisos do programa ===================
  // Enquanto as fotos do "Reorder by photo" são tiradas, os avisos de disparo
  // vão para essa janela, não para a atividade nem para a contagem.
  const orderCapture = () => (order.open && order.capturing) || csTest.capturing;
  // Foto de uma câmera só pedida pela janela Guided aim (Fire again de lá): nada disto aparece na janela principal
  // (o clarão, a linha de andamento, "Bullet time complete"); o clarão vai para a janela Guided aim
  const oneShot = () => !!al.firingOne;
  const captureGallery = () => (csTest.capturing ? csGallery : orderGallery);

  const handlers = {
    // Etapa 20: fotos que entraram no Lightroom Classic (ou saíram com "Done editing")
    adobeEditing(e) { setAdobeEditing(e.sessions); },
    busy(e) {
      busy = e.busy;
      busyAction = e.busy ? e.action : "";
      if (e.busy && e.action === "shoot") { shootCancelling = false; shootCancelled = false; ui.progress.classList.remove("warn"); lastShootAt = Date.now(); }
      activity.busyText = "";
      renderActivity();
      if (busy) {
        const labels = { restart: "Restarting connections", shoot: "Shooting", identify: "Identifying", reorder: "Saving order", orderPhotos: "Taking photos" };
        setStatus(labels[e.action] || "Working", "busy");
        if (e.action === "restart") log("Camera connections restarted");
      } else {
        if (csTest.capturing) {
          // Teste do Camera settings terminou sem fotos (ex.: uma câmera ainda conectando)
          csTest.capturing = false;
          const wasCancelled = csTest.cancelling;
          csTest.cancelling = false;
          $("camSettingsOverlay").querySelector(".cs-sheet").classList.remove("capturing");
          csGallery.setHead(wasCancelled ? "Test shot cancelled" : "No photos", "");
          csGallery.message(wasCancelled ? "Cancelled. Nothing was kept." : "The photos could not be taken. Try again when all cameras are ready.");
          if (wasCancelled) window.discardOrderPhotos();
          alGotPhotos(null);
        } else if (orderCapture()) {
          // O pedido terminou sem fotos (ex.: uma câmera ainda conectando)
          order.capturing = false;
          orderGallery.setHead("No photos", "");
          orderGallery.message("The photos could not be taken. Try again when all cameras are ready.");
          updateOrderButtons();
        }
        readyStatus();
      }
      updateButtons();
    },

    cameras(e) {
      e.cameras.forEach((cam) => {
        const before = cameras.find((c) => c.name === cam.name);
        if (before && before.connected && !cam.connected) log(cameraLabel(cam.name, cam.model) + " turned off or disconnected. Turn it on to reconnect.", "warn");
      });
      cameras = e.cameras;
      // Câmera que só o USB mostra há mais de 1 minuto: o SDK não a encontrou. Não
      // bloqueia o disparo; deixa de aparecer como "conectando" e pede para religá-la.
      cameras.forEach((c) => {
        if (c.starting && c.seconds >= SLOW_CONNECT_SECONDS) c.state = "stuck";
      });
      renderCameras();
      readyStatus();
      rigCamerasChanged();
      alCamerasChanged();
      refreshSessionTitles();

      renderActivity();
    },

    closing() {
      setStatus("Closing", "busy");
      activity.closing = true;
      busy = true;
      updateButtons();
    },
    waitConnecting() {
      toast("A camera is still connecting. Try again when it is ready.");
    },

    sdkFailed() {
      setStatus("Canon SDK error", "error");
      log("The Canon SDK could not start.", "error");
    },

    // Conexão
    connecting(e) { log("Connecting " + cameraLabel(e.camera, e.model)); },
    connected(e) {
      log(cameraLabel(e.camera, e.model) + " connected", "ok");
      if (!e.compatible) log(e.model + " is not on Canon's compatibility list.", "warn", "It may not work correctly.");
    },
    connectFailed(e) {
      log(cameraLabel(e.camera, e.model) + " did not connect. Trying again automatically.", "warn", e.hint);
    },

    // Sequência
    sessionStarted(e) {
      if (orderCapture() || oneShot()) return;
      if (e.total > 1) log("Session " + e.index + " of " + e.total);
      ui.progress.textContent = e.total > 1 ? "Session " + e.index + " of " + e.total : "Shooting";
      activity.busyText = e.total > 1 ? "Shooting session " + e.index + " of " + e.total : "Shooting";
    },
    sessionFolderFailed() { log("Could not create the folder for the session.", "error"); },
    countdownStarted() {
      if (orderCapture() || oneShot()) return;
      $("countdownCancel").disabled = shootCancelling;
      ui.countdownOverlay.classList.remove("hidden");
    },
    countdownTick(e) {
      if (orderCapture() || oneShot()) return;
      ui.countdownOverlay.classList.remove("hidden");
      ui.countdownNumber.textContent = e.seconds;
    },
    trigger() {
      ui.countdownOverlay.classList.add("hidden");
      if (oneShot()) { ga.flashN = (ga.flashN || 0) + 1; gaPush(); return; }
      if (orderCapture()) return;
      // Clarão rápido no lugar de texto
      ui.flash.classList.remove("hidden");
      ui.flash.style.animation = "none";
      void ui.flash.offsetWidth;
      ui.flash.style.animation = "";
      setTimeout(() => ui.flash.classList.add("hidden"), 500);
    },
    // Disparo do plano recusado pela câmera: anota (resumo no fim) e mostra na linha de andamento
    shotFired(e) {
      if (e.ok || orderCapture() || oneShot()) return;
      const shot = shootPlan && shootPlan.shots[e.index - 1];
      const gap = shot ? repeatGap(shootPlan.shots, shot) : Infinity;
      shootMissing.push({ camera: e.camera, index: e.index, gap });
      ui.progress.textContent = "Shot " + e.index + " of " + e.total + " · " + cameraLabel(e.camera) + " refused";
      ui.progress.classList.add("warn");
    },
    shotFailed(e) {
      // As explicações do núcleo vêm em minúsculas ("no memory card"): vira frase
      const hint = e.hint ? e.hint.charAt(0).toUpperCase() + e.hint.slice(1) + "." : "";
      // Com plano, o resumo no fim da sessão explica tudo numa linha só
      if (!shootPlan || timing.mode === "all") log(cameraLabel(e.camera) + " did not take the photo.", "warn", hint);
    },
    waitingDownloads() {
      activity.busyText = "Receiving photos";
      if (oneShot()) return;
      if (orderCapture()) { csWaitSet("Receiving photos", 0, 0); return captureGallery().message("Receiving photos"); }
      ui.progress.textContent = "Receiving photos";
    },
    downloadProgress(e) {
      const text = "Receiving photos, " + e.done + " of " + e.total;
      activity.busyText = text;
      if (oneShot()) return;
      if (orderCapture()) { csWaitSet("Receiving photos", e.done, e.total); return captureGallery().message(text); }
      ui.progress.textContent = text;
    },
    downloadTimeout(e) {
      const lost = e.lost.length ? "Lost connection: " + e.lost.map((n) => cameraLabel(n)).join(", ") + "." : "";
      log("Some photos did not arrive in time.", "error",
        lost || "No camera was disconnected, and nothing arrived for the whole Download wait. Try a longer Download wait (Settings › Advanced).");
      // Faixa âmbar com o caminho até o ajuste (decisão do dono, 2026-11-25): sem câmera caída, o
      // que resolve é aumentar o Download wait; com câmera caída, o aviso diz qual foi
      toast(lost ? "Some photos did not arrive in time. " + lost : "Some photos did not arrive in time. Nothing arrived for " + intValue(ui.downloadWait, 1, 10) + " sec.",
        12000, { warn: true, silent: true });
      if (lost) return;
      const close = ui.toast.querySelector(".toast-close");
      const b = el("button", "btn btn-link btn-small toast-action", "Change Download wait");
      b.type = "button";
      b.id = "toastWaitBtn";
      b.addEventListener("click", () => {
        hideToast();
        openSettings("advanced");
        ui.downloadWait.focus();
        ui.downloadWait.select();
      });
      close.before(b);
    },
    sessionInterrupted() { if (!orderCapture() && !oneShot()) log("The session stopped before the end.", "error"); },
    sessionCompleted() {},
    sequenceCancelled() {
      ui.countdownOverlay.classList.add("hidden");
      if (orderCapture() || oneShot()) return;
      shootCancelled = true;
      log("Bullet time cancelled", "warn", "Photos that already arrived stay in the session.");
      ui.progress.textContent = "Cancelled.";
    },
    sequenceFinished(e) {
      if (orderCapture() || oneShot()) return;
      lastShootAt = Date.now();
      if (shootCancelled) return;  // já avisado em sequenceCancelled
      ui.progress.classList.remove("warn");
      if (e.completed && shootMissing.length) {
        // Resumo das fotos recusadas: uma linha só, com a causa e o que fazer
        const items = shootMissing.map((m) => cameraLabel(m.camera) + " (shot " + m.index + ")").join(", ");
        const tooSoon = shootMissing.filter((m) => m.gap < CAMERA_REPEAT_MS);
        const why = tooSoon.length === shootMissing.length && tooSoon.length
          ? " — asked " + fmtS(Math.min(...tooSoon.map((m) => m.gap))) + (tooSoon.length > 1 ? " or less" : "") + " after their previous shot."
          : tooSoon.length ? " — some asked too soon after their previous shot; the camera was busy." : " — the camera was busy.";
        const text = "Done with " + plural(shootMissing.length, "photo", "photos") + " missing: " + items + why;
        const hint = tooSoon.length ? "Give each camera at least " + fmtS(CAMERA_REPEAT_MS) + " between its own shots in Timing." : "Check the camera and try again.";
        log(text, "warn", hint);
        ui.progress.textContent = text;
        ui.progress.classList.add("warn");
      } else if (e.completed) {
        log("Bullet time complete", "ok");
        ui.progress.textContent = "Done. The new session is shown above.";
      } else {
        log("Bullet time stopped before the end.", "error");
        ui.progress.textContent = "";
      }
    },

    deleteFailed(e) {
      toast(e.error, 8000);
      log("The photo could not be deleted.", "error", e.error);
    },
    reorderFailed(e) {
      toast(e.error, 8000);
      log("The photo order could not be changed.", "error", e.error);
    },

    // Reordenar por foto
    // Modo debug: Test shot simples guardado
    debugSaved(e) {
      log("Debug data saved", "ok", e.folder);
      toast("Debug data saved");
    },
    // Test shot com "Match automatically"
    autoMatchProgress(e) {
      csGallery.setHead("Test shot · matching", "Photo " + e.shot + " of up to " + e.shots + " · " + e.stage);
      csGallery.message(e.stage);
      csMatchProgress(e);
    },
    // Cartão cinza: depois da primeira foto, conferir onde está o cartão
    grayCardPick(e) {
      if ($("camSettingsOverlay").classList.contains("hidden")) { window.cancelTest(); return; }  // janela fechada: ninguém para conferir
      csCardShow(e.sessions, e.regions || []);
    },
    // Cartela de cores
    chartPick(e) {
      if ($("camSettingsOverlay").classList.contains("hidden")) { window.cancelTest(); return; }
      csChartShow(e.sessions, e.quads || []);
    },
    chartProgress(e) {
      csGallery.setHead("Chart calibration", "Photo " + e.shot + " of " + e.shots + " · " + e.stage);
      csGallery.message(e.stage);
    },
    chartResult(e) {
      csCardHide();
      const notes = e.notes || [];
      if (e.cancelled) {
        toast("Chart calibration cancelled. The cameras are back to how they were.");
        log("Chart calibration cancelled; camera settings restored", "warn");
        csMatchReturn();
        return;
      }
      const actions = [{ label: "OK", primary: true, onClick: csMatchReturn }];
      if (e.debugFolder) actions.unshift({ label: "Open debug folder", link: true, onClick: () => window.openDebugFolder() });
      if (!e.ok) {
        dialog("Chart calibration did not finish", [e.error || "Try again."].concat(notes).join("\n\n"), actions);
        log("Chart calibration did not finish", "warn", e.error);
        return;
      }
      const parts = [(e.models || []).join("\n\n"),
        "Saved. From now on, Match automatically gives each model these Contrast, Saturation and Color tone differences. Differences under half a step are not changed. All camera settings are back to how they were."];
      if (notes.length) parts.push(notes.join("\n"));
      dialog("Cameras calibrated", parts.join("\n\n"), actions);
      log("Chart calibration saved", "ok");
    },
    autoMatchResult(e) {
      csCardHide();
      const notes = e.notes || [];
      if (e.cancelled) {
        toast("Test shot cancelled. The cameras are back to how they were.");
        log("Match automatically cancelled; camera settings restored", "warn");
        csMatchClose();
        return;
      }
      if (e.review) { csMatchReview(e); return; }
      if (!e.matched) {
        if (!e.ok) toast(e.error || "The photos could not be taken.", 8000);
        if (notes.length) dialog("Not matched automatically", notes.join("\n"), [{ label: "OK", primary: true }]);
        return;
      }
      const changes = e.changes || [];
      const blocks = changes.map((c) => c.camera + "\n" + c.items.map(([what, from, to]) => "   " + what + ":  " + from + "  →  " + to).join("\n"));
      const parts = [];
      if (!e.ok) parts.push(e.error || "Try again.");
      parts.push(blocks.length ? blocks.join("\n\n") : (e.ok ? "The cameras already look alike. Nothing was changed." : "Nothing was changed."));
      if (notes.length) parts.push(notes.join("\n"));
      if (e.ok) parts.push("The photos show the result. Use ← → to compare.");
      const title = !e.ok ? "Matching did not finish" : blocks.length ? "Cameras matched" : "Nothing to change";
      const actions = [{ label: "OK", primary: true }];
      if (e.debugFolder) actions.unshift({ label: "Open debug folder", link: true, onClick: () => window.openDebugFolder() });
      dialog(title, parts.join("\n\n"), actions);
      // Desfazer: as câmeras voltam ao que eram antes do Match; Refazer: ao resultado do Match
      if (blocks.length && csTest.before) {
        const before = csTest.before;
        let after = null;
        recordAction({ label: "Match automatically (" + plural(blocks.length, "camera", "cameras") + ")", camera: true,
          undo: () => { after = csSnapshot(); return csRestore(before); },
          redo: () => (after ? csRestore(after) : false) });
      }
      csTest.before = null;
      if (e.debugFolder) log("Debug data saved", "tech", e.debugFolder);
      log("Match automatically: " + (blocks.length ? plural(blocks.length, "camera", "cameras") + " changed" : "no change"), e.ok ? "ok" : "warn");
    },
    orderPhotoOne(e) { alGotOne(e); },
    orderPhotos(e) {
      csCardHide();
      if (csTest.capturing && csTest.cancelling) return;  // cancelado: as fotos não são mostradas
      csTest.sessions = e.sessions || [];
      if (csTest.capturing) { showCsTest(e.sessions); alCheck(e.sessions); alGotPhotos(e.sessions); }
      else if (order.open) showOrderPhotos(e.sessions);
    },

    // Atualização
    updateProgress(e) {
      if (upd.state !== "downloading") return;
      const total = e.total || (upd.release.asset && upd.release.asset.size) || 0;
      const pct = total ? Math.min(100, Math.round((e.done * 100) / total)) : 0;
      updEl.bar.style.width = pct + "%";
      updEl.bytes.textContent = mb(e.done) + " of " + mb(total) + " MB";
      updEl.percent.textContent = pct + "%";
    },
    updateReady() {
      upd.state = "installing";
      renderUpdate();
      Promise.resolve(window.installUpdate()).then((res) => {
        if (res && res.ok) return;
        upd.state = "failed";
        upd.error = (res && res.error) || "The update could not be installed.";
        renderUpdate();
      });
    },
    updateFailed(e) {
      upd.state = e.cancelled ? restingState() : "failed";
      upd.error = e.cancelled ? "" : e.error;
      if (!e.cancelled) log("The update did not finish.", "error", e.error);
      renderUpdate();
    },

    // Fotos guardadas
    sessions(e) { setSessions(e.sessions); if (e.project) setProject(e.project); },
    // Lixeira: número de itens e espaço (botão ao lado do projeto); com a janela aberta, relê a lista
    trash(e) { setTrashInfo(e); },  // sessões antes: a janela Project desenha a partir delas
    // Som do disparo (botão da barra de cima e das janelas Live): um ajuste só, do app
    soundChanged(e) { sound = { sound: !!e.sound, sounds: !!e.sounds }; renderSoundBtn(); },
    saving() { activity.saving = true; renderActivity(); },
    exportProgress(e) { showProgress(e); },
    exportFolderError(e) { toast(e.error, 8000, { warn: true }); },
    pitchTestDone(e) {
      if (e.ok) { toast("Pitch test saved: " + e.file.split(/[\\/]/).pop()); log("Pitch test saved", "ok", e.file); }
      else { toast(e.error || "Could not make the pitch test.", 8000, { warn: true }); log("Pitch test failed", "warn", e.error); }
    },
    saveCancelled() {
      if (exp.waiting) exp.waiting = false;  // a janela continua aberta como estava
      else toast("Export cancelled");
    },
    exportConflict(e) {
      const labels = e.names.map((n) => sessionLabel(n).date);
      const one = e.names.length === 1;
      dialog(one ? "This session was already exported here" : "Some sessions were already exported here",
        "The folder " + e.folder + " already has " + (one ? "a folder" : "folders") + " for " + labels.join(", ") + ". " +
        "Keep both exports to a new folder with (2) in the name. Replace deletes everything inside the existing " +
        (one ? "folder" : "folders") + " and keeps only this new export.", [
        { label: "Cancel", onClick: () => window.resolveExportConflict("cancel") },
        { label: "Keep both", onClick: () => window.resolveExportConflict("both") },
        { label: "Replace", danger: true, onClick: () => window.resolveExportConflict("replace") },
      ]);
    },
    saved(e) {
      activity.saving = false;
      $("progressOverlay").classList.add("hidden");
      // Salvo: a janela de salvar fecha. Com erro, continua aberta com o que faltou
      exp.waiting = false;
      if (!e.error) closeExport();
      const saved = (e.sessions || []).filter((name) => sessions.some((s) => s.name === name));
      if (exp.closeWhenDone) {
        // Fechando o app: as salvas saem do app sem perguntar (já estão na pasta escolhida)
        const how = exp.closeWhenDone;
        exp.closeWhenDone = "";
        saved.forEach((name) => window.deleteSession(name));
        const left = sessions.length - saved.length;
        if (how === "stop" || !e.error)
          setTimeout(() => { if (how === "stop" || !left) window.exitApp(false); else confirmExit(left); }, 500);
        saved.length = 0;
      }
      if (e.error) {
        toast(e.error, 8000);
        log(e.error, "error");
      } else {
        const text = "Exported " + plural(e.count, "session", "sessions") + " to " + e.folder;
        toast(text);
        log(text, "ok");
      }
      // Salvas (sem fechar o app): descartar do app ou manter
      if (saved.length) {
        const one = saved.length === 1;
        dialog(one ? "Discard the exported session?" : "Discard the " + saved.length + " exported sessions?",
          (one ? "The session was exported to " : "The sessions were exported to ") + e.folder + ". Discard " + (one ? "it" : "them") +
          " from Stillpoint now, or keep " + (one ? "it" : "them") + " in the app until you close it. The exported copies are not touched.", [
          { label: "Keep until I close" },
          { label: "Discard from app", primary: true, onClick: () => {
            saved.forEach((name) => window.deleteSession(name));
            log("Discarded " + plural(saved.length, "exported session", "exported sessions") + " from the app", "tech");
          } },
        ]);
      }
    },
    confirmExit(e) { confirmExit(e.unsavedSessions); },

    log(e) {
      const text = plainText(e.text);
      if (text) log(text, "tech");
    },
    // Item escolhido no menu do Mac (barra de cima)
    menu(e) { menuAction(e.item); },

    // Uso do computador (rodapé do Activity): resposta do systemStats()
    stats(e) { renderStats(e); },
    // Configurações das câmeras (lidas quando as câmeras mudam ou depois de uma mudança)
    cameraSettings(e) {
      const next = e.cameras || [];
      const same = JSON.stringify(next) === JSON.stringify(camSettings);
      camSettings = next;
      if (same) return;  // releitura sem mudança: nada a redesenhar
      renderCameras();
      if (!$("camSettingsOverlay").classList.contains("hidden")) csRender();
    },
    // O estado do rig do Project (rigCheck no app)
    rigBusy() { rigCheckSoon(2500); },
    rigAsk(e) { rigAsk(e); },
    rigNotice(e) {
      // Até três câmeras, uma a uma; mais que isso, a contagem e as três primeiras (com um rig grande desligado a
      // lista inteira cobria a tela: teste do dono com câmeras reais, 2026-11-23)
      const some = (list, one, many) => (!list.length ? [] : list.length <= 3 ? list.map((c) => c.name + one)
        : [list.length + many + " (" + list.slice(0, 3).map((c) => c.name).join(", ") + " and " + (list.length - 3) + " more)"]);
      const parts = some(e.missing || [], " not connected", " cameras not connected").concat(some(e.fresh || [], " is new", " new cameras"));
      const text = "The rig is not the one of this project · " + parts.join(" · ");
      // (a linha da Activity vem antes do aviso: o aviso também registra, a não ser que a mesma linha acabe de entrar;
      // na ordem contrária saíam duas linhas, uma delas em vermelho; teste do dono, 2026-11-24)
      log(text, "warn");
      // Com o Align cameras aberto, a própria janela mostra quem caiu (faixa no alto): sem o aviso em cima do rodapé
      // dela; a linha continua indo para a Activity (forma T2)
      if (!al.open) toast(text, 9000, { warn: true });
    },
    rigAnswered(e) {
      const ask = rigAsks[e.id];
      if (e.mode === "revert" || e.mode === "reapply") {  // (o ⌘Z e o ⇧⌘Z do Apply: o aviso de Undo / Redo já disse)
        log((e.mode === "revert" ? "Cameras back to how they were before the project settings" : "Project settings applied again") + " (" + plural(e.cameras, "camera", "cameras") + ")" + (e.failed ? ". Not accepted: " + e.error : ""), e.failed ? "warn" : undefined);
        return;
      }
      if (!e.applied) {
        log("Cameras kept as they are; the project keeps its settings.");
        // ⌘Z do Keep: o aviso volta para a pessoa escolher de novo (decisão do dono, 2026-11-11)
        if (ask) recordAction({ label: "Keep the cameras as they are", undo: () => { window.rigAnswer("reask", String(e.id)); rigAsk(ask); return false; }, redo: () => false });
        return;
      }
      const text = "Project settings applied to " + plural(e.cameras, "camera", "cameras");
      if (e.failed) { toast(text + " · " + plural(e.failed, "setting", "settings") + " not accepted", 9000, { warn: true }); log(text + ". Not accepted: " + e.error, "warn"); }
      else { toast(text); log(text); }
      // ⌘Z do Apply: as câmeras voltam ao que tinham (o Project não muda); ⇧⌘Z aplica de novo
      if (e.cameras) recordAction({ label: "Apply the project settings (" + plural(e.cameras, "camera", "cameras") + ")", camera: true,
        undo: () => window.rigAnswer("revert", String(e.id)), redo: () => window.rigAnswer("reapply", String(e.id)) });
    },
    cameraSettingResult(e) {
      const keys = e.key === "kelvin" || e.key === "wb" ? ["wb", "kelvin"] : [e.key];
      [...csPending].forEach((p) => {
        const [cam, key] = p.split("|");
        if (keys.includes(key) && (e.camera === "*" || cam === e.camera || cam === "*")) csPending.delete(p);
      });
      if (!e.ok) {
        toast(e.error || "A camera did not accept the change.", 8000);
        log("A camera setting was not changed.", "warn", e.error);
      }
      if (!$("camSettingsOverlay").classList.contains("hidden")) csRender();
    },
  };

  // Guided aim: os quadros da imagem ao vivo e a janela aberta/fechada
  handlers.aimFrame = (event) => gaFrame(event);
  handlers.aimLiveResult = (event) => gaLiveResult(event);
  handlers.alignProgress = (event) => alProgress(event);
  handlers.aimWindow = (event) => gaWindow(!!event.open);
  // =================== Rig profiles (ideia e decisões do dono, 2026-11-28; ver src/gui/rig_profile.h) ===================
  // Uma configuração com nome, guardada fora dos Projects: ordem das câmeras, configurações das câmeras e alinhamento,
  // cada parte guardada, sobrescrita ou retirada em separado. É uma cópia: o que muda no Project depois aparece como
  // "changed". Seletor no cabeçalho de Cameras; menu em duas colunas (variação C): os perfis à esquerda, as partes do
  // perfil em uso à direita.
  const rigProf = { data: null, timer: 0 };
  const RIG_PARTS = { order: "Camera order", settings: "Camera settings", alignment: "Alignment" };
  function rigProfShow() {
    const d = rigProf.data, b = $("rigProfileBtn");
    const open = !!(d && d.hasProject);
    b.disabled = !open;
    b.classList.toggle("on", open && !!d.current);
    $("rigProfileName").textContent = open && d.current ? d.current : "No rig profile";
    const changed = open && d.current && d.parts.some((p) => p.status === "changed");
    $("rigProfileState").textContent = changed ? "changed" : "";
    b.dataset.itip = open ? "" : "Open a project to use rig profiles.";
    if (!b.dataset.itip) delete b.dataset.itip;
  }
  function rigProfCall(...args) {
    if (typeof window.rigProfile !== "function") return Promise.resolve(null);
    return Promise.resolve(window.rigProfile(...args)).then((d) => {
      if (d) {
        rigProf.data = d; rigProfShow();
        if (d.error) toast(d.error, 0, { warn: true });
        if (openMenu && openMenu.classList.contains("rig-profile-menu")) rigProfMenu();
      }
      return d;
    }).catch(() => null);
  }
  function rigProfRefreshSoon(ms) {
    clearTimeout(rigProf.timer);
    rigProf.timer = setTimeout(() => rigProfCall("list"), ms === undefined ? 400 : ms);
  }
  // Depois de o Project receber outro rig (perfil carregado, ou o ⌘Z disso): o alinhamento da página e as câmeras
  const rigProfApplied = () => { alLoadSaved(); if (typeof window.rigCheck === "function") window.rigCheck(); };
  const rigProfBlob = (op, name) => rigProfCall(op, name || "").then((d) => (d && d.blob) || "");
  // Carregar pede confirmação (decisão do dono, 2026-11-28) e entra no ⌘Z: desfazer devolve ao Project, e às câmeras,
  // a ordem, as configurações e o alinhamento de antes
  function rigProfLoad(name) {
    dialog('Load rig profile "' + name + '"?',
      "The cameras that are in this profile get its camera order and camera settings, and this project gets its alignment. The cameras that are not in it stay as they are.",
      [{ label: "Cancel" }, { label: "Load profile", primary: true, onClick: () => {
        const before = rigProf.data ? rigProf.data.current : "";
        rigProfBlob("snapshot").then((snap) => rigProfCall("load", name).then((d) => {
          if (!d || d.error) return;
          log('Rig profile "' + name + '" loaded', "tech");
          rigProfApplied();
          recordAction({ label: 'Load rig profile "' + name + '"', camera: true,
            undo: () => rigProfCall("restore", snap, before).then(rigProfApplied),
            redo: () => rigProfCall("load", name).then(rigProfApplied) });
        }));
      } }]);
  }
  const rigProfNameProblem = (v) => (!v ? "Type a name." : v[0] === "." ? "The name cannot start with a dot." : /[\\/:*?"<>|]/.test(v) ? 'The name cannot have / \\ : * ? " < > |' : "");
  // Perfil novo: o nome e, depois, de onde ele parte (decisão do dono, 2026-11-28): do que o Project tem agora, ou vazio
  function rigProfNew() {
    promptDialog("New rig profile", "A rig profile keeps the camera order, the camera settings and the alignment under a name, to use in any project.", "", "Next",
      rigProfNameProblem,
      (v) => {
        const make = (mode) => {
          const before = rigProf.data ? rigProf.data.current : "";
          rigProfCall("new", v, mode).then((d) => {
            if (!d || d.error) return;
            log('Rig profile "' + v + '" created', "tech");
            rigProfBlob("export", v).then((blob) => recordAction({ label: 'New rig profile "' + v + '"',
              undo: () => rigProfCall("delete", v).then(() => rigProfCall("use", before)),
              redo: () => rigProfCall("import", v, blob).then(() => rigProfCall("use", v)) }));
          });
        };
        dialog('Start "' + v + '" from…', "Use current settings: the profile starts with the camera order, the camera settings and the alignment this project has now. Blank profile: it starts empty and you save each part when you want.",
          [{ label: "Cancel" }, { label: "Blank profile", onClick: () => make("blank") }, { label: "Use current settings", primary: true, onClick: () => make("current") }]);
      });
  }
  function rigProfRename() {
    const d = rigProf.data;
    if (!d || !d.current) return;
    const from = d.current;
    promptDialog("Rename rig profile", "", from, "Rename", rigProfNameProblem,
      (v) => {
        if (v === from) return;
        rigProfCall("rename", v).then((r) => {
          if (!r || r.error) return;
          recordAction({ label: 'Rename rig profile "' + from + '" → "' + v + '"', undo: () => rigProfCall("rename", from), redo: () => rigProfCall("rename", v) });
        });
      });
  }
  function rigProfDelete() {
    const d = rigProf.data;
    if (!d || !d.current) return;
    const name = d.current;
    dialog('Delete rig profile "' + name + '"?', "The profile is deleted for every project. The cameras and this project stay as they are.",
      [{ label: "Cancel" }, { label: "Delete profile", danger: true, onClick: () => rigProfBlob("export", name).then((blob) => rigProfCall("delete", name).then((r) => {
        if (!r || r.error) return;
        recordAction({ label: 'Delete rig profile "' + name + '"',
          undo: () => rigProfCall("import", name, blob).then(() => rigProfCall("use", name)),
          redo: () => rigProfCall("delete", name) });
      })) }]);
  }
  // Guardar, sobrescrever ou retirar uma parte do perfil em uso (entra no ⌘Z: o perfil volta a ser o de antes)
  function rigProfPart(op, key) {
    const d = rigProf.data;
    if (!d || !d.current) return;
    const name = d.current;
    rigProfBlob("export", name).then((before) => rigProfCall(op, key).then((r) => {
      if (!r || r.error) return;
      rigProfBlob("export", name).then((after) => recordAction({
        label: (op === "remove" ? "Remove " : "Save ") + RIG_PARTS[key] + ' · rig profile "' + name + '"',
        undo: () => rigProfCall("import", name, before), redo: () => rigProfCall("import", name, after) }));
    }));
  }
  // O menu: aberto, é refeito no lugar a cada mudança (não fecha ao sobrescrever, retirar, trocar de perfil ou renomear:
  // retorno do dono, 2026-11-28); fecha com um clique fora dele, que não seja numa caixa de aviso por cima
  function rigProfMenu() {
    const d = rigProf.data, b = $("rigProfileBtn");
    const isOpen = openMenu && openMenu.classList.contains("rig-profile-menu");
    if (!d || !d.hasProject) { if (isOpen) closeMenu(); return; }
    if (!isOpen) closeMenu();
    const m = isOpen ? openMenu : el("div", "app-menu project-menu rig-profile-menu");
    m.innerHTML = "";
    m.setAttribute("role", "menu");
    // À esquerda: os perfis (um clique carrega, depois da confirmação) e o perfil novo
    const left = el("div", "rig-prof-left");
    left.appendChild(el("span", "project-menu-label", "Profiles"));
    if (!d.profiles.length) left.appendChild(el("p", "rig-prof-empty", "No profiles yet."));
    d.profiles.forEach((p) => {
      const it = el("button", "rig-prof-item" + (p.inUse ? " on" : ""));
      it.setAttribute("role", "menuitem");
      it.append(el("b", "", p.name), el("span", "", plural(p.cameras, "camera", "cameras") + (p.inUse ? " · in use" : "")));
      it.addEventListener("click", () => { if (!p.inUse) rigProfLoad(p.name); });
      left.appendChild(it);
    });
    const add = el("button", "rig-prof-new", "+ New profile…");
    add.setAttribute("role", "menuitem");
    add.addEventListener("click", rigProfNew);
    left.appendChild(add);
    // À direita: as partes do perfil em uso
    const right = el("div", "rig-prof-right");
    right.appendChild(el("span", "project-menu-label", d.current ? 'In "' + d.current + '"' : "No profile in use"));
    if (!d.current) right.appendChild(el("p", "rig-prof-empty", "Choose a profile on the left to load it, or make a new one."));
    else {
      d.parts.forEach((p) => {
        const row = el("div", "rig-prof-part " + p.status);
        const text = el("div", "rig-prof-part-text");
        text.append(el("b", "", RIG_PARTS[p.key]), el("span", "", p.status === "none" ? "not in this profile" : (p.status === "changed" ? "changed since " : "saved ") + p.savedAt));
        const acts = el("div", "rig-prof-part-acts");
        const act = (label, op, cls) => { const x = el("button", "rig-prof-act" + (cls ? " " + cls : ""), label); x.addEventListener("click", () => rigProfPart(op, p.key)); return x; };
        if (p.status === "none") { const sv = act("Save", "save"); sv.disabled = !p.exists; acts.appendChild(sv); }
        else acts.append(act("Overwrite", "save", p.status === "changed" ? "changed" : ""), act("Remove", "remove"));
        row.append(text, acts);
        right.appendChild(row);
      });
      right.appendChild(document.createElement("hr"));
      // (Rename e Delete lado a lado: retorno do dono)
      const foot = el("div", "rig-prof-foot");
      const ren = el("button", "", "Rename profile…"); ren.setAttribute("role", "menuitem"); ren.addEventListener("click", rigProfRename);
      const del = el("button", "danger", "Delete profile…"); del.setAttribute("role", "menuitem"); del.addEventListener("click", rigProfDelete);
      foot.append(ren, del);
      right.appendChild(foot);
    }
    m.append(left, right);
    if (!isOpen) document.body.appendChild(m);
    // Abre para cima do seletor (o painel Cameras fica embaixo na janela), sem sair da tela
    const r = b.getBoundingClientRect();
    m.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - m.offsetWidth - 12))) + "px";
    m.style.top = Math.round(r.top - m.offsetHeight - 6 >= 8 ? r.top - m.offsetHeight - 6 : r.bottom + 6) + "px";
    if (isOpen) return;
    m.anchor = b;
    openMenu = m;
    b.setAttribute("aria-expanded", "true");
    setTimeout(() => {
      const away = (e) => {
        if (openMenu !== m) { document.removeEventListener("pointerdown", away, true); b.setAttribute("aria-expanded", "false"); return; }
        if (m.contains(e.target) || (e.target.closest && e.target.closest("#dialogOverlay, #promptOverlay, #toast"))) return;
        closeMenu(); b.setAttribute("aria-expanded", "false");
        document.removeEventListener("pointerdown", away, true);
      };
      document.addEventListener("pointerdown", away, true);
    }, 0);
  }
  $("rigProfileBtn").addEventListener("click", (e) => {
    e.stopPropagation();
    if (openMenu && openMenu.classList.contains("rig-profile-menu")) { closeMenu(); return; }
    rigProfCall("list").then(rigProfMenu);
  });
  handlers.rigProfileLoaded = (e) => {
    const some = (list, one, many) => (!list.length ? [] : list.length <= 3 ? list.map((c) => c.name + one)
      : [list.length + many + " (" + list.slice(0, 3).map((c) => c.name).join(", ") + " and " + (list.length - 3) + " more)"]);
    const others = some(e.missing || [], " not connected", " cameras of the profile not connected").concat(some(e.fresh || [], " is not in the profile", " cameras not in the profile"));
    const text = "Rig profile loaded" + (e.cameras ? " · settings applied to " + plural(e.cameras, "camera", "cameras") : "") + (others.length ? " · " + others.join(" · ") : "");
    log(text, others.length || e.failed ? "warn" : "ok", e.error || "");
    toast(e.failed ? text + " · " + plural(e.failed, "setting", "settings") + " not accepted" : text, others.length || e.failed ? 9000 : 4000, others.length || e.failed ? { warn: true } : undefined);
    rigProfRefreshSoon(0);
  };
  // O que pode mudar o estado das partes: câmeras, configurações, ordem, alinhamento, projeto
  const RIG_PROF_EVENTS = { rigProfilesChanged: 1, cameraSettings: 1, cameras: 1, rigAnswered: 1, rigNotice: 1, project: 1, projectChanged: 1, settingChanged: 1, cameraSettingResult: 1 };
  window.onCoreEvent = function (event) {
    const handler = handlers[event.type];
    if (handler) handler(event);
    if (RIG_PROF_EVENTS[event.type]) rigProfRefreshSoon();
  };
  rigProfRefreshSoon(600);

  // Só com câmeras simuladas (STILLPOINT_FAKE_CAMERAS), para testar sem gastar bateria: Ctrl + Alt + número
  // (no Mac, Control + Option + número) desliga a câmera dessa posição; de novo, liga. Com câmeras de verdade
  // o atalho não existe.
  document.addEventListener("keydown", (e) => {
    if (typeof window.fakeUnplug !== "function" || !e.ctrlKey || !e.altKey || e.metaKey) return;
    const m = /^Digit([1-9])$/.exec(e.code || "");
    if (!m) return;
    const cam = placedCameras().find((c) => c.order === Number(m[1]));
    if (!cam) return;
    e.preventDefault();
    window.fakeUnplug(cam.name, cam.connected ? "1" : "0");
  }, true);

  // Sem o menu do botão direito do navegador ("Reload" deixava a janela em branco);
  // nos campos de texto ele continua, para copiar e colar.
  document.addEventListener("contextmenu", (e) => {
    if (!e.target.closest("input, textarea")) e.preventDefault();
  });

  // =================== Atualização (versão nova no GitHub) ===================
  // Ao abrir, o app pergunta ao GitHub qual é a última versão. Se for mais nova,
  // aparece o botão "Update x.y.z" no topo; a janela mostra o que mudou e baixa,
  // confere e instala a versão nova (o app fecha e abre de novo sozinho).
  // var: updateButtons() pode rodar antes desta linha (fica undefined até aqui)
  var upd = {
    info: null,       // do uiReady: versão, sistema, se dá para atualizar pelo app
    release: null,    // { version, page, notes, asset }
    state: "offer",   // offer | manual | downloading | installing | failed
    error: "",
  };
  const updEl = {
    chip: $("updateChip"), chipText: $("updateChipText"), overlay: $("updateOverlay"), title: $("updateTitle"),
    versions: $("updateVersions"), notes: $("updateNotes"), progress: $("updateProgress"), bar: $("updateBar"),
    bytes: $("updateBytes"), percent: $("updatePercent"), hint: $("updateHint"), busyNote: $("updateBusy"),
    actions: $("updateActions"),
  };

  function versionParts(v) { return String(v || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0); }
  function isNewer(a, b) {
    const x = versionParts(a), y = versionParts(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++)
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  }

  // Itens "- ..." logo abaixo do título "What's new" no texto da versão no GitHub
  function releaseNotes(body) {
    const items = [];
    let inside = false;
    for (const line of String(body || "").split(/\r?\n/)) {
      const t = line.trim();
      if (/^#+\s/.test(t) || /^\*\*[^*]+\*\*:?$/.test(t)) { inside = /what.?s new/i.test(t); continue; }
      if (inside && /^[-*]\s+/.test(t)) items.push(t.replace(/^[-*]\s+/, "").replace(/[*`]/g, "").trim());
      if (items.length >= 6) break;
    }
    return items.filter(Boolean);
  }

  const mb = (bytes) => (bytes / 1048576).toFixed(1);
  const restingState = () => (upd.info && upd.info.canSelfUpdate && upd.release && upd.release.asset ? "offer" : "manual");

  // Não atualiza no meio de um disparo nem enquanto uma câmera conecta
  function updateBlockedReason() {
    if (busy) return "Stillpoint is busy. Update when it finishes.";
    if (cameras.some((c) => c.state === "connecting" && !c.starting)) return "A camera is connecting. Update when it finishes.";
    return "";
  }

  function renderUpdate() {
    const r = upd.release;
    if (!r) return;
    const s = upd.state;
    updEl.title.textContent =
      s === "downloading" ? "Downloading the update"
      : s === "installing" ? "Installing the update"
      : s === "failed" ? "The update did not finish"
      : "Stillpoint " + r.version + " is available";

    const strong = (text) => { const b = document.createElement("b"); b.textContent = text; return b; };
    updEl.versions.innerHTML = "";
    if (s === "downloading" || s === "installing") updEl.versions.append("Stillpoint ", strong(r.version));
    else updEl.versions.append("You have ", strong(upd.info.version), "  →  new ", strong(r.version));

    updEl.notes.innerHTML = "";
    r.notes.forEach((n) => { const li = document.createElement("li"); li.textContent = n; updEl.notes.appendChild(li); });
    updEl.notes.classList.toggle("hidden", !((s === "offer" || s === "manual") && r.notes.length));
    updEl.progress.classList.toggle("hidden", s !== "downloading");

    updEl.hint.textContent =
      s === "offer" ? "Stillpoint closes, installs the update and opens again. Your sessions stay saved."
      : s === "manual" ? ((upd.info.selfUpdateReason ? upd.info.selfUpdateReason + " " : "") + "Download the new version from its release page.")
      : s === "installing" ? (upd.info.os === "windows"
          ? "Stillpoint closes now. Allow the installer if Windows asks; Stillpoint opens again when it finishes."
          : "Stillpoint closes now and opens again in a moment.")
      : s === "failed" ? upd.error
      : "";
    updEl.hint.classList.toggle("error", s === "failed");
    updEl.hint.classList.toggle("hidden", !updEl.hint.textContent);

    const blocked = s === "offer" || s === "failed" ? updateBlockedReason() : "";
    updEl.busyNote.textContent = blocked ? "● " + blocked : "";
    updEl.busyNote.classList.toggle("hidden", !blocked);

    updEl.actions.innerHTML = "";
    const add = (label, kind, onClick, disabled) => {
      const b = document.createElement("button");
      b.className = "btn " + kind;
      b.textContent = label;
      b.disabled = !!disabled;
      b.addEventListener("click", onClick);
      updEl.actions.appendChild(b);
    };
    const openPage = () => { window.openUrl(r.page); closeUpdate(); };
    if (s === "offer") {
      add("Later", "btn-secondary", closeUpdate);
      add("Update now", "btn-primary", startUpdate, !!blocked);
    } else if (s === "manual") {
      add("Later", "btn-secondary", closeUpdate);
      add("Open download page", "btn-primary", openPage);
    } else if (s === "downloading") {
      add("Cancel", "btn-secondary", () => window.cancelUpdate());
    } else if (s === "failed") {
      add("Open download page", "btn-secondary", openPage);
      if (r.asset && upd.info.canSelfUpdate) add("Try again", "btn-primary", startUpdate, !!blocked);
    }
  }

  function openUpdate() {
    if (!upd.release) return;
    renderUpdate();
    updEl.overlay.classList.remove("hidden");
  }
  function closeUpdate() {
    if (upd.state === "downloading" || upd.state === "installing") return;
    if (upd.state === "failed") upd.state = restingState();
    updEl.overlay.classList.add("hidden");
  }

  function startUpdate() {
    const a = upd.release.asset;
    if (!a || updateBlockedReason()) return renderUpdate();
    upd.state = "downloading";
    updEl.bar.style.width = "0%";
    updEl.bytes.textContent = "0.0 of " + mb(a.size) + " MB";
    updEl.percent.textContent = "0%";
    renderUpdate();
    log("Downloading Stillpoint " + upd.release.version);
    Promise.resolve(window.downloadUpdate(a.url, a.digest || "", a.name, String(a.size))).then((res) => {
      if (res && res.ok) return;
      upd.state = "failed";
      upd.error = "The download could not start. Try again.";
      renderUpdate();
    });
  }

  // manual: pedido pelo menu ("Check for updates"); responde mesmo sem versão nova
  function checkForUpdate(manual) {
    if (!upd.info || (!manual && !upd.info.checkUpdates)) return;
    // Já achou uma versão nova: mostra de novo. Se ela ainda não tinha o arquivo deste
    // sistema (publicado num segundo momento), procura outra vez.
    if (manual && upd.release && upd.release.asset) { openUpdate(); return; }
    if (manual) toast("Checking for updates…");
    const answer = (title, text) => {
      if (!manual) return;
      hideToast();
      dialog(title, text, [{ label: "OK", primary: true }]);
    };
    const failed = () => answer("Could not check for updates", "Stillpoint could not reach GitHub. Check the internet connection and try again.");
    Promise.resolve(window.checkForUpdate()).then((text) => {
      if (!text) return failed();  // sem internet ou GitHub fora: na abertura, segue sem avisar
      let rel;
      try { rel = JSON.parse(text); } catch (e) { return failed(); }
      if (!rel || rel.draft || rel.prerelease || !rel.tag_name) return failed();
      const version = rel.tag_name.replace(/^v/i, "");
      if (!isNewer(version, upd.info.version))
        return answer("Stillpoint is up to date", "You have the latest version, " + upd.info.version + ".");
      const suffix = upd.info.os === "windows" ? "-windows-x64-setup.exe" : "-macos-arm64.dmg";
      const asset = (rel.assets || []).find((x) => x.name && x.name.endsWith(suffix));
      upd.release = {
        version: version,
        page: rel.html_url,
        notes: releaseNotes(rel.body),
        asset: asset ? { url: asset.browser_download_url, size: asset.size, digest: asset.digest, name: asset.name } : null,
      };
      upd.state = restingState();
      updEl.chipText.textContent = "Update " + version;
      updEl.chip.classList.remove("hidden");
      log("Stillpoint " + version + " is available", "ok");
      if (manual) { hideToast(); openUpdate(); }
    });
  }
  updEl.chip.addEventListener("click", openUpdate);

  // =================== Menu do app, About e Settings ===================
  // Mac: os itens vêm do menu do sistema, na barra de cima (evento "menu").
  // Windows: botão no canto da barra do app, com os mesmos itens.
  const REPO_PAGE = "https://github.com/astronaut954/stillpoint-bullet-time-photography";
  const menuEl = { btn: $("menuBtn"), list: $("appMenu") };
  menuEl.btn.innerHTML = icon("menu");

  function setMenuOpen(open) {
    menuEl.list.classList.toggle("hidden", !open);
    menuEl.btn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function menuAction(item) {
    setMenuOpen(false);
    const version = (upd.info && upd.info.version) || "";
    if (item === "about") openAbout();
    else if (item === "updates") checkForUpdate(true);
    else if (item === "settings") openSettings();
    else if (item === "help") window.openUrl(REPO_PAGE + "#how-to-use");
    else if (item === "cameras") window.openUrl(REPO_PAGE + "#compatibility");
    else if (item === "whatsnew") window.openUrl(REPO_PAGE + (version ? "/releases/tag/v" + version : "/releases"));
    else if (item === "report") window.openUrl(REPO_PAGE + "/issues/new");
  }

  menuEl.btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setMenuOpen(menuEl.list.classList.contains("hidden"));
  });
  menuEl.list.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-item]");
    if (b) menuAction(b.dataset.item);
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".app-menu-wrap")) setMenuOpen(false); });

  // About
  function openAbout() {
    $("aboutVersion").textContent = upd.info && upd.info.version ? "Version " + upd.info.version : "";
    $("aboutOverlay").classList.remove("hidden");
  }
  $("aboutClose").addEventListener("click", () => $("aboutOverlay").classList.add("hidden"));
  $("aboutLicenses").addEventListener("click", () => window.openUrl(REPO_PAGE + "/blob/main/THIRD_PARTY_NOTICES.md"));
  $("aboutGithub").addEventListener("click", () => window.openUrl(REPO_PAGE));

  // Settings: tema e idioma. Gravados na hora; valem ao abrir o app de novo.
  const prefs = { theme: "", language: "", restart: false, debug: false };
  // tab (opcional): "general" | "projects" | "export" | "adobe" | "advanced"; sem tab abre em General
  function openSettings(tab) {
    if (!upd.info) return;
    if (!prefs.theme) { prefs.theme = upd.info.theme; prefs.language = upd.info.language; prefs.debug = !!upd.info.debug; }
    renderSettings();
    refreshDebugSize();
    refreshProjectsFolder();
    settingsTab(tab || "general");
    $("settingsOverlay").classList.remove("hidden");
    refreshAdobe();
  }
  // Abas do Settings (etapa 20): no desenho das abas do Export
  function settingsTab(tab) {
    document.querySelectorAll("#settingsTabs .export-tab").forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    document.querySelectorAll("#settingsOverlay .settings-pane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== tab));
  }
  // Abrir a aba "Lightroom & Photoshop" procura os programas de novo (instalados ou tirados com o app aberto)
  document.querySelectorAll("#settingsTabs .export-tab").forEach((b) => b.addEventListener("click", () => { settingsTab(b.dataset.tab); if (b.dataset.tab === "adobe") refreshAdobe(); }));
  // Settings › Lightroom & Photoshop: os programas achados, o plugin e o catálogo
  const adobe = { info: null };
  function refreshAdobe() {
    if (typeof window.adobeInfo !== "function") { renderAdobeSettings(); return; }
    Promise.resolve(window.adobeInfo()).then((r) => { adobe.info = r || null; renderAdobeSettings(); }, () => {});
  }
  function renderAdobeSettings() {
    const i = adobe.info;
    const status = (id, parts) => { const x = $(id); x.innerHTML = ""; parts.forEach((p) => x.appendChild(p)); };
    const dot = (ok, text) => { const sp = el("span", ok ? "lr-ok" : "lr-bad"); sp.appendChild(el("span", "lr-dot", "●")); sp.appendChild(document.createTextNode(text)); return sp; };
    if (!i) {
      status("settingsLrStatus", [el("span", "", "This build cannot use Lightroom Classic yet. Build the app again.")]);
      status("settingsLrButtons", []); status("settingsPsStatus", []); status("settingsPsButtons", []);
      $("settingsLrCatalog").innerHTML = "";
      return;
    }
    const lr = i.lightroom || {}, ps = i.photoshop || {}, pl = i.plugin || {};
    const lrParts = [];
    if (!lr.found) lrParts.push(dot(false, "Not found"));
    else if (lr.tooOld) lrParts.push(dot(false, "Found: Lightroom Classic " + lr.version + ", too old (needs " + lr.minimum + " or newer)"));
    else lrParts.push(dot(true, "Found: Lightroom Classic " + (lr.version || "")));
    const short = (v) => String(v || "").split("+")[0];  // "2.17.0+1a2b3c4d" -> "2.17.0" (o código só serve para trocar o plugin)
    if (lr.found) lrParts.push(el("span", "", "· " + (!pl.installed ? "Stillpoint plugin not installed yet (it installs the first time you use Edit in Lightroom Classic)"
      : pl.upToDate ? "Stillpoint plugin " + short(pl.version) + ", up to date" : "Stillpoint plugin " + short(pl.version) + ", updates the next time you use it")));
    if (lr.found && lr.path) lrParts[0].title = lr.path;
    status("settingsLrStatus", lrParts);
    const lrBtns = [];
    if (lr.found) lrBtns.push(button(pl.installed ? "Reinstall plugin" : "Install plugin", () => {
      Promise.resolve(window.adobeInstallPlugin()).then((x) => {
        if (x && x.info) adobe.info = x.info;
        renderAdobeSettings();
        if (x && x.ok) { toast("Stillpoint plugin installed. If Lightroom Classic is open, quit it and open it again."); log("Lightroom plugin installed in " + x.folder, "ok"); }
        else dialog("Could not install the Stillpoint plugin", (x && x.error) || "The plugin could not be copied.", [{ label: "OK", primary: true }]);
      });
    }, { title: "Copy the Stillpoint plugin to the Lightroom Classic plugin folder again" }));
    lrBtns.push(button("Locate…", () => locateAdobe("lightroom"), { title: "Choose where Lightroom Classic is on this computer" }));
    if (!lr.found) lrBtns.push(button("Get Lightroom Classic", () => window.adobeGetApp("lightroom"), { kind: "btn-link" }));
    status("settingsLrButtons", lrBtns);
    $("settingsLrCatalog").innerHTML = "";
    $("settingsLrCatalog").appendChild(segmented([["open", "The open catalog"], ["project", "One catalog per project"]], i.catalog || "project", (v) => {
      Promise.resolve(window.adobeSetCatalog(v)).then((x) => { if (x) adobe.info = x; renderAdobeSettings(); log("Lightroom catalog: " + (v === "project" ? "one per project" : "the open catalog"), "tech"); });
    }));
    status("settingsPsStatus", [ps.found ? dot(true, "Found: Photoshop " + (ps.version || "")) : dot(false, "Not found")]);
    const psBtns = [button("Locate…", () => locateAdobe("photoshop"), { title: "Choose where Photoshop is on this computer" })];
    if (!ps.found) psBtns.push(button("Get Photoshop", () => window.adobeGetApp("photoshop"), { kind: "btn-link" }));
    status("settingsPsButtons", psBtns);
  }
  function renderSettings() {
    const info = upd.info;
    renderProjectsFolder();
    const themes = (info.themes && info.themes.length) ? info.themes : [{ id: info.theme, name: info.theme }];
    const languages = (info.languages && info.languages.length) ? info.languages : [{ id: info.language, name: info.language }];
    $("settingsThemes").innerHTML = "";
    $("settingsThemes").appendChild(segmented(themes.map((t) => [t.id, t.name]), prefs.theme, (v) => saveSettings(v, prefs.language)));
    $("settingsLanguages").innerHTML = "";
    $("settingsLanguages").appendChild(segmented(languages.map((l) => [l.id, l.name]), prefs.language, (v) => saveSettings(prefs.theme, v)));
    $("settingsRestart").classList.toggle("hidden", !prefs.restart);
    // Abertura: vale da próxima vez que o app abrir
    $("settingsSplash").innerHTML = "";
    $("settingsSplash").appendChild(segmented([["on", "On"], ["off", "Off"]], startPrefs.splash ? "on" : "off", (v) => {
      startPrefs.splash = v === "on";
      Promise.resolve(window.savePref("splash", v)).then(() => log("Opening animation " + v, "tech"));
      renderSettings();
    }));
    // Lenticular (Parte 4 da Proporção): cor da faixa do Placement Fit, igual para todas as sessões
    if ($("settingsLentBand")) {
      $("settingsLentBand").innerHTML = "";
      $("settingsLentBand").appendChild(segmented([["black", "Black"], ["white", "White"]], lentBand, (v) => {
        const before = lentBand;
        if (v === before) return;
        setLentBand(v);
        recordAction({ label: "Lenticular band: " + v, undo: () => setLentBand(before), redo: () => setLentBand(v) });
      }));
    }
    // Modo debug: vale na hora
    $("settingsDebug").innerHTML = "";
    $("settingsDebug").appendChild(segmented([["off", "Off"], ["on", "On"]], prefs.debug ? "on" : "off", (v) => {
      // App compilado antes do modo debug existir (página nova com o programa antigo)
      if (typeof window.setDebugMode !== "function") { toast("This build has no debug mode yet. Build the app again.", 8000); return; }
      Promise.resolve(window.setDebugMode(v === "on")).then((r) => {
        if (!r || !r.ok) { toast("Could not save the settings"); return; }
        prefs.debug = !!r.debug;
        log("Debug mode " + (prefs.debug ? "on" : "off"), "tech");
        renderSettings();
        showDebugSize(r);
      });
    }));
  }
  function setLentBand(v) {
    lentBand = v;
    Promise.resolve(window.savePref("lentBand", v)).then(() => log("Lenticular band: " + v, "tech"));
    if (!$("settingsOverlay").classList.contains("hidden")) renderSettings();
    if (!$("exportOverlay").classList.contains("hidden")) renderExport();
  }
  $("settingsDebugFolder").addEventListener("click", () => window.openDebugFolder());
  // Espaço ocupado pelos dados de debug
  function sizeText(bytes) {
    if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(1) + " GB";
    if (bytes >= 1024 * 1024) return Math.round(bytes / (1024 * 1024)) + " MB";
    if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
    return bytes + " bytes";
  }
  function showDebugSize(r) {
    const bytes = r && typeof r.bytes === "number" ? r.bytes : null;
    $("settingsDebugSize").textContent = bytes === null ? "" : bytes > 0 ? "Debug data: " + sizeText(bytes) : "No debug data saved.";
    $("settingsDebugDelete").classList.toggle("hidden", !bytes);
  }
  function refreshDebugSize() {
    if (typeof window.debugInfo !== "function") { showDebugSize(null); return; }
    Promise.resolve(window.debugInfo()).then(showDebugSize);
  }
  $("settingsDebugDelete").addEventListener("click", () => {
    dialog("Delete debug data?", "Deletes the photos and reports saved by debug mode. Your sessions are not touched.", [
      { label: "Cancel" },
      { label: "Delete", danger: true, onClick: () => {
        Promise.resolve(window.deleteDebugData()).then((r) => {
          showDebugSize(r);
          if (r && r.bytes > 0) toast("Some debug files could not be deleted");
          else { toast("Debug data deleted"); log("Debug data deleted", "tech"); }
        });
      } },
    ]);
  });
  function saveSettings(theme, language) {
    if (theme === prefs.theme && language === prefs.language) return;
    Promise.resolve(window.saveSettings(theme, language)).then((r) => {
      if (!r || !r.ok) { toast("Could not save the settings"); return; }
      log("Settings: theme " + theme + ", language " + language + (r.restart ? " (applies after restart)" : ""), "ok");
      prefs.theme = theme;
      prefs.language = language;
      prefs.restart = !!r.restart;
      renderSettings();
    });
  }
  $("settingsDone").addEventListener("click", () => $("settingsOverlay").classList.add("hidden"));
  $("settingsRestartBtn").addEventListener("click", () => {
    const reason = updateBlockedReason();
    if (reason) { toast(reason.replace("Update", "Restart")); return; }
    restartApp();
  });

  // =================== Camera settings ===================
  // ISO, velocidade, abertura... de cada câmera, lidos da própria câmera e mudados na
  // hora. "All cameras" muda em todas as que dá para ajustar. Cada lista só tem os
  // valores que aquela câmera aceita agora.
  // Quality fica no popover "±" (com o Picture Style) e o Focus vira etiqueta ao lado do nome:
  // a tabela cabe sem rolagem lateral (decisão do dono, 2026-10-30)
  // Na tabela, o que define a captura (ISO, Shutter, Aperture, Exp. comp., Metering, Format, Aspect ratio);
  // a cor (White balance, WB fine-tune, Picture Style e os ajustes dele) fica no painel "Color" (botão ±)
  // (reorganização pedida pelo dono, 2026-11-02)
  const CS_COLS = [["iso", "ISO"], ["tv", "Shutter"], ["av", "Aperture"], ["expcomp", "Exp. comp."], ["metering", "Metering"],
    ["quality", "Format"], ["aspect", "Ratio"], ["color", "Color"]];
  const CS_NAMES = { quality: "Format", aspect: "Aspect ratio", wb: "White balance", style: "Picture Style", focus: "Focus", kelvin: "Color temperature", shiftab: "WB fine-tune A/B", shiftgm: "WB fine-tune G/M" };
  // Configurações que ficam no painel "Color" (botão ±), fora das colunas
  const CS_POP_KEYS = [["wb"], ["shift"], ["style"]];
  const isoText = (l) => String(l).replace(/^ISO\s+/i, "");  // "ISO 400" → "400": o cabeçalho já diz ISO
  // Disparo único (o app põe sozinho; não é escolha). Único silencioso também vale.
  const isSingleShot = (v) => v === 0x00 || v === 0x06 || v === 0x13;
  const KELVINS = [];
  for (let k = 2800; k <= 10000; k += 100) KELVINS.push(k);
  const shiftLabel = (v, neg, pos) => (v === 0 ? "0" : (v < 0 ? neg : pos) + Math.abs(v));

  // Valor para comparar entre câmeras (null = a câmera não tem)
  function csLabel(c, key) {
    if (key === "shift") return c.shiftAvailable ? c.shiftAB + "/" + c.shiftGM : null;
    const st = c.settings && c.settings[key];
    if (!st || !st.available) return null;
    if (key === "wb" && st.value === 9) return "K" + c.kelvin;
    return st.label;
  }
  // Valor mais comum de cada configuração entre as câmeras ajustáveis (empate: a primeira na ordem)
  function csReference() {
    const ref = {};
    const cams = camSettings.filter((c) => c.adjustable);
    CS_COLS.concat(CS_POP_KEYS).forEach(([k]) => {  // wb e style: no painel ±, mas contam como diferença
      if (k === "focus" || k === "shift" || k === "color") return;  // ajuste fino: correção por câmera, diferente de propósito
      const counts = new Map();
      cams.forEach((c) => { const l = csLabel(c, k); if (l !== null) counts.set(l, (counts.get(l) || 0) + 1); });
      let best = null, n = 0;
      counts.forEach((v, l) => { if (v > n) { n = v; best = l; } });
      ref[k] = counts.size > 1 ? best : null;  // null: todas iguais (nada a marcar)
    });
    return ref;
  }
  // Ajustes do Picture Style (contraste, saturação, tom): diferente do mais comum entre as câmeras
  // Cada opção do ± (Contrast, Saturation, Color tone): o valor mais comum, ou null se é
  // igual em todas as câmeras
  // Calibração com a cartela: quantos passos este modelo anda de propósito em relação ao
  // modelo mais comum (essa diferença não conta como "diferente")
  function csChartAdjust(c, f) {
    if (!c.chart) return 0;
    const cams = camSettings.filter((x) => x.adjustable && x.styleDetail);
    const count = {};
    cams.forEach((x) => { count[x.model] = (count[x.model] || 0) + 1; });
    let common = null;
    cams.forEach((x) => { if (x.chart && (!common || count[x.model] > count[common.model])) common = x; });
    if (!common || common.model === c.model) return 0;
    return Math.round(c.chart[f] - common.chart[f]);
  }
  const csStyleValue = (c, f) => c[f] - csChartAdjust(c, f);
  function csStyleDetailRefs() {
    const cams = camSettings.filter((c) => c.adjustable && c.styleDetail);
    const out = {};
    STYLE_DETAILS.forEach(([, , f]) => {
      const counts = new Map();
      cams.forEach((c) => counts.set(csStyleValue(c, f), (counts.get(csStyleValue(c, f)) || 0) + 1));
      let best = null, n = 0;
      counts.forEach((v, k) => { if (v > n) { n = v; best = k; } });
      out[f] = counts.size > 1 ? best : null;
    });
    return out;
  }
  // "" = igual às outras; "partial" = só algumas opções do ± diferentes; "diff" = todas
  function csStyleDetailLevel(c) {
    if (!c.styleDetail) return "";
    const refs = csStyleDetailRefs();
    const n = STYLE_DETAILS.filter(([, , f]) => refs[f] !== null && csStyleValue(c, f) !== refs[f]).length;
    return n === 0 ? "" : n === STYLE_DETAILS.length ? "diff" : "partial";
  }
  const csStyleDetailDiffers = (c) => csStyleDetailLevel(c) !== "";
  const csDiffers = (c, k, ref) => ref[k] !== null && ref[k] !== undefined && csLabel(c, k) !== null && csLabel(c, k) !== ref[k];

  // Aviso no painel Cameras
  function cameraSettingsTag(name) {
    const c = camSettings.find((x) => x.camera === name);
    if (!c) return null;
    const drive = c.settings && c.settings.drive;
    if (drive && drive.available && !isSingleShot(drive.value))
      return { cls: "diff", text: "Not on single shot", title: "The camera is on " + drive.label + " and did not accept single shooting. Set it to single shooting on the camera." };
    if (!c.adjustable) return { cls: "locked", text: "Settings on the camera only", title: c.reason };
    const ref = csReference();
    if (CS_COLS.concat(CS_POP_KEYS).some(([k]) => k !== "focus" && k !== "color" && csDiffers(c, k, ref)) || csStyleDetailDiffers(c)) return { cls: "diff", text: "Settings differ", title: "Open Camera settings to match the cameras." };
    return null;
  }

  function csSelect(options, current, onPick, extraClass) {
    const sel = document.createElement("select");
    sel.className = "cs-sel" + (extraClass ? " " + extraClass : "");
    options.forEach(([value, label, disabled]) => {
      const o = document.createElement("option");
      o.value = value;
      o.textContent = label;
      if (disabled) o.disabled = true;
      sel.appendChild(o);
    });
    sel.value = current;
    sel.addEventListener("change", () => onPick(sel.value));
    appSelect(sel);
    return sel;
  }
  // ---- Teclado: Tab passa por todos os controles (no Mac o WebKit só passa pelos campos de texto,
  // a não ser que a navegação por teclado esteja ligada no sistema) e fica dentro da janela aberta
  // Teclas de um elemento com o foco (keyAct no próprio elemento: a lista de câmeras do passo 2, o botão de um grupo
  // de ferramentas): tratadas na janela, antes dos tratadores das telas, que param as teclas dentro do Camera settings
  window.addEventListener("keydown", function focusKeys(e) {
    const a = document.activeElement;
    if (!a || typeof a.keyAct !== "function" || e.target !== a || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!$("dialogOverlay").classList.contains("hidden") || !$("promptOverlay").classList.contains("hidden")) return;
    if (a.keyAct(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // (o espaço solto num botão clicaria nele: depois de keyAct tratar o espaço, o clique não acontece)
  window.addEventListener("keyup", (e) => { const a = document.activeElement; if (a && typeof a.keyAct === "function" && e.target === a && e.key === " " && a.classList.contains("align-tool")) e.preventDefault(); }, true);
  function focusables(scope) {
    return [...scope.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")].filter((x) =>
      !x.disabled && x.tabIndex >= 0 && x.getClientRects().length > 0 && getComputedStyle(x).visibility !== "hidden" && !x.closest(".hidden"));
  }
  function tabScope() {
    const open = [...document.querySelectorAll(".overlay:not(.hidden)")].filter((o) => o.getClientRects().length > 0);
    // Sessão em tela cheia: o Tab fica nela
    const full = document.querySelector(".sessions-panel.fullscreen");
    if (!open.length && full) return full;
    if (!open.length) return ui.log.classList.contains("expanded") ? ui.log : document.body;  // Activity aberto: só ele
    const top = open.reduce((t, o) => ((parseInt(getComputedStyle(o).zIndex, 10) || 0) >= (parseInt(getComputedStyle(t).zIndex, 10) || 0) ? o : t));
    // Camera settings: a janela Match automatically (ou a conferência do cartão cinza) por cima da tabela fica com o Tab
    if (top.id === "camSettingsOverlay")
      for (const id of ["csCardPick", "csMatch"]) { const w = $(id); if (w && !w.classList.contains("hidden")) return w; }
    return top;
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    if (selectMenu) closeSelectMenu();  // lista aberta: fecha e segue para o próximo
    // Menu aberto (ex.: o do projeto): o Tab fecha o menu e segue a partir do botão que o abriu
    let fromMenu = null;
    if (openMenu) { fromMenu = openMenu.anchor && openMenu.anchor.isConnected ? openMenu.anchor : null; closeMenu(); }
    const scope = tabScope();
    const list = focusables(scope);
    if (!list.length) return;
    e.preventDefault();
    document.documentElement.classList.add("kbd-focus");
    let a = fromMenu || document.activeElement;
    // Dentro da caixa do ±: o Tab sai dela e segue a partir do botão ± (a caixa fecha)
    const pop = $("csStylePop");
    if (pop && pop.contains(a) && csStylePop) a = document.querySelector('.cs-more[data-style-cam="' + csStylePop.camera + '"]') || a;
    let i = list.indexOf(a);
    let next;
    if (i >= 0) next = list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length];
    else if (a && a !== document.body && scope.contains(a)) {
      // Fora da ordem do Tab (ex.: linha de uma câmera): segue a partir dele, na ordem da tela
      const after = list.filter((x) => a.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
      const before = list.filter((x) => a.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING);
      next = e.shiftKey ? (before[before.length - 1] || list[list.length - 1]) : (after[0] || list[0]);
    } else next = e.shiftKey ? list[list.length - 1] : list[0];
    next.focus();
  }, true);
  // Enter/Espaço num controle que redesenha a tela (modos de disparo, formatos do Save sessions…)
  // ou que fica desligado (ex.: Unselect all): o foco volta para o mesmo controle redesenhado (mesmo
  // nome) ou, se ele não existir mais, para o que ficou no mesmo lugar da ordem do Tab
  const focusSig = (x) => {
    const lab = x.tagName === "INPUT" && x.closest("label");
    return [x.tagName, x.type || "", x.getAttribute("aria-label") || "", x.title || "",
            x.tagName === "INPUT" ? (lab ? lab.textContent.trim().slice(0, 60) : "") : (x.textContent || "").trim().slice(0, 60)].join("|");
  };
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const a = document.activeElement;
    if (!a || a === document.body) return;
    const before = focusables(tabScope());
    const at = before.indexOf(a);
    if (at < 0) return;
    const sig = focusSig(a), nth = before.filter((x) => focusSig(x) === sig).indexOf(a);
    const kindA = a.tagName + "|" + (a.type || "") + "|" + [...a.classList].filter((c) => c !== "on" && c !== "current").sort().join(".");
    const fix = () => {
      const now = document.activeElement;
      if (now && now !== document.body && now !== a) return;            // o foco já foi para outro lugar de propósito
      const list = focusables(tabScope());
      if (now === a && list.includes(a)) return;                          // continua onde estava
      const same = list.filter((x) => focusSig(x) === sig);
      // Sem o mesmo nome (ex.: o título mudou com o estado): o do mesmo tipo mais perto do lugar de antes
      const kind = (x) => x.tagName + "|" + (x.type || "") + "|" + [...x.classList].filter((c) => c !== "on" && c !== "current").sort().join(".");
      const alike = list.filter((x) => kind(x) === kindA);
      const near = alike.length ? alike.reduce((best, x) => Math.abs(list.indexOf(x) - at) < Math.abs(list.indexOf(best) - at) ? x : best) : null;
      const t = same[nth] || near || list[Math.min(at, list.length - 1)];
      if (t) t.focus({ preventScroll: true });
    };
    setTimeout(fix, 0); setTimeout(fix, 150); setTimeout(fix, 400);
  }, true);
  // Rede de segurança (teclado): se a tela for redesenhada a qualquer momento (não só logo depois do
  // Enter — no Mac, alguns redesenhos chegam depois) e o foco cair no nada, volta para o mesmo
  // controle redesenhado, na mesma janela
  let lastFocus = null;
  const focusKind = (x) => x.tagName + "|" + (x.type || "") + "|" + [...x.classList].filter((c) => c !== "on" && c !== "current").sort().join(".");
  document.addEventListener("focusin", (e) => {
    const x = e.target;
    if (!x || x === document.body || !x.tagName) return;
    const scope = tabScope(), list = focusables(scope);
    const at = list.indexOf(x);
    if (at < 0) return;
    const sig = focusSig(x);
    lastFocus = { el: x, scope, at, sig, nth: list.filter((y) => focusSig(y) === sig).indexOf(x), kind: focusKind(x) };
  });
  setInterval(() => {
    if (!lastFocus || !document.documentElement.classList.contains("kbd-focus")) return;
    const now = document.activeElement;
    if (now && now !== document.body) return;
    const f = lastFocus;
    if (tabScope() !== f.scope || !f.scope.isConnected) { lastFocus = null; return; }  // outra janela por cima / janela fechada
    const list = focusables(f.scope);
    if (f.el.isConnected && list.includes(f.el)) { f.el.focus({ preventScroll: true }); return; }
    const same = list.filter((x) => focusSig(x) === f.sig);
    const alike = list.filter((x) => focusKind(x) === f.kind);
    const near = alike.length ? alike.reduce((b, x) => Math.abs(list.indexOf(x) - f.at) < Math.abs(list.indexOf(b) - f.at) ? x : b) : null;
    const t = same[f.nth] || same[0] || near || list[Math.min(f.at, list.length - 1)];
    if (t) t.focus({ preventScroll: true });
  }, 200);
  // Enter numa caixa de marcar: marca/desmarca (o Mac só faz isso com o Espaço)
  document.addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.key !== "Enter" || !t || t.tagName !== "INPUT" || (t.type !== "checkbox" && t.type !== "radio")) return;
    e.preventDefault(); e.stopImmediatePropagation();
    t.click();
  }, true);
  // Mouse de volta: some o contorno de foco do teclado
  document.addEventListener("mousedown", () => document.documentElement.classList.remove("kbd-focus"), true);

  // Lista de opções do app no lugar da do sistema (que no Mac e no Windows tem outra cara).
  // O <select> continua por baixo: valor, "change" e teclado de foco funcionam como antes.
  let selectMenu = null;
  function closeSelectMenu() {
    if (!selectMenu) return;
    const m = selectMenu; selectMenu = null;
    m.sel.classList.remove("open");
    m.remove();
    if (csRenderLater) setTimeout(() => { if (csRenderLater && !$("camSettingsOverlay").classList.contains("hidden")) csRender(); }, 0);
  }
  function appSelect(sel) {
    const open = () => {
      closeMenu();
      const opts = [...sel.options];
      const m = el("div", "app-menu project-menu select-menu");
      m.setAttribute("role", "listbox");
      m.sel = sel;
      m.inPop = !!sel.closest("#csStylePop");  // (a caixa do ± pode ser redesenhada antes do clique chegar ao documento)
      const buttons = opts.map((o) => {
        const b = el("button", o.value === sel.value ? "current" : "", o.textContent);
        b.type = "button";
        b.setAttribute("role", "option");
        if (o.disabled) b.disabled = true;
        b.addEventListener("click", () => {
          closeSelectMenu();
          sel.focus();
          // Escolher costuma redesenhar a tela (a caixa é trocada por uma nova): o foco volta para a
          // caixa que ficou no mesmo lugar, para o próximo Tab seguir dali
          // (na caixa do ±, a posição é contada só entre as listas dela, que é redesenhada sozinha)
          const inPop = !!sel.closest("#csStylePop");
          const listNow = () => inPop ? ($("csStylePop") ? [...$("csStylePop").querySelectorAll("select")] : []) : focusables(tabScope());
          const at = listNow().indexOf(sel);
          if (sel.value !== o.value) { sel.value = o.value; sel.dispatchEvent(new Event("change", { bubbles: true })); }
          const refocus = () => { if (!sel.isConnected && at >= 0) { const list = listNow(); const t = list[Math.min(at, list.length - 1)]; if (t) t.focus({ preventScroll: true }); } };
          refocus(); setTimeout(refocus, 0); setTimeout(refocus, 120);
        });
        m.appendChild(b);
        return b;
      });
      document.body.appendChild(m);
      const r = sel.getBoundingClientRect();
      m.style.minWidth = Math.round(r.width) + "px";
      const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      const down = below >= Math.min(m.offsetHeight, 240) || below >= above;
      m.style.maxHeight = Math.max(120, Math.floor(down ? below : above) - 4) + "px";
      m.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - m.offsetWidth - 8))) + "px";
      m.style.top = Math.round(down ? r.bottom + 4 : r.top - 4 - m.offsetHeight) + "px";
      const cur = buttons.find((b) => b.classList.contains("current")) || buttons.find((b) => !b.disabled);
      // Destaque do teclado: uma marca na opção (o foco fica na caixa; no Mac o foco nos botões da
      // lista não funcionava e as setas iam para a lista do sistema)
      m.buttons = buttons;
      m.mark = (b) => { buttons.forEach((x) => x.classList.toggle("kbd", x === b)); m.active = b; if (b) b.scrollIntoView({ block: "nearest" }); };
      if (cur) { cur.scrollIntoView({ block: "center" }); m.mark(cur); }
      buttons.forEach((b) => b.addEventListener("mouseenter", () => { if (!b.disabled) m.mark(b); }));
      sel.classList.add("open");
      selectMenu = m;
    };
    sel.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || sel.disabled) return;
      e.preventDefault();
      if (sel.justClosed) return;  // o clique que fechou a lista não a abre de novo
      sel.focus();
      open();
    });
    sel.appMenu = open;  // as teclas são tratadas na captura (antes do Mac abrir a lista dele)
  }
  // Lista do app aberta: ↑ ↓ (e Home/End) andam, Enter ou Espaço escolhem; na captura, antes de
  // qualquer outro tratador (o do Camera settings parava as teclas) e sem deixar a lista do Mac abrir
  document.addEventListener("keydown", (e) => {
    if (!selectMenu) return;
    const m = selectMenu, live = m.buttons.filter((b) => !b.disabled);
    const i = live.indexOf(m.active);
    const nav = { ArrowDown: 1, Down: 1, ArrowUp: -1, Up: -1, PageDown: 8, PageUp: -8 };
    if (e.key in nav || e.key === "Home" || e.key === "End") {
      e.preventDefault(); e.stopImmediatePropagation();
      const j = e.key === "Home" ? 0 : e.key === "End" ? live.length - 1 : Math.max(0, Math.min(live.length - 1, (i < 0 ? 0 : i + nav[e.key])));
      m.mark(live[j]);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); e.stopImmediatePropagation();
      if (m.active) m.active.click(); else closeSelectMenu();
    }
  }, true);
  document.addEventListener("keypress", (e) => { if (selectMenu && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  // Setas, Espaço e Enter numa lista do app abrem a lista do app; na captura e sem deixar seguir,
  // para o WebKit do Mac não abrir a lista dele
  ["keydown", "keypress"].forEach((type) => document.addEventListener(type, (e) => {
    const sel = e.target;
    if (!sel || sel.tagName !== "SELECT" || !sel.appMenu || selectMenu) return;
    const inTable = !!sel.closest("table.cs, #csStylePop");
    const arrow = e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Down" || e.key === "Up";
    if (arrow && inTable) { e.preventDefault(); return; }  // tabela do Camera settings: as setas trocam de câmera (outro tratador)
    if (e.key === " " || e.key === "Enter" || arrow) {
      e.preventDefault(); e.stopPropagation();
      if (type === "keydown") sel.appMenu();
    }
  }, true));
  // Fora da lista: fecha (no próprio menu de escolha, marca para o mesmo clique não reabrir)
  document.addEventListener("pointerdown", (e) => {
    if (!selectMenu || selectMenu.contains(e.target)) return;
    const s = selectMenu.sel;
    if (e.target === s) { s.justClosed = true; setTimeout(() => { s.justClosed = false; }, 0); }
    closeSelectMenu();
  }, true);
  // Esc fecha só a lista (não a janela de baixo)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selectMenu) { e.preventDefault(); e.stopImmediatePropagation(); const s = selectMenu.sel; closeSelectMenu(); s.focus(); }
  }, true);
  window.addEventListener("resize", () => closeSelectMenu());
  document.addEventListener("scroll", (e) => { if (selectMenu && !selectMenu.contains(e.target)) closeSelectMenu(); }, true);
  function csText(text, cls, title) {
    const v = el("span", "cs-val" + (cls ? " " + cls : ""), text);
    if (title) v.title = title;
    return v;
  }
  let csRecord = true;  // false enquanto um Desfazer/Copy aplica várias mudanças de uma vez
  // Nome do ajuste e valor como a pessoa vê na tela ("ISO 400", "Aperture f/5.6"), para a Activity e o
  // Desfazer — o código da Canon (120, 56…) só no detalhe técnico (2.12.1)
  function csDescribe(camera, key, value) {
    const col = CS_COLS.find(([k]) => k === key);
    const det = STYLE_DETAILS.find(([k]) => k === key);
    const name = col ? col[1] : det ? "Picture Style " + det[1].toLowerCase() : CS_NAMES[key] || key;
    let text = String(value);
    if (key === "kelvin") text = value + " K";
    else if (key === "shiftab" || key === "shiftgm" || det) text = signed(+value);
    else {
      const cams = camera === "*" ? camSettings : camSettings.filter((c) => c.camera === camera);
      for (const c of cams) {
        const st = c.settings && c.settings[key];
        const hit = st && st.choices && st.choices.find(([v]) => v === +value);
        if (hit) { text = hit[1]; break; }
      }
      if (key === "iso") text = isoText(text);
    }
    return { name, text, code: key + " = " + value };
  }
  function csSet(camera, key, value) {
    if (csRecord) {
      // Desfazer: o retrato de antes (só o que mudou volta)
      const before = csSnapshot();
      const target = camera === "*" ? "all cameras" : camera;
      const d = csDescribe(camera, key, value);
      recordAction({ label: d.name + " → " + d.text + " (" + target + ")", camera: true,
        // Desfazer volta só este ajuste (e só nesta câmera): mudanças feitas depois, por outra
        // ação ou pelo Match automatically, ficam como estão
        undo: () => { csRecord = false; try { csRestore(before, { keys: csKeyGroup(key), camera }); } finally { csRecord = true; } },
        redo: () => { csRecord = false; try { csSet(camera, key, value); } finally { csRecord = true; } } });
      // Activity: o resumo com o valor; o código da Canon só em Show technical details
      if (!(log.lastText === "Camera settings changed (" + target + ")" && Date.now() - (log.lastAt || 0) < 2000))
        log("Camera settings changed (" + target + ")", "ok");
      log(d.name + " → " + d.text + " on " + target + " (" + d.code + ")", "tech");
    }
    csPending.add(camera + "|" + key);
    renderCamSettings();
    window.setCameraSetting(camera, key, String(value));
  }
  // Espera as câmeras terminarem de aplicar (csPending vazio) antes de seguir; desiste em 10 s
  function csWhenIdle(fn) {
    const started = Date.now();
    const tick = () => { if (!csPending.size || Date.now() - started > 10000) fn(); else setTimeout(tick, 150); };
    setTimeout(tick, 150);
  }
  function csIsPending(camera, keys) {
    return keys.some((k) => csPending.has(camera + "|" + k) || csPending.has("*|" + k));
  }
  const COL_KEYS = { wb: ["wb", "kelvin"], shift: ["shiftab", "shiftgm"], style: ["style", "contrast", "saturation", "colortone"],
    color: ["wb", "kelvin", "shiftab", "shiftgm", "style", "contrast", "saturation", "colortone"] };

  // ----- Ajustes do Picture Style (contraste, saturação, tom de cor), como o INFO da
  // câmera: um botão na célula abre uma caixa com os três -----
  const STYLE_DETAILS = [["contrast", "Contrast", "contrast"], ["saturation", "Saturation", "saturation"], ["colortone", "Color tone", "colorTone"]];
  let csStylePop = null;  // { camera } aberto ("*" = All cameras)
  const signed = (v) => (v > 0 ? "+" + v : String(v));
  // level: "" igual; "partial" algumas opções diferentes (âmbar tracejado); "diff" todas (âmbar)
  function csStyleButton(camera, level, values) {
    const differs = !!level;
    const b = document.createElement("button");
    b.className = "cs-more" + (level ? " " + level : "") + (csStylePop && csStylePop.camera === camera ? " open" : "");
    b.textContent = "±";
    const chartNote = values && values.chart && STYLE_DETAILS.some(([, , f]) => csChartAdjust(values, f))
      ? " · calibrated with the chart: " + STYLE_DETAILS.filter(([, , f]) => csChartAdjust(values, f)).map(([, label, f]) => label + " " + signed(csChartAdjust(values, f))).join(", ") + " for this model"
      : "";
    b.title = (values ? "Contrast " + signed(values.contrast) + " · Saturation " + signed(values.saturation) + " · Color tone " + signed(values.colorTone) + chartNote
                      : "Contrast, saturation and color tone") + (level === "partial" ? " (some are different from the other cameras)" : differs ? " (different from the other cameras)" : "");
    b.dataset.styleCam = camera;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      csStylePop = csStylePop && csStylePop.camera === camera ? null : { camera };
      renderStylePop();
      if (e.detail === 0 && csStylePop) { const first = $("csStylePop") && $("csStylePop").querySelector("select"); if (first) first.focus(); }  // pelo teclado
    });
    return b;
  }
  function renderStylePop() {
    let pop = $("csStylePop");
    document.querySelectorAll(".cs-more.open").forEach((b) => b.classList.remove("open"));
    const anchor = csStylePop && document.querySelector('.cs-more[data-style-cam="' + csStylePop.camera + '"]');
    if (!csStylePop || !anchor || $("camSettingsOverlay").classList.contains("hidden")) {
      if (pop) pop.remove();
      csStylePop = anchor ? csStylePop : null;
      return;
    }
    anchor.classList.add("open");
    if (!pop) {
      pop = el("div", "cs-pop");
      pop.id = "csStylePop";
      pop.addEventListener("click", (e) => e.stopPropagation());
      pop.addEventListener("focusout", () => { if (csRenderLater) setTimeout(csRender, 0); });
      $("camSettingsOverlay").appendChild(pop);
    }
    const all = csStylePop.camera === "*";
    const target = all ? camSettings.filter((c) => c.adjustable) : camSettings.filter((c) => c.camera === csStylePop.camera);
    const styleCams = target.filter((c) => c.styleDetail);
    const cams = styleCams;
    const ref = csReference();
    const wasAt = pop.contains(document.activeElement) ? [...pop.querySelectorAll("select")].indexOf(document.activeElement) : -1;
    if (wasAt >= 0) setTimeout(() => { const p = $("csStylePop"); if (!p || p.contains(document.activeElement)) return; const l = p.querySelectorAll("select"); const t = l[Math.min(wasAt, l.length - 1)]; if (t) t.focus({ preventScroll: true }); }, 0);
    pop.innerHTML = "";
    pop.appendChild(el("div", "cs-pop-title", (all ? "All cameras" : csStylePop.camera) + " · Color"));
    const popRow = (label, keys, cls) => el("label", "cs-pop-row" + (csIsPending(csStylePop.camera, keys) ? " applying" : "") + (cls ? " " + cls : ""));
    // White balance (predefinidos e Kelvin): a mesma lista que ficava na coluna
    {
      const node = all ? csAllCell("wb", target) : csCell(target[0], "wb", ref);
      const row = popRow("White balance", ["wb", "kelvin"]);
      row.appendChild(el("span", "", "White balance"));
      const ctl = node.firstChild;
      if (ctl) { if (ctl.tagName === "SELECT") ctl.classList.add("pop-wide"); row.appendChild(ctl); }
      pop.appendChild(row);
    }
    // WB fine-tune A/B e G/M
    {
      const node = all ? csAllCell("shift", target) : csCell(target[0], "shift", ref);
      const row = popRow("WB fine-tune", ["shiftab", "shiftgm"]);
      row.appendChild(el("span", "", "WB fine-tune"));
      if (node.firstChild) row.appendChild(node.firstChild);
      pop.appendChild(row);
    }
    // Picture Style
    {
      const node = all ? csAllCell("style", target) : csCell(target[0], "style", ref);
      const row = popRow("Picture Style", ["style"], "cs-pop-sep");
      row.appendChild(el("span", "", "Picture Style"));
      const ctl = node.firstChild;
      if (ctl) { if (ctl.tagName === "SELECT") ctl.classList.add("pop-wide"); row.appendChild(ctl); }
      pop.appendChild(row);
    }
    const range = [];
    for (let v = -4; v <= 4; v++) range.push(v);
    if (styleCams.length) STYLE_DETAILS.forEach(([key, label, field]) => {
      const values = new Set(cams.map((c) => c[field]));
      const current = values.size === 1 ? [...values][0] : null;
      const refs = all ? null : csStyleDetailRefs();
      const off = current === null || (refs && refs[field] !== null && current - csChartAdjust(cams[0], field) !== refs[field]);
      const options = range.map((v) => [String(v), signed(v)]);
      if (current === null) options.unshift(["", "—", true]);
      const row = el("label", "cs-pop-row" + (csIsPending(csStylePop.camera, [key]) ? " applying" : ""));
      row.appendChild(el("span", "", label));
      row.appendChild(csSelect(options, current === null ? "" : String(current), (v) => csSet(csStylePop.camera, key, +v), "small" + (off ? " diff" : "")));
      pop.appendChild(row);
    });
    if (styleCams.length) pop.appendChild(el("div", "cs-pop-note", "Color tone: − redder, + more yellow (skin tones)."));
    const r = anchor.getBoundingClientRect();
    const w = 290;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + "px";
    // Abaixo do botão; sem espaço embaixo (câmeras do fim da lista), acima dele; se não couber nem
    // acima, encostado na borda de baixo da janela, para nenhuma linha ficar escondida
    pop.style.top = "0px";
    const h = pop.offsetHeight;
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = r.top - 6 - h;
    if (top < 8) top = Math.max(8, window.innerHeight - 8 - h);
    pop.style.top = top + "px";
  }
  // Clique fora fecha a caixa; escolher numa lista dela (a lista fica fora da caixa) não fecha
  document.addEventListener("click", (e) => {
    if (!csStylePop) return;
    const m = e.target.closest && e.target.closest(".select-menu");
    if (m && m.inPop) return;
    csStylePop = null; renderStylePop();
  });

  // ab ou gm null: câmeras com valores diferentes ("—" na lista; qualquer valor, até 0, aplica)
  // flip: modelo que o app mediu com o sentido invertido (troca os rótulos daquele eixo)
  function shiftPair(ab, gm, onAB, onGM, diff, flip) {
    const f = flip || {};
    const box = el("span", "cs-pair");
    const range = [];
    for (let v = -9; v <= 9; v++) range.push(v);
    const list = (current, neg, pos, onPick, differs) => {
      const options = range.map((v) => [String(v), shiftLabel(v, neg, pos)]);
      if (current === null) options.unshift(["", "—", true]);
      return csSelect(options, current === null ? "" : String(current), (v) => onPick(+v), "small" + (differs ? " diff" : ""));
    };
    // No SDK, + = âmbar e + = verde (conferido na T7 e na SL3)
    box.append(list(ab, f.ab ? "A" : "B", f.ab ? "B" : "A", onAB, diff || ab === null),
               list(gm, f.gm ? "G" : "M", f.gm ? "M" : "G", onGM, diff || gm === null));
    box.title = "Blue (B) ↔ amber (A) and green (G) ↔ magenta (M)";
    return box;
  }

  // Célula de uma câmera
  function csCell(c, k, ref) {
    const td = document.createElement("td");
    td.className = "cs-cell" + (csIsPending(c.camera, COL_KEYS[k] || [k]) ? " applying" : "");
    const diff = csDiffers(c, k, ref);
    if (k === "focus") {
      const f = c.settings.focus;
      if (!f || !f.available) td.appendChild(csText("—", "na", "Not available on this camera"));
      else if (c.focusManual) td.appendChild(csText("MF", "ok"));
      else td.appendChild(csText(f.label, "warn", "Autofocus is on. Turn the lens switch to MF so the camera fires without delay."));
      return td;
    }
    if (k === "shift") {
      if (!c.shiftAvailable) td.appendChild(csText("—", "na", "Not available on this camera"));
      else td.appendChild(shiftPair(c.shiftAB, c.shiftGM, (v) => csSet(c.camera, "shiftab", v), (v) => csSet(c.camera, "shiftgm", v), diff, { ab: c.abFlip, gm: c.gmFlip }));
      return td;
    }
    if (k === "color") {
      // Resumo (balanço de branco · estilo) e o botão ± que abre o painel Color
      const wbL = csLabel(c, "wb"), stL = csLabel(c, "style");
      td.classList.add("cs-color");
      td.appendChild(csStyleButton(c.camera, csColorLevel(c, ref), c));
      td.appendChild(csColorSummary(wbL, stL, csDiffers(c, "wb", ref), csDiffers(c, "style", ref) || csStyleDetailDiffers(c)));
      return td;
    }
    const st = c.settings[k];
    if (!st || !st.available) { td.appendChild(csText("—", "na", "Not available on this camera")); return td; }
    const current = k === "wb" && st.value === 9 ? "k" + c.kelvin : String(st.value);
    const currentLabel = k === "wb" && st.value === 9 ? c.kelvin + " K" : st.label;
    if (!st.choices.length) {
      // Tem o valor, mas não deixa mudar agora: valor dentro do tracejado
      td.appendChild(csText(currentLabel, "na" + (diff ? " diff" : ""), k === "quality" || k === "aspect"
        ? "This camera does not allow changing this over USB. Change it in the camera menu." + (k === "aspect" ? " Match automatically sets the other cameras to this ratio." : "")
        : "The camera does not allow changing this now."));
      return td;
    }
    let options = st.choices.filter(([v]) => !(k === "wb" && v === 9)).map(([v, l]) => [String(v), k === "iso" ? isoText(l) : l]);
    if (k === "wb" && st.choices.some(([v]) => v === 9)) {
      options = options.concat(KELVINS.map((kv) => ["k" + kv, kv + " K"]));
      if (st.value === 9 && !KELVINS.includes(c.kelvin)) options.push(["k" + c.kelvin, c.kelvin + " K"]);
    }
    if (!options.some(([v]) => v === current)) options.unshift([current, currentLabel]);
    const sel = csSelect(options, current, (v) => {
      if (k === "wb" && v.startsWith("k")) csSet(c.camera, "kelvin", +v.slice(1));
      else csSet(c.camera, k, +v);
    }, diff ? "diff" : "");
    td.appendChild(sel);
    // Ratio: a última foto de teste saiu numa proporção diferente da informada → marca amarela
    const ratio = k === "aspect" && csTest.ratios[c.camera];
    if (ratio && ratio.differs && ratio.reported === currentLabel) {
      sel.classList.add("shot-warn");
      const why = ratioWhy(ratio);
      sel.title = why;
      td.appendChild(csText(ratio.shot, "shot-ratio", ""));
      const alert = el("span", "cs-ratio-alert");
      alert.innerHTML = ALERT_SVG;
      alert.setAttribute("role", "img"); alert.setAttribute("aria-label", why);
      alert.dataset.itip = why;
      alert.tabIndex = 0;
      td.appendChild(alert);
    }
    return td;
  }
  // Resumo da coluna Color: duas linhas (balanço de branco, estilo), na altura do botão ±
  function csColorSummary(wb, style, wbDiff, styleDiff) {
    const box = el("span", "cs-color-sum");
    if (wb !== null) box.appendChild(el("span", wbDiff ? "diff" : "", "· " + wb));
    if (style !== null) box.appendChild(el("span", styleDiff ? "diff" : "", "· " + style));
    return box;
  }
  // Quanto da cor difere das outras câmeras: "" nada; "partial" algo; "diff" tudo o que a câmera tem
  function csColorLevel(c, ref) {
    const checks = [];
    if (c.settings && c.settings.wb && c.settings.wb.available) checks.push(csDiffers(c, "wb", ref));
    if (c.shiftAvailable) checks.push(csDiffers(c, "shift", ref));
    if (c.settings && c.settings.style && c.settings.style.available) checks.push(csDiffers(c, "style", ref));
    if (c.styleDetail) checks.push(csStyleDetailDiffers(c));
    const n = checks.filter(Boolean).length;
    return n === 0 ? "" : n === checks.length ? "diff" : "partial";
  }
  function csHasQuality(c) { const q = c.settings && c.settings.quality; return !!(q && q.available && q.choices && q.choices.length); }
  function csShowsQuality(c) { const q = c.settings && c.settings.quality; return !!(q && q.available); }
  function csHasAspect(c) { const a = c.settings && c.settings.aspect; return !!(a && a.available); }
  function csCanChangeAspect(c) { const a = c.settings && c.settings.aspect; return !!(a && a.available && a.choices && a.choices.length); }

  // Célula de "All cameras": só os valores que todas as câmeras ajustáveis aceitam
  function csAllCell(k, cams) {
    const td = document.createElement("td");
    td.className = "cs-cell" + (csIsPending("*", COL_KEYS[k] || [k]) ? " applying" : "");
    const labels = new Set(cams.map((c) => csLabel(c, k)).filter((l) => l !== null));
    const same = labels.size === 1;
    if (k === "focus") {
      const af = camSettings.filter((c) => c.settings.focus && c.settings.focus.available && !c.focusManual).length;
      td.appendChild(af ? csText("AF on " + af, "warn", "Autofocus is on in " + plural(af, "camera", "cameras") + ". Turn the lens switch to MF.")
                        : csText("All MF", "ok"));
      return td;
    }
    if (!cams.length) { td.appendChild(csText("—", "na")); return td; }
    if (k === "shift") {
      if (!cams.every((c) => c.shiftAvailable)) { td.appendChild(csText("—", "na", "Not available on every camera")); return td; }
      const one = (key) => (new Set(cams.map((c) => c[key])).size === 1 ? cams[0][key] : null);
      td.appendChild(shiftPair(one("shiftAB"), one("shiftGM"), (v) => csSet("*", "shiftab", v), (v) => csSet("*", "shiftgm", v), false));
      return td;
    }
    if (k === "color") {
      td.classList.add("cs-color");
      const refs = csStyleDetailRefs();
      const anyDiff = ["wb", "style"].some((key) => new Set(cams.map((c) => csLabel(c, key)).filter((l) => l !== null)).size > 1)
        || (cams.some((c) => c.shiftAvailable) && new Set(cams.filter((c) => c.shiftAvailable).map((c) => c.shiftAB + "/" + c.shiftGM)).size > 1)
        || STYLE_DETAILS.some(([, , f]) => refs[f] !== null);
      const wbs = new Set(cams.map((c) => csLabel(c, "wb")).filter((l) => l !== null)), sts = new Set(cams.map((c) => csLabel(c, "style")).filter((l) => l !== null));
      td.appendChild(csStyleButton("*", anyDiff ? "partial" : "", null));
      td.appendChild(csColorSummary(wbs.size === 1 ? [...wbs][0] : wbs.size ? "Different" : null, sts.size === 1 ? [...sts][0] : sts.size ? "Different" : null,
        wbs.size > 1, sts.size > 1 || STYLE_DETAILS.some(([, , f]) => refs[f] !== null)));
      return td;
    }
    if (k === "wb") {
      // Os predefinidos que todas aceitam e, se todas aceitarem, o atalho de Kelvin
      // (a SL3 e a T7, por exemplo, não têm Kelvin)
      const wbs = cams.map((c) => c.settings.wb).filter((w) => w && w.available);
      const wbText = (c) => (c.settings.wb.value === 9 ? c.kelvin + " K" : c.settings.wb.label);
      if (!wbs.length || wbs.some((w) => !w.choices.length)) {
        td.appendChild(csText("—", "na", "Not changeable on every camera"));
        return td;
      }
      const accepted = (v) => wbs.every((w) => w.choices.some(([x]) => x === v));
      let options = wbs[0].choices.filter(([v]) => v !== 9 && accepted(v)).map(([v, l]) => [String(v), l]);
      if (accepted(9)) options = options.concat(KELVINS.map((kv) => ["k" + kv, kv + " K"]));
      if (!options.length) { td.appendChild(csText("—", "na", "The cameras have no white balance in common")); return td; }
      let current = "";
      const first = cams.find((c) => c.settings.wb && c.settings.wb.available);
      if (same) {
        current = first.settings.wb.value === 9 ? "k" + first.kelvin : String(first.settings.wb.value);
        if (!options.some(([x]) => x === current)) current = "";
      }
      if (!current) options.unshift(["", same ? wbText(first) : "Different", true]);
      td.appendChild(csSelect(options, current, (v) => {
        if (v.startsWith("k")) csSet("*", "kelvin", +v.slice(1));
        else csSet("*", "wb", +v);
      }, same ? "" : "diff"));
      return td;
    }
    // Format e Ratio: câmeras que não aceitam mudar pelo USB ficam de fora; a mudança vai às outras
    if (k === "quality" || k === "aspect") {
      const can = cams.filter((c) => c.settings[k] && c.settings[k].available && c.settings[k].choices.length);
      const fixedNames = cams.filter((c) => c.settings[k] && c.settings[k].available && !c.settings[k].choices.length).map((c) => c.camera);
      if (!can.length) { td.appendChild(csText(same && labels.size ? [...labels][0] : "—", "na" + (same ? "" : " diff"), "No camera allows changing this over USB. Change it in the camera menus.")); return td; }
      const lists = can.map((c) => c.settings[k].choices);
      const common = lists[0].filter(([v]) => lists.every((l) => l.some(([x]) => x === v)));
      if (!common.length) { td.appendChild(csText("—", "na", "The cameras have no value in common")); return td; }
      const options = common.map(([v, l]) => [String(v), l]);
      let current = "";
      if (same) { const v = String(can[0].settings[k].value); if (options.some(([x]) => x === v)) current = v; }
      if (!current) options.unshift(["", same ? [...labels][0] : "Different", true]);
      const sel = csSelect(options, current, (v) => can.forEach((c) => { if (c.settings[k].value !== +v) csSet(c.camera, k, +v); }), same ? "" : "diff");
      if (fixedNames.length) sel.title = fixedNames.join(", ") + (fixedNames.length === 1 ? " does" : " do") + " not allow changing this over USB; the change goes to the other cameras.";
      td.appendChild(sel);
      return td;
    }
    const lists = cams.filter((c) => c.settings[k] && c.settings[k].available).map((c) => c.settings[k].choices);
    // Alguma câmera não deixa mudar agora: "—" tracejado (não dá para aplicar em todas)
    if (!lists.length || lists.some((l) => !l.length)) {
      const fixed = cams.filter((c) => !(c.settings[k] && c.settings[k].available && c.settings[k].choices.length)).map((c) => c.camera);
      td.appendChild(csText("—", "na", "Not changeable on every camera" + (fixed.length ? " (" + fixed.join(", ") + " does not allow it now)" : "")));
      return td;
    }
    const common = lists[0].filter(([v]) => lists.every((l) => l.some(([x]) => x === v)));
    if (!common.length) { td.appendChild(csText("—", "na", "The cameras have no value in common")); return td; }
    const options = common.map(([v, l]) => [String(v), k === "iso" ? isoText(l) : l]);
    let current = "";
    if (same) {
      const v = String(cams.find((c) => c.settings[k] && c.settings[k].available).settings[k].value);
      if (options.some(([x]) => x === v)) current = v;
    }
    if (!current) options.unshift(["", same ? [...labels][0] : "Different", true]);
    td.appendChild(csSelect(options, current, (v) => csSet("*", k, +v), same ? "" : "diff"));
    return td;
  }

  // Redesenha, mas não com uma lista aberta (a lista fecharia sozinha): espera sair dela
  function csRender() {
    // Só espera com a lista do app aberta (redesenhar sumiria com ela). Com o foco numa caixa,
    // redesenha já: o foco volta para o mesmo lugar (antes esperava o foco sair, e com o teclado
    // o valor novo não aparecia até sair da caixa)
    if (selectMenu) { csRenderLater = true; return; }
    csRenderLater = false;
    renderCamSettings();
  }
  $("csBody").addEventListener("focusout", () => { if (csRenderLater) setTimeout(csRender, 0); });
  // Teclado: o foco saiu da caixa do ± (e do botão dela): fecha a caixa
  document.addEventListener("focusin", (e) => {
    if (!csStylePop) return;
    const pop = $("csStylePop"), t = e.target;
    if ((pop && pop.contains(t)) || (t.closest && t.closest(".cs-more")) || (selectMenu && selectMenu.contains(t))) return;
    csStylePop = null; renderStylePop();
  });

  // Posição de um controle na tabela: linha (entre as linhas com controles), coluna e ordem na célula
  function csControls(td) { return [...td.querySelectorAll("select, button, input")]; }
  function csRows() { const t = $("csBody").querySelector("table.cs"); return t ? [...t.querySelectorAll("tr")].filter((tr) => tr.querySelector("select, button, input")) : []; }
  function csPos(node) {
    if (!node || !$("csBody").contains(node)) return null;
    const td = node.closest("td"), tr = node.closest("tr");
    if (!td || !tr) return null;
    return { r: csRows().indexOf(tr), c: [...tr.children].indexOf(td), k: csControls(td).indexOf(node) };
  }
  function csAt(pos) {
    const tr = csRows()[pos.r];
    const td = tr && tr.children[pos.c];
    if (!td) return null;
    const list = csControls(td);
    return list[Math.min(Math.max(0, pos.k), list.length - 1)] || null;
  }
  // ↑ ↓ num controle da tabela (com a lista fechada): a mesma coluna na câmera de cima/de baixo
  document.addEventListener("keydown", (e) => {
    if (selectMenu || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    const pop = $("csStylePop");
    if (pop && pop.contains(document.activeElement)) {
      // Caixa do ±: ↑ ↓ andam entre as listas dela (Enter abre a lista)
      e.preventDefault(); e.stopImmediatePropagation();
      const list = [...pop.querySelectorAll("select")].filter((x) => !x.disabled);
      const t = list[list.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1)];
      if (t) t.focus();
      return;
    }
    const pos = csPos(document.activeElement);
    if (!pos) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const rows = csRows();
    for (let r = pos.r + (e.key === "ArrowDown" ? 1 : -1); r >= 0 && r < rows.length; r += (e.key === "ArrowDown" ? 1 : -1)) {
      const t = csAt({ r, c: pos.c, k: pos.k });
      if (t && !t.disabled) { t.focus(); return; }
    }
  }, true);
  // As etiquetas de uma câmera no Camera settings: as normais (MF) ficam à vista; os avisos vão todos para um alerta
  // (triângulo âmbar) que, com o mouse em cima, com um clique ou com o foco do teclado, abre a lista inteira.
  let csTagPop = null;
  function csTagPopClose() { if (csTagPop) { csTagPop.remove(); csTagPop = null; } }
  function csNameTags(cell, tags) {
    const make = (t) => { const q = el("span", "cs-focus-tag" + (t.warn ? " warn" : ""), t.text); if (t.title) q.title = t.title; return q; };
    const warns = tags.filter((t) => t.warn);
    tags.filter((t) => !t.warn).forEach((t) => cell.appendChild(make(t)));
    if (!warns.length) return;
    // Um alerta só (o triângulo âmbar), com um aviso ou com vários; a lista abre nele (decisão do dono, 2026-11-22,
    // opção C; antes: o primeiro aviso à vista e um contador "+N")
    const more = document.createElement("button");
    more.type = "button";
    more.className = "cs-tag-more";
    more.innerHTML = '<svg viewBox="0 0 16 14" width="16" height="14" aria-hidden="true"><path d="M8 1 L15 13 H1 Z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 5.5 V9 M8 10.6 V11.4" stroke="currentColor" stroke-width="1.6"/></svg>';
    more.dataset.count = String(warns.length);
    more.setAttribute("aria-label", plural(warns.length, "warning", "warnings") + ": " + warns.map((t) => t.text).join(", "));
    let pinned = false;
    const open = () => {
      csTagPopClose();
      const pop = el("div", "cs-tag-pop");
      pop.appendChild(el("b", "", plural(warns.length, "warning", "warnings")));
      warns.forEach((t) => { const row = el("div", "cs-tag-pop-row"); row.appendChild(make(t)); if (t.title) row.appendChild(el("span", "", t.title)); pop.appendChild(row); });
      document.body.appendChild(pop);
      const r = more.getBoundingClientRect(), h = pop.offsetHeight, w = pop.offsetWidth;
      pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right + 8)) + "px";
      pop.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, r.top - 8)) + "px";
      pop.addEventListener("mouseleave", () => { if (!pinned) csTagPopClose(); });
      csTagPop = pop;
    };
    more.addEventListener("mouseenter", () => { if (!pinned) open(); });
    more.addEventListener("mouseleave", (e) => { if (!pinned && !(csTagPop && csTagPop.contains(e.relatedTarget))) csTagPopClose(); });
    more.addEventListener("focus", () => { if (!csTagPop) open(); });
    more.addEventListener("blur", () => { pinned = false; csTagPopClose(); });
    more.addEventListener("click", (e) => { e.stopPropagation(); pinned = !pinned; if (pinned) open(); else csTagPopClose(); });
    more.addEventListener("keydown", (e) => { if (e.key === "Escape" && csTagPop) { e.stopPropagation(); pinned = false; csTagPopClose(); } });
    cell.appendChild(more);
  }
  function renderCamSettings() {
    csTagPopClose();
    const body = $("csBody");
    const scroll = body.scrollTop;
    // O foco (teclado) estava na tabela: volta para a mesma linha/coluna depois de redesenhar
    const was = csPos(document.activeElement);
    if (was) setTimeout(() => { const t = csAt(was); if (t && !body.contains(document.activeElement)) t.focus({ preventScroll: true }); }, 0);
    body.innerHTML = "";
    const copy = $("csCopy");
    copy.innerHTML = "";
    if (!camSettings.length) {
      body.appendChild(el("div", "cs-empty", "No camera connected."));
      copy.disabled = true;
      return;
    }
    const ref = csReference();
    const adjustable = camSettings.filter((c) => c.adjustable);
    const table = document.createElement("table");
    table.className = "cs";
    const head = document.createElement("tr");
    head.appendChild(document.createElement("th"));
    CS_COLS.forEach(([, label]) => head.appendChild(el("th", "", label)));
    const thead = document.createElement("thead");  // (o grupo inteiro fica preso, com fundo: sem fresta acima das colunas)
    thead.appendChild(head);
    table.appendChild(thead);

    const all = document.createElement("tr");
    all.className = "all";
    const allName = el("td", "name", "All cameras");
    const afOn = camSettings.filter((c) => c.adjustable && c.settings.focus && c.settings.focus.available && !c.focusManual);
    if (afOn.length) { const tag = el("span", "cs-focus-tag warn", "AF on " + afOn.length); tag.title = "Autofocus on: " + afOn.map((c) => c.camera).join(", ") + ". Turn the lens switch to MF."; allName.appendChild(tag); }
    allName.appendChild(el("small", "", "applies to every camera"));
    all.appendChild(allName);
    CS_COLS.forEach(([k]) => all.appendChild(csAllCell(k, adjustable)));
    table.appendChild(all);

    camSettings.forEach((c) => {
      const tr = document.createElement("tr");
      const name = el("td", "name", pad(c.order) + " " + c.camera);
      // Etiquetas ao lado do nome. Foco (só leitura): MF verde; AF âmbar com o aviso. Avisos em âmbar: aparece o
      // primeiro e, havendo mais, um contador ("+3") que abre a lista inteira (decisão do dono, 2026-11-17, opção B).
      const tags = [];
      const f = c.settings && c.settings.focus;
      if (f && f.available) tags.push({ text: c.focusManual ? "MF" : f.label, warn: !c.focusManual,
        title: c.focusManual ? "Manual focus" : "Autofocus is on. Turn the lens switch to MF so the camera fires without delay." });
      // Câmera simulada com comportamento de propósito (ex.: a 02 entrega sempre 16:9)
      if (c.quirk) tags.push({ text: "always 16:9", warn: true, title: c.quirk });
      // Etiquetas de mentira (STILLPOINT_FAKE_TAGS, só câmeras simuladas): para ver a tela com muitos avisos
      ["zoom changed", "moved", "low battery", "card almost full", "lens cap on", "overheating", "firmware old", "clock not set"].slice(0, c.testTags || 0)
        .forEach((t) => tags.push({ text: t, warn: true, title: "Test tag (STILLPOINT_FAKE_TAGS): not a real warning." }));
      csNameTags(name, tags);
      name.appendChild(el("small", "", c.model + (c.mode ? " · " + c.mode : "")));
      tr.appendChild(name);
      if (!c.adjustable) {
        tr.className = "locked";
        const msg = el("td", "msg", "⚠  " + (c.reason || "Settings can only be changed on the camera."));
        msg.colSpan = CS_COLS.length;
        tr.appendChild(msg);
        table.appendChild(tr);
        return;
      }
      CS_COLS.forEach(([k]) => tr.appendChild(csCell(c, k, ref)));
      table.appendChild(tr);
      const drive = c.settings.drive;
      const driveNote = drive && drive.available && !isSingleShot(drive.value)
        ? "The camera is on " + drive.label + " and did not accept single shooting. Set it to single shooting on the camera." : "";
      const noteText = [c.reason, driveNote].filter(Boolean).join(" ");
      if (noteText) {
        tr.classList.add("has-note");
        const note = document.createElement("tr");
        note.className = "note";
        note.appendChild(document.createElement("td"));
        const td = el("td", "", "⚠  " + noteText);
        td.colSpan = CS_COLS.length;
        note.appendChild(td);
        table.appendChild(note);
      }
    });
    // Teclado: o Tab passa só pela linha "All cameras"; nas linhas das câmeras chega-se com ↑ ↓
    table.querySelectorAll("tr:not(.all) select, tr:not(.all) button, tr:not(.all) input").forEach((x) => { x.tabIndex = -1; });
    body.appendChild(table);
    // A linha "All cameras" gruda logo abaixo do cabeçalho, na altura real dele (um valor fixo deixava uma fresta
    // por onde as linhas de trás apareciam)
    csStickAllRow();
    body.scrollTop = scroll;
    renderStylePop();

    copy.disabled = adjustable.length < 2;
    copy.appendChild(new Option("Choose…", ""));
    adjustable.forEach((c) => copy.appendChild(new Option(pad(c.order) + " " + c.camera, c.camera)));
    copy.value = "";
  }

  // Deixa todas as câmeras iguais a uma escolhida
  // Retrato das configurações de cada câmera (para desfazer o "Copy from camera")
  function csSnapshot() {
    const keys = ["iso", "tv", "av", "expcomp", "metering", "style", "quality", "aspect", "wb"];
    return camSettings.filter((c) => c.adjustable).map((c) => {
      const snap = { camera: c.camera, values: {} };
      keys.forEach((k) => { const st = c.settings[k]; if (st && st.available && st.choices.length) snap.values[k] = st.value; });
      if (snap.values.wb === 9) snap.values.kelvin = c.kelvin;
      if (c.shiftAvailable) { snap.values.shiftab = c.shiftAB; snap.values.shiftgm = c.shiftGM; }
      if (c.styleDetail) STYLE_DETAILS.forEach(([key, , f]) => { snap.values[key] = c[f]; });
      return snap;
    });
  }
  // only: { keys, camera } — volta só esses ajustes (e só essa câmera); sem only, tudo o que mudou
  function csRestore(snapshot, only) {
    const wasRecording = csRecord; csRecord = false;
    try { csRestoreNow(snapshot, only); } finally { csRecord = wasRecording; }
    return true;
  }
  function csRestoreNow(snapshot, only) {
    const live = csSnapshot();
    snapshot.forEach((snap) => {
      if (only && only.camera && only.camera !== "*" && only.camera !== snap.camera) return;
      const now = live.find((x) => x.camera === snap.camera);
      if (!now) return;
      Object.keys(snap.values).forEach((k) => {
        if (k === "kelvin") return;
        if (only && only.keys && !only.keys.includes(k)) return;
        const kelvinOff = k === "wb" && snap.values.wb === 9 && now.values.kelvin !== snap.values.kelvin;
        if (snap.values[k] === now.values[k] && !kelvinOff) return;
        if (k === "wb" && snap.values.wb === 9) csSet(snap.camera, "kelvin", snap.values.kelvin);
        else csSet(snap.camera, k, snap.values[k]);
      });
    });
    return true;
  }
  // Ajustes que andam juntos: o balanço de branco com a temperatura; o estilo com os seus ajustes
  function csKeyGroup(key) {
    if (key === "wb" || key === "kelvin") return ["wb", "kelvin"];
    if (key === "style") return ["style", "contrast", "saturation", "colortone"];
    return [key];
  }
  function copyFromCamera(name, silent) {
    const before = csSnapshot();
    csRecord = false;
    try { copyFromCameraNow(name); } finally { csRecord = true; }
    if (silent) return true;
    recordAction({ label: "Copy settings from " + name, camera: true, undo: () => csRestore(before), redo: () => copyFromCamera(name, true) });  // redo roda com csRecord desligado dentro de copyFromCamera
    return true;
  }
  function copyFromCameraNow(name) {
    const c = camSettings.find((x) => x.camera === name);
    if (!c) return;
    ["iso", "tv", "av", "expcomp", "metering", "style", "quality"].forEach((k) => {
      const st = c.settings[k];
      if (st && st.available && st.choices.length) csSet("*", k, st.value);
    });
    // Proporção: só para as câmeras que aceitam mudar (a de origem pode ser uma fixa)
    if (csHasAspect(c)) camSettings.filter((x) => x.adjustable && x.camera !== name && csCanChangeAspect(x) && x.settings.aspect.value !== c.settings.aspect.value)
      .forEach((x) => csSet(x.camera, "aspect", c.settings.aspect.value));
    const wb = c.settings.wb;
    if (wb && wb.available && wb.choices.length) {
      if (wb.value === 9) csSet("*", "kelvin", c.kelvin);
      else csSet("*", "wb", wb.value);
    }
    if (c.shiftAvailable) { csSet("*", "shiftab", c.shiftAB); csSet("*", "shiftgm", c.shiftGM); }
    // Ajustes do Picture Style (Contrast, Saturation, Color tone): depois do estilo (cada
    // estilo guarda os seus). Com a calibração da cartela, cada modelo recebe o valor que
    // o deixa parecido com a câmera escolhida (o mesmo que o Match faria).
    if (c.styleDetail) {
      camSettings.filter((x) => x.adjustable && x.styleDetail && x.camera !== name).forEach((x) => {
        STYLE_DETAILS.forEach(([key, , f]) => {
          const v = Math.max(-4, Math.min(4, c[f] - csChartAdjust(c, f) + csChartAdjust(x, f)));
          const styleChanges = (c.settings.style && c.settings.style.value) !== (x.settings.style && x.settings.style.value);
          if (v !== x[f] || styleChanges) csSet(x.camera, key, v);
        });
      });
    }
    toast("Copying the settings of " + name + " to the other cameras");
  }

  // ----- Test shot: dispara todas as câmeras (fotos temporárias, como no "Reorder by
  // photo") para conferir lado a lado. Com "Match automatically", o app também muda as
  // câmeras para ficarem parecidas (até 5 fotos) e mostra as últimas. -----
  function csTakeTest(skipIsoCheck, skipMeteringCheck) {
    if (csTest.capturing) {  // o botão virou "Cancel"
      if (csTest.cancelling) return;
      csTest.cancelling = true;
      window.cancelTest();
      csGallery.message("Cancelling");
      csWaitSet("Cancelling", 0, 0);
      updateButtons();
      return;
    }
    const connected = cameras.filter((c) => c.connected).length;
    if (busy || !connected) return;
    const match = $("csAuto").checked && connected >= 2;  // csAuto: ligado só pela janela Match automatically
    // ISO em Auto: o brilho não tem como ser igualado; avisa antes de começar
    const isoAuto = camSettings.filter((c) => c.adjustable && c.settings.iso && c.settings.iso.available && c.settings.iso.value === 0).map((c) => c.camera);
    if (match && isoAuto.length && skipIsoCheck !== true) {
      dialog("ISO is on Auto",
        (isoAuto.length === 1 ? isoAuto[0] + " has" : isoAuto.join(", ") + " have") + " ISO on Auto, so each camera picks its own brightness and the app cannot match it. " +
        "Set an ISO first (for example in All cameras), or continue to match only the color.",
        [{ label: "Cancel" }, { label: "Continue anyway", primary: true, onClick: () => csTakeTest(true) }]);
      return;
    }
    // Metering diferente entre câmeras (etapa 18): em modos automáticos cada uma mede o brilho de um
    // jeito e o Match não iguala; a pessoa escolhe pôr todas no mesmo modo ou seguir assim
    if (match && skipMeteringCheck !== true) {
      const withMetering = camSettings.filter((c) => c.adjustable && c.settings.metering && c.settings.metering.available);
      const modes = new Map();
      withMetering.forEach((c) => { const m = c.settings.metering; if (!modes.has(m.value)) modes.set(m.value, { label: m.label, cams: [] }); modes.get(m.value).cams.push(c.camera); });
      if (modes.size > 1) {
        const [topValue, top] = [...modes.entries()].sort((a, b) => b[1].cams.length - a[1].cams.length)[0];
        const list = [...modes.values()].map((m) => m.label + ": " + m.cams.join(", ")).join(" · ");
        dialog("Metering modes differ",
          "The cameras measure light differently (" + list + "). In automatic modes this changes the brightness each camera picks, so the match may not line up. " +
          "Set every camera to " + top.label + ", or keep them as they are?",
          [{ label: "Cancel" }, { label: "Keep as they are", onClick: () => csTakeTest(true, true) },
           { label: "Set all to " + top.label, primary: true, onClick: () => { csSet("*", "metering", topValue); csWhenIdle(() => csTakeTest(true, true)); } }]);
        return;
      }
    }
    csTest.capturing = true;
    csTest.cancelling = false;
    csTest.has = false;
    csTest.mode = match ? "match" : "test";
    $("camSettingsOverlay").querySelector(".cs-sheet").classList.add("capturing");
    $("csTestBox").classList.remove("hidden", "has-photos");
    csSetZoom(false);
    csSetCollapsed(false);
    csGallery.setItems([]);
    csGallery.setHead(match ? "Test shot · matching" : "Test shot", "");
    csGallery.message("Taking a photo with each camera");
    // A tela de espera (forma B) no Test shot simples; o Match automatically tem as mensagens dele
    csTest.wait = null;
    $("csTestBox").classList.toggle("waiting", !match);
    csWaitSet("Taking a photo with each camera", 0, 0);
    csTest.before = match ? csSnapshot() : null;  // para desfazer o Match automatically de uma vez
    // Refinar (atalho do 3 Review): bit 512 e, no quinto valor, os valores propostos de cada câmera (ver csMatchRefine)
    const refine = match ? matchWin.refineSpec : null;
    matchWin.refineSpec = null;
    if (match) window.autoMatch(intValue(ui.downloadWait, 1, 10), $("csCard").checked ? 1 : 0, csMatchFlags() | (refine ? 512 : 0), csMatchTargets() || "", refine || "");
    else window.takeOrderPhotos(intValue(ui.downloadWait, 1, 10));
  }
  // ----- Match automatically em três passos (decisão do dono, 2026-11-01): 1 Choose (o que igualar),
  // 2 Test shot (até 5 fotos; nada muda nas câmeras: no fim elas voltam ao "antes"), 3 Review (tabela
  // por câmera + fotos antes/depois; só o Apply mexe nas câmeras; um ⌘Z desfaz tudo) -----
  const MATCH_ITEMS = [
    ["exposure", 1, "Shutter, aperture, exposure comp.", "same value on every camera", "set"],
    ["iso", 2, "ISO", "same value on every camera", "set"],
    ["wb", 8, "White balance", "a common white balance", "set"],
    ["style", 32, "Picture Style", "same style and adjustments", "set"],
    ["format", 64, "Format", "same size and file format", "set"],
    ["aspect", 128, "Aspect ratio", "to the cameras that cannot change it", "set"],
    ["brightness", 4, "Brightness", "ISO fine-tune, measured in the test shot", "measure"],
    ["color", 16, "Color", "WB fine-tune, measured in the test shot", "measure"],
  ];
  const matchWin = { step: 0, choices: null, result: null, cam: null, mode: "split", split: 50, playing: 0, dir: 1, picked: new Set(), before: null, targets: {}, undo: [], redo: [] };
  // Desfazer dentro da janela (⌘Z / Ctrl+Z nos passos 1 e 3): caixas marcadas e valores escolhidos
  function csMatchHistoryActive() { return !$("csMatch").classList.contains("hidden") && (matchWin.step === 1 || matchWin.step === 3) && $("dialogOverlay").classList.contains("hidden"); }
  function csMatchRecord(label, undo, redo) { matchWin.undo.push({ label, undo, redo }); if (matchWin.undo.length > 50) matchWin.undo.shift(); matchWin.redo.length = 0; }
  function csMatchUndo() {
    const a = matchWin.undo.pop();
    if (!a) { toast("Nothing to undo", TOAST_MS, { silent: true }); return; }
    a.undo(); matchWin.redo.push(a);
    toast("Undo: " + a.label, TOAST_MS, { kind: "undo" });
  }
  function csMatchRedo() {
    const a = matchWin.redo.pop();
    if (!a) { toast("Nothing to redo", TOAST_MS, { silent: true }); return; }
    a.redo(); matchWin.undo.push(a);
    toast("Redo: " + a.label, TOAST_MS, { kind: "redo" });
  }
  // Valores de "Set the same value on every camera" (decisão do dono, 2026-11-02): o passo 1 já calcula o
  // valor que o Match poria em todas, mostra e deixa trocar. A regra é a mesma do núcleo (auto_match.cpp):
  // shutter/aperture/exp. comp./ISO: o valor mais perto da média (em stops) que todas aceitam; Picture
  // Style: o mais comum (nunca Auto); Format e Ratio: o das câmeras que não aceitam mudar, senão o mais
  // comum; White balance: Daylight e a foto de teste escolhe o predefinido comum mais perto, ou um fixo.
  const MATCH_SET_KEYS = { exposure: [["tv", "Shutter"], ["av", "Aperture"], ["expcomp", "Exp. comp."]], iso: [["iso", "ISO"]],
    wb: [["wb", "White balance"]], style: [["style", "Picture Style"]], format: [["quality", "Format"]], aspect: [["aspect", "Aspect ratio"]] };
  // Escala de luz da Canon (8 = 1 stop); null: sem valor fixo (ISO Auto, Bulb...)
  function csLightUnits(key, code) {
    if (key === "iso") return code === 0 ? null : code;
    if (key === "tv") return code < 0x10 ? null : code;
    if (key === "av") return code < 0x08 || code === 0x85 ? null : code;
    if (key === "expcomp") return code < 0 || code > 0xFF ? null : code >= 0x80 ? code - 256 : code;
    return null;
  }
  // Proposta para uma configuração: { options: [[valor, rótulo]], value, note } ou null (nada a igualar)
  function csMatchPropose(key) {
    const cams = camSettings.filter((c) => c.adjustable && c.settings[key] && c.settings[key].available);
    const can = cams.filter((c) => c.settings[key].choices.length);
    if (can.length < 2 && !(key === "quality" || key === "aspect")) return null;
    if (!can.length) return null;
    const accepted = (v) => can.every((c) => c.settings[key].choices.some(([x]) => x === v));
    const label = (v) => { const ch = can.map((c) => c.settings[key].choices.find(([x]) => x === v)).find(Boolean); return ch ? (key === "iso" ? isoText(ch[1]) : ch[1]) : String(v); };
    if (key === "wb") {
      const options = [["auto", "Let the test shot choose"]];
      can[0].settings.wb.choices.filter(([v]) => v !== 9 && v !== 0 && v !== 23 && accepted(v)).forEach(([v, l]) => options.push([String(v), l]));
      if (accepted(9)) KELVINS.forEach((kv) => options.push(["k" + kv, kv + " K"]));
      return { options, value: "auto", note: "Starts at Daylight; the test shot picks the common white balance closest to the scene" };
    }
    if (key === "style") {
      const common = can[0].settings.style.choices.filter(([v]) => v !== 0x87 && accepted(v));
      if (!common.length) return { options: [["", "No style in common", true]], value: "", note: "" };
      const counts = new Map();
      can.forEach((c) => { const v = c.settings.style.value; if (v !== 0x87) counts.set(v, (counts.get(v) || 0) + 1); });
      let best = null, n = 0;
      can.forEach((c) => { const v = c.settings.style.value; if (v !== 0x87 && counts.get(v) > n && accepted(v)) { n = counts.get(v); best = v; } });
      if (best === null) best = accepted(0x81) ? 0x81 : common[0][0];
      const same = can.every((c) => c.settings.style.value === can[0].settings.style.value) && can[0].settings.style.value !== 0x87;
      return { options: common.map(([v, l]) => [String(v), l]), value: String(best), note: same ? "Already the same on every camera" : "The most common style; Auto is never used" };
    }
    if (key === "quality" || key === "aspect") {
      const fixed = cams.filter((c) => !c.settings[key].choices.length);
      const fixedValues = new Set(fixed.map((c) => c.settings[key].value));
      let target = null, note = "";
      if (fixed.length && fixedValues.size === 1) { target = [...fixedValues][0]; note = "The value of " + plural(fixed.length, "camera", "cameras") + " that cannot change it (" + fixed.map((c) => c.camera).join(", ") + ")"; }
      else {
        if (fixed.length) note = fixed.map((c) => c.camera).join(", ") + ": cannot be changed from the app and disagree. Set it in their menus.";
        else note = "The most common value";
        const counts = new Map();
        cams.forEach((c) => counts.set(c.settings[key].value, (counts.get(c.settings[key].value) || 0) + 1));
        let n = 0;
        cams.forEach((c) => { const v = c.settings[key].value; if (counts.get(v) > n) { n = counts.get(v); target = v; } });
      }
      const union = [];
      can.forEach((c) => c.settings[key].choices.forEach(([v, l]) => { if (!union.some(([x]) => x === v)) union.push([v, l]); }));
      const options = union.map(([v, l]) => [String(v), l + (accepted(v) ? "" : " (not on every camera)")]);
      if (target !== null && !union.some(([v]) => v === target)) options.unshift([String(target), label(target) + " (no camera can change to it)", true]);
      if (cams.every((c) => c.settings[key].value === cams[0].settings[key].value)) note = "Already the same on every camera";
      return { options, value: String(target), note };
    }
    // Escala de luz: a média do que as câmeras usam, no valor mais perto que todas aceitam
    const common = can[0].settings[key].choices.filter(([v]) => csLightUnits(key, v) !== null && accepted(v));
    if (!common.length) return { options: [["", "No value in common: each camera goes to its closest", true]], value: "", note: "" };
    let sum = 0, n = 0;
    can.forEach((c) => { const u = csLightUnits(key, c.settings[key].value); if (u !== null) { sum += u; n++; } });
    const same = can.every((c) => c.settings[key].value === can[0].settings[key].value);
    let best = common[0][0], err = 1e9;
    if (n) { const avg = sum / n; common.forEach(([v]) => { const e = Math.abs(csLightUnits(key, v) - avg); if (e < err - 1e-9) { err = e; best = v; } }); }
    return { options: common.map(([v]) => [String(v), label(v)]), value: String(best), note: same ? "Already the same on every camera" : n ? "Closest to the average of the cameras" : "" };
  }
  // Os valores do passo 1 para o núcleo: "tv=93 av=40 wb=1" ("kelvin=5200" para temperatura; sem wb = a foto escolhe)
  function csMatchTargets() {
    const c = csMatchChoices(), out = [];
    Object.keys(MATCH_SET_KEYS).forEach((item) => {
      if (!c[item]) return;
      MATCH_SET_KEYS[item].forEach(([key]) => {
        const p = csMatchPropose(key);
        if (!p) return;
        let v = matchWin.targets[key] !== undefined && p.options.some(([x, , d]) => x === matchWin.targets[key] && !d) ? matchWin.targets[key] : p.value;
        if (v === "" || v === "auto") return;
        if (key === "wb" && v.startsWith("k")) out.push("kelvin=" + v.slice(1));
        else out.push(key + "=" + v);
      });
    });
    return out.join(" ");
  }
  function csMatchChoices() {
    if (matchWin.choices) return matchWin.choices;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem("stillpoint.matchChoices") || "null"); } catch (e) {}
    matchWin.choices = Object.assign({ exposure: true, iso: true, wb: true, style: true, format: true, aspect: true, brightness: true, color: true }, saved || {});
    matchWin.choices.grayCard = false;  // o cartão cinza começa desligado a cada abertura (decisão do dono, 2026-11-02)
    return matchWin.choices;
  }
  function csMatchSaveChoices() { try { const c = Object.assign({}, csMatchChoices()); delete c.grayCard; localStorage.setItem("stillpoint.matchChoices", JSON.stringify(c)); } catch (e) {} }
  function csMatchFlags() {
    const c = csMatchChoices();
    return MATCH_ITEMS.reduce((f, [key, bit]) => f | (c[key] ? bit : 0), 0) | 256;
  }
  function csMatchSetStep(n) {
    matchWin.step = n;
    [1, 2, 3].forEach((k) => $("csStep" + k).classList.toggle("on", k === n));
    $("csMatchBack").classList.toggle("hidden", n !== 3);
    if (n !== 3) $("csMatchRefine").classList.add("hidden");
    $("csMatchKeep").classList.toggle("hidden", n !== 3);
    $("csMatchCancel").classList.toggle("hidden", n === 3);
    $("csMatchGo").textContent = n === 1 ? "Take the test shot" : n === 2 ? "Cancel the test shot" : "Apply";
    $("csMatchGo").classList.toggle("btn-primary", n !== 2);
    $("csMatchGo").classList.toggle("btn-secondary", n === 2);
  }
  function csMatchOpen() {
    if (busy || csTest.capturing) return;
    const connected = cameras.filter((c) => c.connected).length;
    if (connected < 2) { toast("Match automatically needs at least two connected cameras.", 6000, { warn: true }); return; }
    matchWin.result = null; matchWin.picked = new Set(); matchWin.before = null; matchWin.targets = {};  // valores: recalculados a cada abertura
    matchWin.undo = []; matchWin.redo = [];
    $("csMatch").classList.remove("hidden");
    $("camSettingsOverlay").querySelector(".cs-sheet").classList.add("matching");
    csMatchRenderChoose();
  }
  // Calibração aberta de dentro do Match: no fim (ou ao desistir), a janela Match volta ao passo 1
  function csMatchReturn() {
    if (!matchWin.returnAfterChart) return;
    matchWin.returnAfterChart = false;
    if (!$("camSettingsOverlay").classList.contains("hidden")) csMatchOpen();
  }
  // Esc na tela cheia da prévia do Match automatically: só sai da tela cheia (na janela, antes dos outros Esc)
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !matchWin.full || $("csMatch").classList.contains("hidden") || !$("dialogOverlay").classList.contains("hidden")) return;
    e.preventDefault(); e.stopImmediatePropagation();
    matchWin.full = false; csMatchRenderReview();
  }, true);
  function csMatchClose() {
    matchWin.full = false;
    csMatchStopPlay();
    $("csMatch").classList.add("hidden");
    $("camSettingsOverlay").querySelector(".cs-sheet").classList.remove("matching");
    matchWin.step = 0;
    $("csAuto").checked = false;
  }
  function csMatchRenderChoose() {
    csMatchSetStep(1);
    $("csMatchBody").className = "cs-match-body choose";
    $("csMatchSub").textContent = "Choose what the app may change. The test shot fires every camera (the photos are not kept: up to 5 until the cameras agree, plus one with the result); nothing changes on the cameras before you review it in step 3.";
    const c = csMatchChoices();
    const body = $("csMatchBody");
    body.innerHTML = "";
    const grid = el("div", "cs-match-grid");
    const col = (title) => { const d = el("div", "cs-match-col"); d.appendChild(el("div", "cs-match-coltitle", title)); grid.appendChild(d); return d; };
    const left = col("Set the same value on every camera"), right = col("Measure in the test shot and fine-tune each camera");
    // Cada item como as saídas do Export sessions: caixa do app, título, explicação e o resumo à direita.
    // Nos itens "Set", o valor que o app poria em todas, já calculado, numa lista para trocar.
    const item = (checked, label, hint, sum, onChange, keys) => {
      const row = el("div", "cs-match-row" + (checked ? " on" : "") + (keys ? " has-vals" : ""));
      const box = document.createElement("input"); box.type = "checkbox"; box.className = "cs-check"; box.checked = checked;
      box.addEventListener("change", () => {
        row.classList.toggle("on", box.checked); onChange(box.checked);
        const v = box.checked;
        csMatchRecord(label + (v ? " on" : " off"), () => { onChange(!v); csMatchRenderChoose(); }, () => { onChange(v); csMatchRenderChoose(); });
      });
      // A linha inteira marca/desmarca, menos as listas de valor
      row.addEventListener("click", (e) => { if (e.target === box || (e.target.closest && e.target.closest(".cs-match-vals"))) return; box.checked = !box.checked; box.dispatchEvent(new Event("change")); });
      const name = el("span", "cs-match-name");
      const hintEl = el("span", "cs-match-hint", hint);
      name.append(el("b", "cs-match-label", label), hintEl);
      if (keys) {
        // A explicação vira o porquê do valor ("Closest to the average…"); com mais de um valor, cada um com o nome
        const vals = el("div", "cs-match-vals");
        const notes = [];
        keys.forEach(([key, title]) => {
          const p = csMatchPropose(key);
          const pair = el("label", "cs-match-val");
          pair.title = title;
          if (!p) { pair.appendChild(csText("—", "na", "Not changeable from the app on at least two cameras")); vals.appendChild(pair); return; }
          const chosen = matchWin.targets[key] !== undefined && p.options.some(([x, , d]) => x === matchWin.targets[key] && !d) ? matchWin.targets[key] : p.value;
          const sel = csSelect(p.options, chosen, (v) => {
            const prev = matchWin.targets[key];
            const text = (x) => (p.options.find(([o]) => o === x) || ["", x])[1];
            const set = (x) => { if (x === undefined) delete matchWin.targets[key]; else matchWin.targets[key] = x; csMatchRenderChoose(); };
            set(v);
            csMatchRecord(title + " → " + text(v), () => set(prev), () => set(v));
          }, "match-val" + (chosen !== p.value ? " mine" : ""));
          sel.title = chosen !== p.value ? "Your choice (the app would pick " + (p.options.find(([x]) => x === p.value) || ["", "—"])[1] + ")" : p.note;
          pair.appendChild(sel);
          vals.appendChild(pair);
          if (chosen !== p.value) notes.push(title + ": your choice");
          else if (p.note && !notes.includes(p.note)) notes.push(p.note);
        });
        if (notes.length) hintEl.textContent = notes.join(" · ");
        // Layout G (decisão do dono, 2026-11-02): uma linha por item, as listas à direita no lugar do "Set"
        vals.classList.add("aside"); if (keys.length > 1) vals.classList.add("multi"); row.append(box, name, vals); return row;
      }
      row.append(box, name, el("span", "cs-match-sum", sum));
      return row;
    };
    MATCH_ITEMS.forEach(([key, , label, hint, kind]) => {
      (kind === "set" ? left : right).appendChild(item(!!c[key], label, hint, kind === "set" ? "Set" : "Measured", (v) => { c[key] = v; csMatchSaveChoices(); csMatchCount(); }, kind === "set" ? MATCH_SET_KEYS[key] : null));
    });
    right.appendChild(item(!!c.grayCard, "Use the gray card", "the app measures only the card; you check where it is after the first photo", "Option", (v) => { c.grayCard = v; csMatchSaveChoices(); }));
    // Modelos misturados (decisão do dono, 2026-11-02, opção A): bloco "Camera models" na coluna da direita.
    // Sem calibração da cartela: aviso âmbar com "Calibrate with chart"; calibrados: uma linha com "Recalibrate".
    // O botão do rodapé do Camera settings continua.
    {
      const styleCams = camSettings.filter((c) => c.adjustable && c.styleDetail && cameras.some((x) => x.name === c.camera && x.connected));
      const models = [...new Set(styleCams.map((c) => c.model))];
      const missing = models.filter((m) => !styleCams.some((c) => c.model === m && c.chart));
      if (models.length > 1) {
        right.appendChild(el("div", "cs-match-coltitle cs-match-models", "Camera models"));
        const warn = el("div", "cs-match-info" + (missing.length ? " warn" : " done"));
        const b = el("button", "btn btn-secondary btn-small", missing.length ? "Calibrate with chart" : "Recalibrate"); b.type = "button";
        // A janela Match fica atrás da explicação; só sai quando a calibração começa (Start) e volta no fim
        b.addEventListener("click", () => { matchWin.returnAfterChart = true; csChartIntro(() => { matchWin.returnAfterChart = false; }); });
        const text = el("span", "", missing.length
          ? (missing.length === models.length ? models : missing).map(shortModel).join(" and ") + (missing.length === 1 ? " has" : " have") + " not been calibrated with the chart. Without it, Contrast, Saturation and Color tone only get the same value on every camera, and different models may still look a little different. It is done once per camera model."
          : models.map(shortModel).join(" and ") + " are calibrated with the chart: Match automatically uses it for Contrast, Saturation and Color tone.");
        warn.append(text, b);
        right.appendChild(warn);
      }
    }
    body.appendChild(grid);
    csMatchCount();
  }
  function csMatchCount() {
    if (matchWin.step !== 1) return;
    const c = csMatchChoices();
    const n = MATCH_ITEMS.filter(([key]) => c[key]).length;
    $("csMatchNote").textContent = n + " of " + MATCH_ITEMS.length + " settings selected";
    $("csMatchGo").disabled = n === 0;
  }
  // Atalho do 3 Review (layout S1, escolha do dono, 2026-11-28): quando o Match parou com câmeras ainda um pouco
  // diferentes (nota "still a little different"), refina só essas, a partir dos valores já propostos. Sem teto: pode
  // ser usado quantas vezes a pessoa quiser.
  const STILL_DIFFERENT = /still a little different/i;
  function csMatchRefine() {
    const e = matchWin.result, cams = matchWin.refineCams || [];
    if (!e || !cams.length || csTest.capturing) return;
    const lines = placedCameras().filter((c) => c.connected).map((cam) => {
      const ch = (e.changes || []).find((x) => x.camera === cam.name);
      return cam.name + "\t" + (cams.includes(cam.name) ? "1" : "0") + "\t" + ((ch && ch.apply) || []).map(([key, value]) => key + "=" + value).join(" ");
    });
    matchWin.refineSpec = lines.join("\n");
    // As observações das câmeras que não vão ser refinadas (e as gerais) continuam valendo: a rodada de refino não
    // passa por elas e não as repetiria
    matchWin.keepNotes = (e.notes || []).filter((n) => !cams.some((name) => n.indexOf(name + ": ") === 0));
    log("Match automatically: refining " + plural(cams.length, "camera", "cameras"), "tech", cams.join(", "));
    csMatchStopPlay();
    csMatchStart(true);
  }
  function csMatchStart(refining) {
    csMatchSetStep(2);
    $("csMatchBody").className = "cs-match-body progress";
    $("csMatchSub").textContent = refining === true ? "Refining the cameras that are still a little different. The cameras go back to how they were before you review."
      : "Taking test photos. The cameras are changed only to measure; they go back to how they were before you review.";
    $("csMatchNote").textContent = "";
    $("csMatchGo").disabled = false;
    const body = $("csMatchBody");
    body.innerHTML = "";
    const box = el("div", "cs-match-progress");
    box.appendChild(el("div", "cs-match-stage", "Taking a photo with each camera"));
    const bar = el("div", "cs-match-bar"); bar.appendChild(el("div", "cs-match-bar-fill")); box.appendChild(bar);
    box.appendChild(el("div", "cs-match-shot", ""));
    body.appendChild(box);
    if (refining !== true) matchWin.before = csSnapshot();
    $("csAuto").checked = true;
    $("csCard").checked = !!csMatchChoices().grayCard;
    csTakeTest();
  }
  function csMatchProgress(e) {
    if (matchWin.step !== 2) return;
    const stage = $("csMatchBody").querySelector(".cs-match-stage"), fill = $("csMatchBody").querySelector(".cs-match-bar-fill"), shot = $("csMatchBody").querySelector(".cs-match-shot");
    if (stage) stage.textContent = e.stage;
    if (fill) fill.style.width = Math.round((e.shot / Math.max(1, e.shots)) * 100) + "%";
    if (shot) shot.textContent = "Photo " + e.shot + " of up to " + e.shots;
  }
  // Passo 3: o resultado veio, as câmeras já voltaram ao "antes"
  function csMatchReview(e) {
    if (matchWin.keepNotes) { if (e.ok && e.matched) e.notes = [...new Set((e.notes || []).concat(matchWin.keepNotes))]; matchWin.keepNotes = null; }
    const notes = e.notes || [];
    matchWin.result = e;
    if (!e.ok || !e.matched) {
      dialog(e.matched ? "Matching did not finish" : "Not matched automatically", [e.error || "Try again."].concat(notes).join("\n\n"), [{ label: "OK", primary: true }]);
      log("Match automatically did not finish", "warn", e.error);
      csMatchClose();
      return;
    }
    const changes = e.changes || [];
    // Proporção real de cada foto contra a informada (Parte 2 da Proporção): fica para a tabela do Camera settings
    csTest.ratios = {};
    (e.ratios || []).forEach((r) => { csTest.ratios[r.camera] = r; });
    csGallery.refreshMarks();
    const wrong = (e.ratios || []).filter((r) => r.differs);
    if (wrong.length) log("Aspect ratio: " + wrong.map((r) => r.camera + " shot " + r.shot + " but reports " + r.reported).join(" · "), "warn");
    matchWin.picked = new Set(changes.map((c) => c.camera));
    matchWin.cam = changes.length ? changes[0].camera : (placedCameras()[0] || {}).name;
    csMatchSetStep(3);
    matchWin.revealCtrls = true;
    $("csMatchBody").className = "cs-match-body review";
    $("csMatchSub").textContent = changes.length
      ? plural(changes.length, "camera would change", "cameras would change") + " · nothing has been changed on the cameras yet"
      : "The cameras already look alike. Nothing to change.";
    csMatchRenderReview();
    if (e.debugFolder) log("Debug data saved", "tech", e.debugFolder);
  }
  // Fotos do teste: a primeira sessão é o "antes", a última o "depois"
  function csMatchSessions() {
    const list = (csTest.sessions || []).slice().sort((a, b) => (a.name < b.name ? -1 : 1));
    return { before: list[0] || null, after: list[list.length - 1] || null };
  }
  function csMatchPhoto(session, camName, size) {
    if (!session) return Promise.resolve(null);
    const photos = session.photos.filter((p) => p.camera === camName);
    const pick = photos.find((p) => /\.jpe?g$/i.test(p.file)) || photos.find((p) => p.previewable) || photos[0];
    if (!pick) return Promise.resolve(null);
    return orderPhoto(session.name, pick.file, size);
  }
  function csMatchRenderReview() {
    const e = matchWin.result;
    const changes = e.changes || [];
    const body = $("csMatchBody");
    body.innerHTML = "";
    const wrap = el("div", "cs-review");
    // Tabela: uma linha por câmera
    const table = el("div", "cs-review-table");
    const head = el("div", "cs-review-head");
    const allBox = document.createElement("input"); allBox.type = "checkbox"; allBox.className = "cs-check"; allBox.setAttribute("aria-label", "All cameras");
    const syncAll = () => { const n = changes.filter((c) => matchWin.picked.has(c.camera)).length; allBox.checked = changes.length > 0 && n === changes.length; allBox.indeterminate = n > 0 && n < changes.length; };
    syncAll();
    allBox.disabled = !changes.length;
    allBox.addEventListener("click", (ev) => ev.stopPropagation());
    allBox.addEventListener("change", () => {
      const prev = new Set(matchWin.picked), next = new Set(allBox.checked ? changes.map((c) => c.camera) : []);
      matchWin.picked = next; csMatchRenderReview();
      csMatchRecord(allBox.checked ? "Apply to all cameras" : "Apply to no camera", () => { matchWin.picked = new Set(prev); csMatchRenderReview(); }, () => { matchWin.picked = new Set(next); csMatchRenderReview(); });
    });
    head.append(allBox, el("span", "", "Camera"), el("span", "", "Changes"), el("span", "cs-review-th-after", "After"));
    table.appendChild(head);
    const rowsBox = el("div", "cs-review-rows");  // as linhas rolam aqui dentro; a prévia à direita não cresce com elas
    table.appendChild(rowsBox);
    const { before, after } = csMatchSessions();
    // Observações do Match (EM AVALIAÇÃO pelo dono, 2026-11-27: ele quer ver quais são antes de decidir se ficam): as
    // que começam com o nome de uma câmera vão para a linha dela; as outras (várias câmeras, ou gerais) ficam embaixo
    const camNames = placedCameras().map((c) => c.name), camNotes = {}, otherNotes = [];
    // (decisão do dono, 2026-11-28: nada de faixa de texto na tabela; tudo dentro da caixa da etiqueta. A observação
    // que cita várias câmeras entra na etiqueta de cada uma delas, com o texto inteiro; a que não cita nenhuma fica
    // numa etiqueta no cabeçalho da tabela)
    [...new Set(e.notes || [])].forEach((n) => {
      const who = camNames.find((name) => n.indexOf(name + ": ") === 0);
      if (who) { (camNotes[who] = camNotes[who] || []).push(n.slice(who.length + 2)); return; }
      const colon = n.indexOf(": "), listed = colon > 0 ? n.slice(0, colon).split(", ") : [];
      if (listed.length > 1 && listed.every((name) => camNames.includes(name))) listed.forEach((name) => (camNotes[name] = camNotes[name] || []).push(n));
      else otherNotes.push(n);
    });
    const noteChip = (ns) => {
      const chip = el("span", "cs-review-notechip"); chip.innerHTML = ALERT_SVG;
      chip.appendChild(el("span", "", plural(ns.length, "note", "notes")));
      chip.dataset.itip = ns.join("\n\n"); chip.setAttribute("role", "img"); chip.setAttribute("aria-label", ns.join(" ")); chip.tabIndex = 0;
      return chip;
    };
    matchWin.refineCams = Object.keys(camNotes).filter((name) => camNotes[name].some((n) => STILL_DIFFERENT.test(n)));
    $("csMatchRefine").textContent = "Refine " + plural(matchWin.refineCams.length, "camera", "cameras");
    $("csMatchRefine").classList.toggle("hidden", !matchWin.refineCams.length);
    placedCameras().filter((c) => c.connected).forEach((cam) => {
      const ch = changes.find((x) => x.camera === cam.name);
      const row = el("div", "cs-review-row" + (ch ? "" : " same") + (matchWin.cam === cam.name ? " current" : ""));
      row.tabIndex = matchWin.cam === cam.name ? 0 : -1;  // o Tab para uma vez na lista; ↑ ↓ andam pelas câmeras
      row.setAttribute("role", "option"); row.setAttribute("aria-selected", matchWin.cam === cam.name ? "true" : "false");
      const box = document.createElement("input"); box.type = "checkbox"; box.className = "cs-check"; box.tabIndex = -1;
      box.checked = !!ch && matchWin.picked.has(cam.name); box.disabled = !ch;
      box.setAttribute("aria-label", "Apply to " + cam.name);
      box.addEventListener("click", (ev) => ev.stopPropagation());
      const pick = (on) => { if (on) matchWin.picked.add(cam.name); else matchWin.picked.delete(cam.name); box.checked = on; syncAll(); csMatchFootNote(); csMatchSyncMinis(); };
      box.addEventListener("change", () => { const v = box.checked; pick(v); csMatchRecord("Apply to " + cam.name + (v ? " on" : " off"), () => { if (box.isConnected) pick(!v); else { if (v) matchWin.picked.delete(cam.name); else matchWin.picked.add(cam.name); csMatchRenderReview(); } }, () => { if (box.isConnected) pick(v); else { if (v) matchWin.picked.add(cam.name); else matchWin.picked.delete(cam.name); csMatchRenderReview(); } }); });
      const name = el("span", "cs-review-name"); name.append(el("b", "", pad(cam.order)), document.createTextNode(" " + cam.name));
      const list = el("span", "cs-review-changes");
      if (ch) ch.items.forEach(([what, from, to]) => { const it = el("span", "cs-review-change"); it.append(el("s", "", from), el("span", "to", to)); it.title = what; list.appendChild(it); });
      else list.appendChild(el("span", "cs-review-none", changes.length && cam.name === (changes[0] || {}).camera ? "reference" : "no change"));
      const ratio = csTest.ratios[cam.name];
      if (ratio && ratio.differs) {
        // Como na coluna Ratio da primeira tela do Camera settings (escolha do dono, 2026-11-27): a proporção em que a
        // foto saiu, em âmbar, e o triângulo de alerta com a explicação na caixa padrão; ficam junto do valor da
        // proporção quando ela está entre as mudanças, senão no fim da lista
        const w = el("span", "cs-review-ratio");
        w.appendChild(el("span", "cs-val shot-ratio", ratio.shot));
        const alert = el("span", "cs-ratio-alert"); alert.innerHTML = ALERT_SVG;
        const why = ratioWhy(ratio);
        alert.setAttribute("role", "img"); alert.setAttribute("aria-label", why); alert.dataset.itip = why; alert.tabIndex = 0;
        w.appendChild(alert);
        const at = [...list.querySelectorAll(".cs-review-change")].find((it) => /^\d+:\d+$/.test((it.querySelector(".to") || {}).textContent || ""));
        if (at) at.appendChild(w); else { w.insertBefore(el("span", "cs-review-ratio-now", ratio.reported), w.firstChild); list.appendChild(w); }
      }
      // Layout N1 (escolha do dono, 2026-11-27): na linha só a etiqueta âmbar com a quantidade; o texto na caixa padrão
      if ((camNotes[cam.name] || []).length) list.appendChild(noteChip(camNotes[cam.name].map((n) => n.charAt(0).toUpperCase() + n.slice(1))));
      const thumb = el("span", "cs-review-thumb" + (ch ? " changed" : "") + (ratio && ratio.differs ? " ratio-warn" : ""));
      csMatchPhoto(after, cam.name, 320).then((url) => { if (url) thumb.style.backgroundImage = "url(" + url + ")"; });
      row.append(box, name, list, thumb);
      row.addEventListener("click", () => { matchWin.cam = cam.name; csMatchRenderReview(); });
      row.matchBox = ch ? box : null;  // (teclado: ↑ ↓ e Espaço tratados no documento, antes do tratador do Camera settings)
      rowsBox.appendChild(row);
    });
    const tnote = el("div", "cs-review-tnote", "Click a row to see that camera on the right. Play runs the whole sequence, before and after at once. Untick a camera to keep it as it is.");
    // (a observação sem câmera vale para todas as câmeras do Match: a caixa diz quais são, decisão do dono, 2026-11-28)
    const allNames = placedCameras().filter((c) => c.connected).map((c) => c.name).join(", ");
    if (otherNotes.length) { const c = noteChip(otherNotes.map((n) => allNames + ": " + n)); c.classList.add("head"); const h = head.querySelector(".changes") || head.children[2] || head; h.appendChild(c); }
    table.appendChild(tnote);
    wrap.appendChild(table);
    // Fotos: a câmera escolhida, antes e depois
    const photos = el("div", "cs-review-photos");
    const top = el("div", "cs-review-top");
    const camLabel = el("span", "cs-review-cam", matchWin.cam || "");
    const ctrls = el("div", "cs-review-ctrls");
    const prev = button("", () => csMatchStep(-1), { icon: "left", title: "Previous camera" });
    const play = button("", () => csMatchTogglePlay(), { icon: matchWin.playing ? "pause" : "play", title: matchWin.playing ? "Pause" : "Play the sequence" });
    play.classList.add("cs-review-play");
    const next = button("", () => csMatchStep(1), { icon: "right", title: "Next camera" });
    // Velocidade: muda o texto e o ritmo do play no lugar, sem redesenhar a janela (os controles não piscam)
    const speed = el("span", "cs-review-speed");
    const showSpeed = () => { const v = PLAY_SPEEDS[speedIndex]; speed.textContent = (v % 1 === 0 ? v.toFixed(1) : String(v)) + "x"; slower.disabled = speedIndex === 0; faster.disabled = speedIndex === PLAY_SPEEDS.length - 1; };
    const setSpeed = (d) => { speedIndex = Math.max(0, Math.min(PLAY_SPEEDS.length - 1, speedIndex + d)); renderSpeed(); showSpeed(); csMatchRestartPlay(); };
    const slower = button("", () => setSpeed(-1), { icon: "minus", title: "Slower" });
    const faster = button("", () => setSpeed(1), { icon: "plus", title: "Faster" });
    showSpeed();
    const rev = el("label", "cs-review-rev log-option"); const revBox = document.createElement("input"); revBox.type = "checkbox"; revBox.checked = reverseLoop.checked;
    revBox.addEventListener("change", () => { reverseLoop.checked = revBox.checked; });
    rev.append(revBox, document.createTextNode(" Reverse loop"));
    ctrls.append(prev, play, next, el("span", "cs-review-speedlabel", "Speed"), slower, speed, faster, rev);
    // Os controles não arrastam a cortina nem viram a foto (Flip)
    ["pointerdown", "click"].forEach((t) => ctrls.addEventListener(t, (ev) => ev.stopPropagation()));
    const modes = el("div", "cs-review-modes");
    [["split", "Split"], ["side", "Side by side"], ["flip", "Flip"]].forEach(([m, label]) => {
      const b = el("button", "cs-review-mode" + (matchWin.mode === m ? " on" : ""), label); b.type = "button";
      b.addEventListener("click", () => { matchWin.mode = m; csMatchRenderReview(); });
      modes.appendChild(b);
    });
    top.append(camLabel, modes);
    photos.appendChild(top);
    const stage = el("div", "cs-review-stage " + matchWin.mode + (matchWin.playing ? " playing" : ""));
    const showCtrls = fadeControls(stage, ctrls);
    // Tela cheia da prévia (pedido do dono, 2026-11-27): botão no canto de cima à esquerda; sai pelo botão ou com Esc
    photos.classList.toggle("full", !!matchWin.full);
    {
      const fb = button("", () => { matchWin.full = !matchWin.full; csMatchRenderReview(); }, { icon: matchWin.full ? "shrink" : "expand", title: matchWin.full ? "Leave full screen (Esc)" : "Full screen", kind: "btn-secondary" });
      fb.classList.add("cs-review-full");
      ["pointerdown", "click", "dblclick"].forEach((t) => fb.addEventListener(t, (ev) => ev.stopPropagation()));
      stage.appendChild(fb);
    }
    if (matchWin.revealCtrls) { matchWin.revealCtrls = false; setTimeout(() => showCtrls(CTRLS_REVEAL_MS), 0); }  // ao chegar no passo 3, já aparecem
    const imgB = el("div", "cs-review-img before"), imgA = el("div", "cs-review-img after");
    imgB.appendChild(el("span", "cs-review-tag", "Before")); imgA.appendChild(el("span", "cs-review-tag on", "After"));
    const ch = changes.find((x) => x.camera === matchWin.cam);
    csMatchTags(imgB, imgA, ch);
    csMatchPhoto(before, matchWin.cam, 1600).then((url) => { if (url) imgB.style.backgroundImage = "url(" + url + ")"; });
    csMatchPhoto(after, matchWin.cam, 1600).then((url) => { if (url) imgA.style.backgroundImage = "url(" + url + ")"; });
    stage.prepend(imgB, imgA);
    if (matchWin.mode === "split") {
      imgA.style.clipPath = "inset(0 0 0 " + matchWin.split + "%)";
      const handle = el("div", "cs-review-handle"); handle.style.left = matchWin.split + "%";
      const knob = el("span", "cs-review-knob"); knob.innerHTML = icon("curtain", 16); handle.appendChild(knob);
      stage.appendChild(handle);
      let dragging = false;
      const move = (ev) => { const r = stage.getBoundingClientRect(); matchWin.split = Math.max(2, Math.min(98, ((ev.clientX - r.left) / r.width) * 100)); imgA.style.clipPath = "inset(0 0 0 " + matchWin.split + "%)"; handle.style.left = matchWin.split + "%"; };
      stage.addEventListener("pointerdown", (ev) => { ev.preventDefault(); dragging = true; stage.setPointerCapture(ev.pointerId); move(ev); });
      stage.addEventListener("pointermove", (ev) => { if (dragging) move(ev); });
      stage.addEventListener("pointerup", () => { dragging = false; });
      stage.addEventListener("pointercancel", () => { dragging = false; });
      stage.addEventListener("dblclick", () => { matchWin.split = 50; imgA.style.clipPath = "inset(0 0 0 50%)"; handle.style.left = "50%"; });  // dois cliques: cortina no centro
    } else if (matchWin.mode === "flip") {
      stage.classList.toggle("show-after", !!matchWin.flipAfter);
      stage.title = "Click to switch between before and after";
      stage.addEventListener("click", () => { matchWin.flipAfter = !matchWin.flipAfter; stage.classList.toggle("show-after", !!matchWin.flipAfter); });
    }
    photos.appendChild(stage);
    // Fileiras de miniaturas: antes e depois
    // Fileira de miniaturas: cada uma com a metade esquerda do "antes" e a direita do "depois";
    // fora do Tab (← → trocam de câmera, como na tela principal)
    const strip = el("div", "cs-review-strip");
    placedCameras().filter((c) => c.connected).forEach((cam) => {
      const chg = changes.some((x) => x.camera === cam.name);
      const t = el("button", "cs-review-mini" + (chg ? " changed" : "") + (matchWin.cam === cam.name ? " current" : "") + (chg && matchWin.picked.has(cam.name) ? "" : " off") + (csTest.ratios[cam.name] && csTest.ratios[cam.name].differs ? " ratio-warn" : "")); t.type = "button"; t.tabIndex = -1;
      t.title = cam.name + " · before (left) and after (right)"; t.setAttribute("aria-label", cam.name); t.dataset.cam = cam.name;
      const half = (cls) => { const h = el("span", "cs-review-half " + cls); t.appendChild(h); return h; };
      const hb = half("before"), ha = half("after");
      t.appendChild(el("span", "cs-review-minilabel", pad(cam.order)));
      csMatchPhoto(before, cam.name, 320).then((url) => { if (url) hb.style.backgroundImage = "url(" + url + ")"; });
      csMatchPhoto(after, cam.name, 320).then((url) => { if (url) ha.style.backgroundImage = "url(" + url + ")"; });
      t.addEventListener("click", () => { matchWin.cam = cam.name; csMatchRenderReview(); });
      strip.appendChild(t);
    });
    photos.appendChild(strip);
    wrap.appendChild(photos);
    body.appendChild(wrap);
    csMatchFootNote();
  }
  // Miniaturas: câmera desmarcada (ou sem mudança) mostra só o "antes", inteiro
  function csMatchSyncMinis() {
    const changes = (matchWin.result && matchWin.result.changes) || [];
    $("csMatchBody").querySelectorAll(".cs-review-mini").forEach((m) => { const n = m.dataset.cam; m.classList.toggle("off", !(changes.some((x) => x.camera === n) && matchWin.picked.has(n))); });
  }
  function csMatchFootNote() {
    const n = matchWin.picked.size;
    $("csMatchNote").textContent = "After Apply, one " + (upd.info && upd.info.os === "windows" ? "Ctrl+Z" : "⌘Z") + " brings every camera back.";
    $("csMatchGo").textContent = n ? "Apply to " + plural(n, "camera", "cameras") : "Apply";
    $("csMatchGo").disabled = n === 0;
  }
  // ‹ › e as setas: como na tela cheia da sessão, param o play e andam uma câmera (sem redesenhar a janela)
  function csMatchStep(d, focusRow) {
    const cams = placedCameras().filter((c) => c.connected).map((c) => c.name);
    const i = cams.indexOf(matchWin.cam);
    if (!cams.length) return;
    if (matchWin.playing) csMatchStopPlay();
    matchWin.cam = cams[(i + d + cams.length) % cams.length];
    csMatchSwapPhotos();
    const m = $("csMatchBody").querySelector(".cs-review-mini.current");
    if (m) m.scrollIntoView({ block: "nearest", inline: "nearest" });  // (o play não rola; ‹ › e as setas sim)
    if (focusRow) { const r = $("csMatchBody").querySelector(".cs-review-row.current"); if (r) r.focus({ preventScroll: false }); }
  }
  function csMatchPlayButton() {
    const b = $("csMatchBody").querySelector(".cs-review-play");
    if (!b) return;
    b.innerHTML = icon(matchWin.playing ? "pause" : "play");
    b.title = matchWin.playing ? "Pause" : "Play the sequence"; b.setAttribute("aria-label", b.title);
    // (tocando, as etiquetas "Before" e "After" de baixo somem; voltam ao pausar: pedido do dono, 2026-11-27)
    const st = $("csMatchBody").querySelector(".cs-review-stage"); if (st) st.classList.toggle("playing", !!matchWin.playing);
  }
  function csMatchStopPlay() { clearInterval(matchWin.playing); matchWin.playing = 0; csMatchPlayButton(); }
  function csMatchPlayTick() {
    const cams = placedCameras().filter((c) => c.connected).map((c) => c.name);
    if (cams.length < 2 || matchWin.step !== 3) { csMatchStopPlay(); return; }
    let i = cams.indexOf(matchWin.cam);
    if (!reverseLoop.checked) i = (i + 1) % cams.length;
    else { i += matchWin.dir; if (i >= cams.length) { matchWin.dir = -1; i = cams.length - 2; } else if (i < 0) { matchWin.dir = 1; i = 1; } }
    matchWin.cam = cams[i];
    csMatchSwapPhotos();
  }
  // Velocidade mudou no meio do play: continua, no ritmo novo
  function csMatchRestartPlay() { if (!matchWin.playing) return; clearInterval(matchWin.playing); matchWin.playing = setInterval(csMatchPlayTick, playInterval()); }
  function csMatchTogglePlay() {
    if (matchWin.playing) { csMatchStopPlay(); return; }
    if (!matchWin.dir) matchWin.dir = 1;  // (o sentido do vai-e-volta continua o de antes da pausa)
    matchWin.playing = setInterval(csMatchPlayTick, playInterval());
    csMatchPlayButton();
  }
  // Controles sobre uma prévia: aparecem quando o mouse se mexe sobre ela e somem 2 s depois de parado (ou ao
  // sair); em cima deles não somem; com o foco do teclado neles, ficam (CSS :focus-within). Clicar neles não
  // chega à prévia (não arrasta a cortina nem vira a foto).
  // No modo teatro do Export (Edit e Outputs; pedido do dono, 2026-11-27): o botão do teatro e a legenda da foto se
  // comportam como o painel de tocar: aparecem com o mouse e somem 2 s depois de ele parar (classe th-show; o
  // estilo só vale com o teatro ligado)
  function theaterFade(preview) {
    if (preview.dataset.thFade) return;
    preview.dataset.thFade = "1";
    let timer = 0;
    const show = () => { preview.classList.add("th-show"); clearTimeout(timer); timer = setTimeout(() => preview.classList.remove("th-show"), 2000); };
    preview.addEventListener("pointermove", show);
    preview.addEventListener("pointerenter", show);
    preview.addEventListener("pointerleave", () => { clearTimeout(timer); preview.classList.remove("th-show"); });
  }
  function fadeControls(stage, ctrls) {
    stage.appendChild(ctrls);
    let hideTimer = 0;
    // show(ms): mostra e some depois de ms parado (2 s pelo mouse; mais ao entrar na tela, para a pessoa ver que existem)
    const show = (ms) => { ctrls.classList.add("show"); clearTimeout(hideTimer); hideTimer = setTimeout(() => ctrls.classList.remove("show"), typeof ms === "number" ? ms : 2000); };
    stage.addEventListener("pointermove", () => show());
    stage.addEventListener("pointerenter", () => show());
    stage.addEventListener("pointerleave", () => { clearTimeout(hideTimer); ctrls.classList.remove("show"); });
    ctrls.addEventListener("pointermove", (ev) => { ev.stopPropagation(); ctrls.classList.add("show"); clearTimeout(hideTimer); });
    ["pointerdown", "click", "dblclick"].forEach((t) => ctrls.addEventListener(t, (ev) => ev.stopPropagation()));
    return show;
  }
  const CTRLS_REVEAL_MS = 4000;  // ao entrar na tela cheia / no passo 3: os controles já aparecem e ficam 4 s
  // Tocando: só as fotos trocam (sem redesenhar tudo a cada passo)
  // As etiquetas de baixo da prévia: os valores de antes e de depois da câmera que está na tela
  function csMatchTags(imgB, imgA, ch) {
    const b = imgB && imgB.querySelector(".cs-review-tag"), a = imgA && imgA.querySelector(".cs-review-tag");
    if (b) b.textContent = ch ? "Before · " + ch.items.map((i) => i[1]).join(" · ") : "Before";
    if (a) a.textContent = ch ? "After · " + ch.items.map((i) => i[2]).join(" · ") : "After";
  }
  function csMatchSwapPhotos() {
    const { before, after } = csMatchSessions();
    const body = $("csMatchBody");
    const imgB = body.querySelector(".cs-review-img.before"), imgA = body.querySelector(".cs-review-img.after");
    // (tocando, a câmera muda sem refazer a tela: as etiquetas acompanham, senão ao pausar mostravam os valores da
    // câmera em que o tocar começou; teste do dono, 2026-11-27)
    csMatchTags(imgB, imgA, ((matchWin.result || {}).changes || []).find((x) => x.camera === matchWin.cam));
    const label = body.querySelector(".cs-review-cam");
    if (label) label.textContent = matchWin.cam;
    body.querySelectorAll(".cs-review-row").forEach((r) => { const on = r.querySelector(".cs-review-name") && r.querySelector(".cs-review-name").textContent.trim().endsWith(matchWin.cam); r.classList.toggle("current", on); r.tabIndex = on ? 0 : -1; });
    body.querySelectorAll(".cs-review-mini").forEach((m) => m.classList.toggle("current", m.dataset.cam === matchWin.cam));
    csMatchPhoto(before, matchWin.cam, 1600).then((url) => { if (url && imgB) imgB.style.backgroundImage = "url(" + url + ")"; });
    csMatchPhoto(after, matchWin.cam, 1600).then((url) => { if (url && imgA) imgA.style.backgroundImage = "url(" + url + ")"; });
  }
  // Apply: só as câmeras marcadas; um passo no Desfazer para todas
  function csMatchApply() {
    const e = matchWin.result;
    if (!e) return;
    const chosen = (e.changes || []).filter((c) => matchWin.picked.has(c.camera));
    if (!chosen.length) return;
    const before = matchWin.before || csSnapshot();
    const applyAll = () => { csRecord = false; try { chosen.forEach((c) => (c.apply || []).forEach(([key, value]) => csSet(c.camera, key, value))); } finally { csRecord = true; } return true; };
    applyAll();
    recordAction({ label: "Match automatically (" + plural(chosen.length, "camera", "cameras") + ")", camera: true,
      undo: () => csRestore(before), redo: () => applyAll() });
    toast("Matched: " + plural(chosen.length, "camera", "cameras") + " changed");
    log("Match automatically: " + plural(chosen.length, "camera", "cameras") + " changed" + (chosen.length < (e.changes || []).length ? " (" + ((e.changes || []).length - chosen.length) + " kept as they were)" : ""), "ok");
    csMatchClose();
  }
  $("csMatchBtn").addEventListener("click", csMatchOpen);
  $("csMatchCancel").addEventListener("click", () => { if (csTest.capturing && !csTest.cancelling) csTakeTest(); csMatchClose(); });
  $("csMatchBack").addEventListener("click", () => { csMatchStopPlay(); csMatchRenderChoose(); });
  $("csMatchRefine").addEventListener("click", csMatchRefine);
  $("csMatchKeep").addEventListener("click", () => { log("Match automatically: result not applied", "ok"); csMatchClose(); });
  $("csMatchGo").addEventListener("click", () => {
    if (matchWin.step === 1) csMatchStart();
    else if (matchWin.step === 2) { if (csTest.capturing && !csTest.cancelling) csTakeTest(); }
    else if (matchWin.step === 3) csMatchApply();
  });
  // Sair no meio (Esc, clique fora, Done): no passo 2 e no 3 pergunta antes (decisão do dono, 2026-11-02)
  function csMatchLeave(then) {
    if (matchWin.step === 2)
      dialog("Leave Match automatically?", "The test shot is still running. Leaving cancels it and the cameras stay as they were.",
        [{ label: "Keep matching" }, { label: "Leave and cancel", primary: true, onClick: then }]);
    else if (matchWin.step === 3)
      dialog("Leave without applying?", "The result has not been applied to the cameras yet. You can still apply it, or discard the changes.",
        [{ label: "Stay" }, { label: "Leave without applying", primary: true, onClick: then }]);
    else then();
  }
  document.addEventListener("keydown", (e) => {
    // Passo 3 pelo teclado (aqui, na captura: o tratador do Camera settings para as teclas): ← → trocam de
    // câmera; na linha da lista, ↑ ↓ também e Espaço marca/desmarca a câmera
    if (matchWin.step === 3 && !$("csMatch").classList.contains("hidden") && $("dialogOverlay").classList.contains("hidden") && !selectMenu && !openMenu) {
      const onRow = e.target.classList && e.target.classList.contains("cs-review-row");
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && e.target.tagName !== "SELECT") {
        e.preventDefault(); e.stopImmediatePropagation();
        csMatchStep(e.key === "ArrowLeft" ? -1 : 1, onRow);
        return;
      }
      if (onRow && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault(); e.stopImmediatePropagation();
        csMatchStep(e.key === "ArrowUp" ? -1 : 1, true);
        return;
      }
      if (onRow && (e.key === " " || e.key === "Enter")) {
        e.preventDefault(); e.stopImmediatePropagation();
        const box = e.target.matchBox;
        if (box) { box.checked = !box.checked; box.dispatchEvent(new Event("change")); }
        return;
      }
    }
    // Enter numa caixa de marcar da janela (passo 1 e cabeçalho do passo 3): marca/desmarca, como o Espaço
    if (!$("csMatch").classList.contains("hidden") && e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type === "checkbox" && $("csMatch").contains(e.target) && $("dialogOverlay").classList.contains("hidden")) {
      e.preventDefault(); e.stopImmediatePropagation();
      e.target.click();
      return;
    }
    if (e.key !== "Escape" || $("csMatch").classList.contains("hidden") || csCardOpen() || selectMenu || !$("dialogOverlay").classList.contains("hidden")) return;
    e.preventDefault(); e.stopImmediatePropagation();
    csMatchLeave(() => {
      if (matchWin.step === 2) { if (csTest.capturing && !csTest.cancelling) csTakeTest(); }
      csMatchClose();
    });
  }, true);

  // ----- Cartão cinza: o app achou o cartão em cada foto; a pessoa confere ou clica nele -----
  const csCard = { regions: {}, mode: "card", quads: {}, moved: {} };
  function csCardHide() { $("csCardPick").classList.add("hidden"); }
  function csCardOpen() { return !$("csCardPick").classList.contains("hidden"); }
  function csCardBox(tile, r) {
    const box = tile.querySelector(".cs-card-box");
    const label = tile.querySelector(".cs-card-label");
    const found = r && r.found;
    box.style.display = found ? "" : "none";
    if (found) {
      box.style.left = (r.x0 * 100) + "%";
      box.style.top = (r.y0 * 100) + "%";
      box.style.width = ((r.x1 - r.x0) * 100) + "%";
      box.style.height = ((r.y1 - r.y0) * 100) + "%";
    }
    label.textContent = tile.dataset.title + (found ? "" : " · not found, click the card");
    label.classList.toggle("missing", !found);
  }
  function csCardStatus() {
    if (csCard.mode === "chart") return csChartStatus();
    const all = Object.keys(csCard.regions);
    const found = all.filter((k) => csCard.regions[k] && csCard.regions[k].found).length;
    $("csCardStatus").textContent = found + " of " + all.length + " cameras with the card marked";
    $("csCardContinue").disabled = found < 2;
  }
  function csCardShow(list, regions) {
    csCard.mode = "card";
    $("csCardTitle").textContent = "Gray card";
    $("csCardText").textContent = "Check that the box is on the gray card in every photo. If it is wrong or missing, click the card in that photo, or drag to draw a box over it.";
    const session = (list || [])[0];
    csCard.regions = {};
    regions.forEach((r) => { csCard.regions[r.camera] = r; });
    const grid = $("csCardGrid");
    grid.innerHTML = "";
    placedCameras().filter((c) => c.connected && csCard.regions[c.name]).forEach((cam) => {
      const photos = session ? session.photos.filter((p) => p.camera === cam.name) : [];
      const pick = photos.find((p) => /\.jpe?g$/i.test(p.file)) || photos.find((p) => p.previewable);
      const tile = document.createElement("div");
      tile.className = "cs-card-tile";
      tile.dataset.title = shortModel(cam.model) + " · " + cam.name;
      tile.innerHTML = '<div class="cs-card-photo"><img alt=""><div class="cs-card-box"></div></div><div class="cs-card-label"></div>';
      const img = tile.querySelector("img");
      if (session && pick) orderPhoto(session.name, pick.file, 900).then((url) => { if (url) img.src = url; });
      // Clicar: o app acha o cartão em volta do ponto. Arrastar: a pessoa desenha a área.
      img.draggable = false;
      const photoEl = tile.querySelector(".cs-card-photo");
      const at = (e) => {
        const rect = img.getBoundingClientRect();
        return { x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
                 y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)), ok: rect.width > 0 && rect.height > 0 };
      };
      const apply = (r) => {
        if (!r) return;
        csCard.regions[cam.name] = r;
        csCardBox(tile, r);
        csCardStatus();
      };
      let drag = null;
      photoEl.addEventListener("dragstart", (e) => e.preventDefault());
      photoEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const p = at(e);
        if (!p.ok) return;
        drag = { x0: p.x, y0: p.y, sx: e.clientX, sy: e.clientY, moved: false };
        photoEl.setPointerCapture(e.pointerId);
      });
      photoEl.addEventListener("pointermove", (e) => {
        if (!drag) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
        drag.moved = true;
        const p = at(e);
        csCardBox(tile, { found: true, x0: Math.min(drag.x0, p.x), y0: Math.min(drag.y0, p.y), x1: Math.max(drag.x0, p.x), y1: Math.max(drag.y0, p.y) });
      });
      const finish = (e) => {
        if (!drag) return;
        const d = drag;
        drag = null;
        const p = at(e);
        const k = (v) => String(Math.round(v * 1000));
        if (!d.moved) {
          Promise.resolve(window.grayCardFind(cam.name, k(p.x), k(p.y))).then(apply);
          return;
        }
        const x0 = Math.min(d.x0, p.x), y0 = Math.min(d.y0, p.y), x1 = Math.max(d.x0, p.x), y1 = Math.max(d.y0, p.y);
        if (x1 - x0 < 0.005 || y1 - y0 < 0.005) { csCardBox(tile, csCard.regions[cam.name]); return; }
        Promise.resolve(window.grayCardSet(cam.name, k(x0), k(y0), k(x1), k(y1))).then((r) => apply(r || csCard.regions[cam.name]));
      };
      photoEl.addEventListener("pointerup", finish);
      photoEl.addEventListener("pointercancel", () => { drag = null; csCardBox(tile, csCard.regions[cam.name]); });
      grid.appendChild(tile);
      csCardBox(tile, csCard.regions[cam.name]);
    });
    csCardStatus();
    csSetZoom(false);
    $("csCardSkip").classList.remove("hidden");
    $("csCardPick").classList.remove("hidden");
    csGallery.message("Waiting for you to check the gray card");
  }
  $("csCardContinue").addEventListener("click", () => {
    csCardHide();
    csGallery.message(csCard.mode === "chart" ? "Calibrating with the chart" : "Matching with the gray card");
    window.grayCardConfirm(0);
  });
  // Desistir do cartão no meio: o Match segue medindo a foto inteira
  $("csCardSkip").addEventListener("click", () => {
    csCardHide();
    csGallery.message("Matching without the gray card");
    log("Gray card skipped: matching with the whole photo", "ok");
    window.grayCardConfirm(1);
  });

  // ----- Cartela de cores: o app achou as 4 marcas; a pessoa confere ou arrasta os cantos -----
  // Cantos na ordem da cartela: 0 em cima à esquerda (o da bolinha), 1 em cima à direita,
  // 2 embaixo à direita, 3 embaixo à esquerda
  function csChartDraw(tile, q) {
    const svg = tile.querySelector("svg");
    const pts = [0, 1, 2, 3].map((k) => (q.x[k] * 100) + "," + (q.y[k] * 100)).join(" ");
    svg.querySelector("polygon").setAttribute("points", pts);
    tile.querySelectorAll(".cs-chart-handle").forEach((h, k) => {
      h.style.left = (q.x[k] * 100) + "%";
      h.style.top = (q.y[k] * 100) + "%";
    });
    const marked = q.found || csCard.moved[tile.dataset.camera];
    const label = tile.querySelector(".cs-card-label");
    label.textContent = tile.dataset.title + (marked ? "" : " · not found, drag the 4 dots onto the 4 corner marks");
    label.classList.toggle("missing", !marked);
    tile.classList.toggle("unmarked", !marked);
  }
  function csChartStatus() {
    const all = Object.keys(csCard.quads);
    const marked = all.filter((k) => csCard.quads[k].found || csCard.moved[k]).length;
    $("csCardStatus").textContent = marked + " of " + all.length + " cameras with the chart marked";
    $("csCardContinue").disabled = marked < 2;
  }
  function csChartShow(list, quads) {
    csCard.mode = "chart";
    csCard.quads = {};
    csCard.moved = {};
    quads.forEach((q) => { csCard.quads[q.camera] = q; });
    $("csCardTitle").textContent = "Chart";
    $("csCardText").textContent = "Check that the 4 dots are on the centers of the 4 corner marks in every photo. Dot 1 goes on the mark next to the small black dot. To fix one, drag it (or click where it should go).";
    const session = (list || [])[0];
    const grid = $("csCardGrid");
    grid.innerHTML = "";
    placedCameras().filter((c) => c.connected && csCard.quads[c.name]).forEach((cam) => {
      const photos = session ? session.photos.filter((p) => p.camera === cam.name) : [];
      const pick = photos.find((p) => /\.jpe?g$/i.test(p.file)) || photos.find((p) => p.previewable);
      const tile = document.createElement("div");
      tile.className = "cs-card-tile cs-chart-tile";
      tile.dataset.title = shortModel(cam.model) + " · " + cam.name;
      tile.dataset.camera = cam.name;
      tile.innerHTML = '<div class="cs-card-photo"><img alt="">' +
        '<svg class="cs-chart-lines" viewBox="0 0 100 100" preserveAspectRatio="none"><polygon></polygon></svg>' +
        [1, 2, 3, 4].map((n) => '<span class="cs-chart-handle' + (n === 1 ? " first" : "") + '">' + n + "</span>").join("") +
        '</div><div class="cs-card-label"></div>';
      const img = tile.querySelector("img");
      img.draggable = false;
      if (session && pick) orderPhoto(session.name, pick.file, 900).then((url) => { if (url) img.src = url; });
      const photoEl = tile.querySelector(".cs-card-photo");
      const at = (e) => {
        const rect = img.getBoundingClientRect();
        return { x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
                 y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)), ok: rect.width > 0 && rect.height > 0 };
      };
      let drag = -1;
      photoEl.addEventListener("dragstart", (e) => e.preventDefault());
      photoEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const p = at(e);
        if (!p.ok) return;
        const q = csCard.quads[cam.name];
        // O canto pego (ou o mais perto do clique) vai para onde está o ponteiro
        const handle = e.target.closest(".cs-chart-handle");
        drag = handle ? [...tile.querySelectorAll(".cs-chart-handle")].indexOf(handle)
                      : [0, 1, 2, 3].reduce((best, k) => (Math.hypot(q.x[k] - p.x, q.y[k] - p.y) < Math.hypot(q.x[best] - p.x, q.y[best] - p.y) ? k : best), 0);
        if (!handle) { q.x[drag] = p.x; q.y[drag] = p.y; csChartDraw(tile, q); }
        photoEl.setPointerCapture(e.pointerId);
      });
      photoEl.addEventListener("pointermove", (e) => {
        if (drag < 0) return;
        const p = at(e);
        const q = csCard.quads[cam.name];
        q.x[drag] = p.x;
        q.y[drag] = p.y;
        csChartDraw(tile, q);
      });
      const finish = () => {
        if (drag < 0) return;
        drag = -1;
        const q = csCard.quads[cam.name];
        csCard.moved[cam.name] = true;
        const args = [cam.name];
        for (let k = 0; k < 4; k++) args.push(String(Math.round(q.x[k] * 1000)), String(Math.round(q.y[k] * 1000)));
        Promise.resolve(window.chartSetQuad(...args)).then(() => { csChartDraw(tile, q); csChartStatus(); });
      };
      photoEl.addEventListener("pointerup", finish);
      photoEl.addEventListener("pointercancel", finish);
      grid.appendChild(tile);
      csChartDraw(tile, csCard.quads[cam.name]);
    });
    csChartStatus();
    csSetZoom(false);
    $("csCardSkip").classList.add("hidden");  // (a cartela não tem "pular")
    $("csCardPick").classList.remove("hidden");
    csGallery.message("Waiting for you to check the chart");
  }

  // Botão "Calibrate with chart": instruções, abrir a cartela e começar
  // onCancel: chamado se a pessoa desistir antes de começar (o Match reabre, se veio de lá)
  function csChartIntro(onCancel) {
    const cams = camSettings.filter((c) => c.adjustable && c.styleDetail && cameras.some((x) => x.name === c.camera && x.connected));
    const models = new Set(cams.map((c) => c.model));
    if (models.size < 2) {
      dialog("Calibrate with chart",
        "This compares camera models, so it needs at least two different models connected whose Picture Style can be changed from the app (for example, an SL3 and a T7).\n\n" +
        "Cameras of the same model already look alike: Match automatically is enough for them.",
        [{ label: "Open chart", link: true, onClick: () => { window.openChart(); csChartIntro(onCancel); } }, { label: "OK", primary: true, onClick: onCancel }]);
      return;
    }
    dialog("Calibrate with chart",
      "Makes cameras of different models look alike in contrast, saturation and color tone. Do it once for each new camera model; Match automatically then uses the result.\n\n" +
      "1. Click Open chart and print it at 100% (actual size, no scaling), on matte paper.\n" +
      "2. Put it where every camera sees the whole chart, including the 4 corner marks: flat, under even light, without glare. It should fill about a quarter of each photo or more.\n" +
      "3. Set the exposure so the chart looks normal in every camera (tip: run Test shot with Match automatically first).\n" +
      "4. Click Start. The app takes 4 photos, changing contrast, saturation and color tone, and then puts every setting back as it was.\n\n" +
      "After the first photo, you check that the chart corners are marked right.",
      [{ label: "Cancel", onClick: onCancel },
       { label: "Open chart", link: true, onClick: () => {
         Promise.resolve(window.openChart()).then((r) => { if (!r || !r.ok) toast("The chart file was not found. Build the app again."); });
         csChartIntro(onCancel);
       } },
       { label: "Start", primary: true, onClick: csChartStart }]);
  }
  function csChartStart() {
    const connected = cameras.filter((c) => c.connected).length;
    if (busy || !connected || csTest.capturing) return;
    if (matchWin.returnAfterChart) csMatchClose();  // veio do Match: a janela sai durante a calibração e volta no fim
    csTest.capturing = true;
    csTest.cancelling = false;
    csTest.has = false;
    csTest.mode = "chart";
    $("camSettingsOverlay").querySelector(".cs-sheet").classList.add("capturing");
    $("csTestBox").classList.remove("hidden", "has-photos");
    csSetZoom(false);
    csSetCollapsed(false);
    csGallery.setItems([]);
    csGallery.setHead("Chart calibration", "");
    csGallery.message("Taking a photo with each camera");
    updateButtons();
    window.chartCalibrate(intValue(ui.downloadWait, 1, 10));
  }
  $("csChart").addEventListener("click", () => { if (!csTest.capturing) csChartIntro(); });
  $("csCardCancel").addEventListener("click", () => {
    csCardHide();
    if (csTest.capturing) csTakeTest();  // o mesmo que o botão Cancel do Test shot
  });
  // ("Use gray card" e "Match automatically" saíram do rodapé: agora são o passo 1 da janela Match automatically)

  function showCsTest(list) {
    csTest.capturing = false;
    csTest.cancelling = false;
    csTest.has = true;
    $("camSettingsOverlay").querySelector(".cs-sheet").classList.remove("capturing");
    const session = (list || [])[0];
    // Uma foto por câmera, na ordem atual (JPEG quando houver RAW + JPEG)
    const items = placedCameras().filter((c) => c.connected).map((cam) => {
      const photos = session ? session.photos.filter((p) => p.camera === cam.name) : [];
      const pick = photos.find((p) => /\.jpe?g$/i.test(p.file)) || photos.find((p) => p.previewable) || photos[0];
      return { name: cam.name, session: session ? session.name : "", order: cam.order,
               file: pick ? pick.file : "", previewable: pick ? pick.previewable : false,
               title: shortModel(cam.model), subtitle: cam.name };
    });
    csGallery.setItems(items, 0);
    if (csTest.mode !== "chart" && csTest.mode !== "match") csMeasureRatios(items);
    $("csTestBox").classList.toggle("has-photos", items.length > 0);
    const missing = items.filter((i) => !i.file).length;
    csGallery.setHead(csTest.mode === "chart" ? "Chart calibration" : csTest.mode === "match" ? "Test shot · matched" : "Test shot",
      (missing ? plural(missing, "camera", "cameras") + " did not send a photo · " : "") + "Not saved · click a photo to enlarge · ← → to compare");
  }
  // Nome da proporção de uma foto: a mais perto entre 3:2, 4:3, 16:9 e 1:1 (como RatioName no programa)
  function ratioName(w, h) {
    if (!w || !h) return "";
    const r = Math.max(w, h) / Math.min(w, h);
    const known = [["3:2", 1.5], ["4:3", 4 / 3], ["16:9", 16 / 9], ["1:1", 1]];
    return known.reduce((best, k) => (Math.abs(k[1] - r) < Math.abs(best[1] - r) ? k : best))[0];
  }
  // Test shot simples: mede a proporção real de cada foto na prévia e compara com o que a câmera informa
  // (coluna Ratio), como o Match faz no programa. Resultado em csTest.ratios: célula Ratio, ícone de alerta,
  // seleção âmbar na fileira e linha na Activity.
  function csMeasureRatios(items) {
    const found = {};
    const probes = items.filter((i) => i.file && i.previewable).map((item) => orderPhoto(item.session, item.file, 320).then((url) => new Promise((done) => {
      if (!url) return done();
      const probe = new Image();
      probe.onload = () => { found[item.name] = ratioName(probe.naturalWidth, probe.naturalHeight); done(); };
      probe.onerror = () => done();
      probe.src = url;
    })));
    Promise.all(probes).then(() => {
      if (!csTest.has) return;  // as fotos já foram descartadas
      csTest.ratios = {};
      Object.keys(found).forEach((name) => {
        const c = camSettings.find((x) => x.camera === name);
        const a = c && c.settings && c.settings.aspect;
        const reported = a && a.available ? a.label : "";
        csTest.ratios[name] = { camera: name, shot: found[name], reported, differs: !!reported && reported !== found[name] };
      });
      const wrong = Object.values(csTest.ratios).filter((r) => r.differs);
      if (wrong.length) log("Aspect ratio: " + wrong.map((r) => r.camera + " shot " + r.shot + " but reports " + r.reported).join(" · "), "warn");
      csGallery.refreshMarks();
      csRender();
    });
  }
  function csDiscardTest() {
    if (!csTest.has && !csTest.capturing) return;
    csTest.has = false;
    csSetZoom(false);
    $("csTestBox").classList.add("hidden");
    $("csTestBox").classList.remove("has-photos");
    csGallery.setItems([]);
    if (!csTest.capturing) window.discardOrderPhotos();
    Object.keys(photoCache).filter((k) => k.startsWith("order/")).forEach((k) => delete photoCache[k]);
  }
  function closeCamSettings() {
    // Com o Align cameras aberto, Esc (ou clicar fora) é o Cancel dele: com trabalho feito, pergunta antes de sair
    // (pedido do dono, 2026-11-26)
    if (al.open && $("dialogOverlay").classList.contains("hidden")) { alCancel(); return; }
    // No meio do Match automatically (foto de teste ou revisão): pergunta antes de fechar
    if (!$("csMatch").classList.contains("hidden") && (matchWin.step === 2 || matchWin.step === 3) && $("dialogOverlay").classList.contains("hidden")) { csMatchLeave(closeCamSettingsNow); return; }
    closeCamSettingsNow();
  }
  function closeCamSettingsNow() {
    matchWin.returnAfterChart = false;
    // Fechar esperando o cartão cinza: cancela (senão o Match ficaria esperando)
    if (csCardOpen()) $("csCardCancel").click();
    // Fechar no meio do Test shot, do Match ou da calibração: cancela também (as câmeras voltam
    // como estavam; sem isso o programa ficava esperando a conferência numa janela fechada)
    else if (csTest.capturing && !csTest.cancelling) csTakeTest();
    $("camSettingsOverlay").classList.add("hidden");
    csTagPopClose();
    alClose();
    csMatchClose();
    csStylePop = null;
    renderStylePop();
    clearInterval(csPoll);
    csPoll = 0;
    csDiscardTest();
  }
  // Com a janela aberta, lê as câmeras de novo a cada 3 s (mudanças feitas na própria
  // câmera aparecem sozinhas). Não lê durante fotos, mudanças ou com o app ocupado.
  function csPollTick() {
    if ($("camSettingsOverlay").classList.contains("hidden")) return;
    if (busy || csTest.capturing || csPending.size || !cameras.some((c) => c.connected)) return;
    window.readCameraSettings();
  }

  // A linha "All cameras" gruda logo abaixo do cabeçalho, na altura real dele. Com a janela ainda escondida a
  // medida dá 0 (a linha sumiria por baixo do cabeçalho): nesse caso fica para a próxima vez
  function csStickAllRow() {
    const table = $("csBody").querySelector("table.cs");
    const headRow = table && (table.querySelector("thead") || table.querySelector("tr"));
    if (!headRow) return;
    const h = headRow.getBoundingClientRect().height;
    if (h > 0) table.querySelectorAll("tr.all td").forEach((td) => { td.style.top = h + "px"; });
  }
  // A área que rola é encaixada num pixel inteiro da tela: a janela é centrada e pode cair em meio pixel, e aí o
  // recorte da rolagem e o cabeçalho preso arredondam para pixels diferentes (uma fresta por onde as linhas passam)
  function csSnapBody() {
    const body = $("csBody");
    if ($("camSettingsOverlay").classList.contains("hidden")) return;
    body.style.top = "0px";
    const r = body.getBoundingClientRect();
    const dy = Math.round(r.top) - r.top;
    body.style.top = (Math.abs(dy) < 0.01 ? 0 : dy) + "px";
  }
  window.addEventListener("resize", () => requestAnimationFrame(csSnapBody));
  if (window.ResizeObserver) new ResizeObserver(() => csSnapBody()).observe($("csBody"));
  $("camSettingsBtn").addEventListener("click", () => {
    renderCamSettings();
    alLoadSaved();
    $("camSettingsOverlay").classList.remove("hidden");
    csStickAllRow();
    requestAnimationFrame(csSnapBody);
    setTimeout(csSnapBody, 260);  // depois da animação de entrada da janela
    window.readCameraSettings();
    clearInterval(csPoll);
    csPoll = setInterval(csPollTick, 3000);
  });
  $("csTest").addEventListener("click", () => csTakeTest());
  $("csDone").addEventListener("click", closeCamSettings);
  $("csRead").addEventListener("click", () => window.readCameraSettings());
  $("csCopy").addEventListener("change", (e) => { if (e.target.value) copyFromCamera(e.target.value); });
  appSelect($("csCopy"));

  // Esc fecha o menu, o About e o Settings; com eles abertos, as teclas não
  // chegam à tela de trás. Windows: Ctrl+, abre o Settings.
  document.addEventListener("keydown", (e) => {
    if (!menuEl.list.classList.contains("hidden") && e.key === "Escape") {
      setMenuOpen(false);
      e.stopImmediatePropagation();
      return;
    }
    // Uma confirmação (ex.: "Calibrate with chart") por cima: o Esc fecha só ela
    if (overlayKeydown(e)) return;  // (já parou o evento)
    const open = ["aboutOverlay", "settingsOverlay", "camSettingsOverlay"].find((id) => !$(id).classList.contains("hidden"));
    if (open === "camSettingsOverlay" && csTest.has && e.target.tagName !== "SELECT" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "ArrowLeft") csGallery.prev(); else csGallery.next();
      return;
    }
    if (open) {
      if (e.key === "Escape") {
        if (open === "camSettingsOverlay" && csCardOpen()) $("csCardCancel").click();  // cartão cinza: Esc = Cancel
        else if (open === "camSettingsOverlay" && csStylePop) {
          const anchor = document.querySelector('.cs-more[data-style-cam="' + csStylePop.camera + '"]');
          csStylePop = null; renderStylePop();
          if (anchor) anchor.focus();
        }
        else if (open === "camSettingsOverlay" && csZoom) csSetZoom(false);  // primeiro fecha a foto grande
        else if (open === "camSettingsOverlay") closeCamSettings();
        else $(open).classList.add("hidden");
      }
      e.stopImmediatePropagation();
      return;
    }
    if (e.key === "," && e.ctrlKey && upd.info && upd.info.os === "windows") {
      e.preventDefault();
      openSettings();
    }
  }, true);

  // ---- Clicar fora de uma janela flutuante = Cancel (ou fechar) ----
  // Só quando o clique começa e termina no fundo escuro (arrastar para fora não fecha).
  // Confirmação (dialog): o botão "de sair" é o "Cancel"; sem ele, o primeiro que não é o
  // principal (ex.: "Fix timing" ao lado de "Shoot anyway"); com um botão só, ele mesmo.
  function dialogCancelButton() {
    const buttons = [...ui.dialogActions.children];
    return buttons.find((x) => x.dataset.cancel === "1") || buttons.find((x) => x.textContent === "Cancel") || buttons.find((x) => !x.classList.contains("btn-primary") && !x.classList.contains("btn-danger")) || (buttons.length === 1 ? buttons[0] : null);
  }
  const OVERLAY_CANCEL = {
    promptOverlay: () => $("promptCancel").click(),
    projectOverlay: () => closeProjectWindow(),
    projectPickOverlay: () => $("projectPickOverlay").classList.add("hidden"),
    exportOverlay: () => { if (!exp.waiting) askCloseExport(); },
    settingsOverlay: () => $("settingsOverlay").classList.add("hidden"),
    aboutOverlay: () => $("aboutOverlay").classList.add("hidden"),
    orderOverlay: () => ui.orderCancel.click(),
    camSettingsOverlay: () => closeCamSettings(),
    dialogOverlay: () => { const b = dialogCancelButton(); if (b) b.click(); },
  };
  Object.keys(OVERLAY_CANCEL).forEach((id) => {
    const overlay = $(id);
    if (!overlay) return;
    let downOutside = false;
    overlay.addEventListener("mousedown", (e) => { downOutside = e.target === overlay && e.button === 0; });
    overlay.addEventListener("mouseup", (e) => { if (downOutside && e.target === overlay) OVERLAY_CANCEL[id](); downOutside = false; });
  });
  // Teclado nas confirmações: Enter = o botão principal (verde), Esc = sair (como clicar fora).
  // Esc também fecha as outras janelas flutuantes; Enter só vale nas confirmações (dialog).
  // Chamada aqui (captura) e também no começo do tratador de teclas do Camera settings /
  // Settings / About, que é registrado antes e pararia o evento: devolve true se tratou.
  function overlayKeydown(e) {
    if (e.overlayHandled || openMenu) return false;
    const open = ["promptOverlay", "dialogOverlay", "projectPickOverlay", "projectOverlay", "exportOverlay", "orderOverlay"]
      .find((id) => !$(id).classList.contains("hidden"));
    if (!open) return false;
    // Settings ou About por cima (de qualquer janela): o Esc é deles; a janela de baixo continua como estava
    if (open !== "promptOverlay" && open !== "dialogOverlay" && ["settingsOverlay", "aboutOverlay"].some((id) => !$(id).classList.contains("hidden"))) return false;
    if (e.key === "Escape") {
      if (open === "promptOverlay") return false;  // o campo já trata Enter/Esc
      // Numa caixa de número do alinhamento, o Esc só desiste do que foi digitado (a caixa trata); a tela continua
      if (e.target && e.target.classList && e.target.classList.contains("align-num")) return false;
      e.overlayHandled = true;
      e.preventDefault(); e.stopImmediatePropagation();
      // Dentro de "Align photos", o Esc volta ao Framing, como "Done aligning" (decisão do dono, 2026-11-04)
      if (open === "exportOverlay" && exp.step === 1 && exp.aligning && !exp.waiting) { exp.aligning = false; renderExport(); return true; }
      OVERLAY_CANCEL[open]();
      return true;
    }
    if (e.key === "Enter" && open === "dialogOverlay" && e.target.tagName === "BUTTON" && ui.dialogActions.contains(e.target)) {
      e.overlayHandled = true;
      e.preventDefault(); e.stopImmediatePropagation();
      e.target.click();  // o botão com o foco (Tab), não o principal
      return true;
    }
    if (e.key === "Enter" && open === "dialogOverlay" && e.target.tagName !== "INPUT" && e.target.tagName !== "TEXTAREA") {
      const primary = [...ui.dialogActions.children].filter((x) => x.classList.contains("btn-primary"));
      if (primary.length !== 1) return false;
      e.overlayHandled = true;
      e.preventDefault(); e.stopImmediatePropagation();
      primary[0].click();
      return true;
    }
    return false;  // outras teclas seguem o caminho normal (ex.: digitar num campo)
  }
  document.addEventListener("keydown", overlayKeydown, true);

  // =================== Project (etapa 17) ===================
  // A pasta escolhida pela pessoa onde as sessões ficam guardadas (docs/project.md). O app
  // manda o estado junto com a lista de sessões (evento "sessions", campo project).
  let project = { open: false };
  const projectSel = new Set();  // sessões marcadas na janela Project
  function setProject(p) {
    p = p || { open: false };
    // O tamanho (bytes) só vem quando a janela Project pede; nas outras atualizações fica o último
    if (p.open && p.bytes === undefined && project.open && project.folder === p.folder && project.bytes !== undefined) p.bytes = project.bytes;
    project = p;
    // O estado do rig é de cada Project (pedido do dono, 2026-11-11): quando o Project muda (abrir, trocar, fechar), o
    // painel Bullet time mostra o que ele guardou (sem Project: o padrão de fábrica) e as câmeras são conferidas
    const rigNow = p.open ? String(p.folder || "") : "";
    if (rigNow !== rigFolder) { rigFolder = rigNow; rigPanelApply(p.open ? p.rigPanel : ""); rigCheckSoon(500); }
    renderProjectBar();
    renderSessionList();
    if (!$("projectOverlay").classList.contains("hidden")) renderProjectWindow();
  }
  // ---- O estado do rig por Project ----
  let rigFolder = null;   // a pasta do Project cujo estado está na tela ("" = sem Project; null = ainda nenhum)
  let rigApplying = false;
  function rigPanelApply(text) {
    let p = null;
    try { p = text ? JSON.parse(text) : null; } catch (e) { p = null; }
    const int = (v, min, fallback) => { const n = parseInt(v, 10); return Number.isFinite(n) && n >= min ? Math.min(999, n) : fallback; };
    rigApplying = true;
    ui.countdown.value = String(int(p && p.countdown, 0, 0));
    ui.sessions.value = String(int(p && p.sessions, 1, 1));
    ui.downloadWait.value = String(int(p && p.downloadWait, 1, 10));
    timing = JSON.parse(JSON.stringify(TIMING_DEFAULT));
    if (p && p.timing) timingLoad(JSON.stringify(p.timing));
    renderTiming();
    rigApplying = false;
  }
  // Cada mudança no painel vai para o Project aberto na hora (decisão do dono); sem Project, nada é guardado
  function rigPanelSave() {
    if (rigApplying || !project.open || typeof window.rigPanelSave !== "function") return;
    window.rigPanelSave(JSON.stringify({ countdown: intValue(ui.countdown, 0, 0), sessions: intValue(ui.sessions, 1, 1),
      downloadWait: intValue(ui.downloadWait, 1, 10), timing }));
  }
  // Confere as câmeras com o Project (o app põe a ordem guardada, lê as câmeras e compara): quando o Project muda e
  // quando as câmeras ficam prontas. Ocupado, ou com um aviso aberto, espera.
  let rigTimer = 0, rigCamKey = "";
  function rigCheckSoon(ms) {
    clearTimeout(rigTimer);
    rigTimer = setTimeout(() => {
      if (typeof window.rigCheck !== "function") return;
      if (busy || !ui.dialogOverlay.classList.contains("hidden")) { rigCheckSoon(1500); return; }
      window.rigCheck();
    }, ms);
  }
  function rigCamerasChanged() {
    const pending = cameras.some((c) => !c.connected && (c.starting || c.state === "connecting"));
    const ready = cameras.filter((c) => c.connected).map((c) => c.name).sort().join(",");
    if (pending || ready === rigCamKey) return;
    rigCamKey = ready;
    if (ready) rigCheckSoon(2000);
  }
  // O aviso (protótipo aprovado pelo dono, 2026-11-11): a tabela das diferenças, as duas linhas do rig e os dois botões
  const rigAsks = {};  // as perguntas já feitas, pelo número (para o ⌘Z do Keep mostrar o aviso de novo)
  function rigAsk(e) {
    rigAsks[e.id] = e;
    // Sempre o modelo com o nome (como no protótipo): a câmera que falta não está na lista para desempatar
    const label = (name, model) => model ? model + " (" + name + ")" : name;
    // Layout R2 + M2 (protótipos aprovados pelo dono, 2026-11-28): uma grade com as câmeras nas linhas e um ajuste por
    // coluna (só os que diferem em alguma câmera); em cada célula o valor da câmera riscado e o do projeto embaixo, um
    // ponto onde não há diferença. As câmeras do projeto que não estão conectadas: um bloco com um quadro por câmera.
    const box = el("div", "rig-diff grid");
    const KEY_ORDER = ["iso", "tv", "av", "expcomp", "metering", "quality", "aspect", "wb", "kelvin", "shiftab", "shiftgm", "style", "contrast", "saturation", "colortone"];
    const SHORT = { aspect: "Ratio", wb: "White bal.", shiftab: "WB A/B", shiftgm: "WB G/M", style: "Style" };
    const diffs = e.diffs || [];
    const keys = [...new Set(diffs.map((d) => d.key))].sort((a, b) => (KEY_ORDER.indexOf(a) + 99) % 99 - (KEY_ORDER.indexOf(b) + 99) % 99);
    const settingOf = (key) => (diffs.find((d) => d.key === key) || {}).setting || key;
    const bare = (key, text) => { const pre = settingOf(key) + " "; return String(text).indexOf(pre) === 0 ? String(text).slice(pre.length) : String(text); };  // "ISO 400" → "400"
    const table = document.createElement("table");
    const hr = document.createElement("tr");
    [["", "num"], ["Camera", ""]].concat(keys.map((k) => [SHORT[k] || settingOf(k), ""])).forEach(([text, cls]) => { const th = document.createElement("th"); if (cls) th.className = cls; th.textContent = text; hr.appendChild(th); });
    const thead = document.createElement("thead"); thead.appendChild(hr); table.appendChild(thead);
    const body = document.createElement("tbody");
    [...new Set(diffs.map((d) => d.camera))].forEach((camera) => {
      const mine = diffs.filter((d) => d.camera === camera);
      const tr = document.createElement("tr");
      const num = document.createElement("td"); num.className = "num"; num.textContent = pad(mine[0].order);
      const name = document.createElement("td"); name.className = "cam"; name.textContent = camera;
      tr.append(num, name);
      keys.forEach((k) => {
        const td = document.createElement("td"), d = mine.find((x) => x.key === k);
        if (d) { td.className = "diff"; td.dataset.setting = SHORT[k] || d.setting; td.append(el("s", "", bare(k, d.now)), el("span", "proj", bare(k, d.want))); }
        else { td.className = "same"; td.textContent = "·"; }
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    table.appendChild(body); box.appendChild(table);
    const legend = el("p", "rig-legend"); legend.append(el("s", "", "on the camera now"), el("span", "proj", "in this project")); box.appendChild(legend);
    const missing = e.missing || [];
    if (missing.length) {
      const block = el("div", "rig-missing");
      block.appendChild(el("div", "rig-missing-title", "Not connected · " + plural(missing.length, "camera", "cameras") + " of this project"));
      const list = el("div", "rig-missing-list");
      missing.forEach((c) => { const chip = el("span", "rig-miss-cam"); chip.append(el("span", "n", pad(c.order)), el("span", "", c.name)); list.appendChild(chip); });
      block.appendChild(list); box.appendChild(block);
    }
    const line = (bold, text) => { const p = el("p", "rig-line"); p.appendChild(el("b", "", bold)); p.appendChild(document.createTextNode(" " + text)); box.appendChild(p); };
    (e.fresh || []).forEach((c) => line("New:", label(c.name, c.model) + " is not in this project yet. It stays as it is."));
    log("The cameras are not as project " + e.project + " left them: " + plural(e.differing, "camera differs", "cameras differ") + ".", "warn");
    dialog("The cameras are not as this project left them",
      e.project + " was saved with other settings on " + e.differing + " of the " + plural(e.connected, "camera", "cameras") + " connected now.",
      [{ label: "Keep the cameras as they are", onClick: () => window.rigAnswer("keep", String(e.id)) },
       { label: "Apply the project settings", primary: true, onClick: () => window.rigAnswer("apply", String(e.id)) }], box);
  }
  function fmtBytes(b) {
    if (!(b > 0)) return "";
    return b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : b >= 1e6 ? Math.round(b / 1e6) + " MB" : Math.round(b / 1e3) + " KB";
  }
  // Menu flutuante (fixo na tela, fecha ao clicar fora ou com Esc). items: {label, onClick, dim, html} ou "-"
  let openMenu = null;
  function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
  // Menu do botão direito numa sessão: rótulo, projeto, apagar
  // =================== Etapa 20, pedaço 1: Edit in Lightroom Classic ===================
  // O app manda a sessão para o plugin do Stillpoint no Lightroom Classic (por arquivos, ver src/gui/adobe.h):
  // as fotos entram no catálogo no lugar onde estão, na coleção "Stillpoint › projeto › sessão", e o Lightroom
  // abre no Develop com a foto escolhida. Enquanto isso, um aviso "waiting for Lightroom" com Cancel.
  const lrJob = { id: null, timer: 0 };
  function lrCollectionTitle(s) {
    const l = sessionLabel(s.name);
    return [s.label, l.date, l.detail].filter(Boolean).join(" · ");
  }
  function sessionShort(s) { return s.label || sessionLabel(s.name).date; }
  function adobeMissingBuild() {
    if (typeof window.adobeEditInLightroom === "function") return false;
    toast("This build cannot open Lightroom Classic yet. Build the app again.", 8000);
    return true;
  }
  // scope: "session" (todas), "photo" (a do grupo) ou "photos" (as de groups)
  // Sessão com proporções misturadas e sem recorte escolhido ("Keep as shot" ou Esc no aviso Mixed ratios): pergunta
  // antes de mandar, porque o recorte vai junto para o Lightroom (opção A, decisão do dono, 2026-11-06)
  function askCropBeforeLightroom(s, info, done) {
    const others = el("div", "ratio-others");
    others.appendChild(el("span", "ratio-others-label", "Other ratios"));
    RATIO_ORDER.filter((r) => r !== info.suggest).forEach((r) => {
      const b = el("button", "btn btn-secondary btn-small ratio-chip"); b.type = "button";
      b.appendChild(document.createTextNode(r + " "));
      b.appendChild(el("span", "dim", "· keeps " + info.keep[r] + "%"));
      b.addEventListener("click", () => { ui.dialogOverlay.classList.add("hidden"); done(r); });
      others.appendChild(b);
    });
    dialog("Crop before Lightroom Classic?",
      ratioText(info) + "\n\nThe photos in this session do not all have the same shape. Crop them to one ratio before they go to Lightroom Classic, so you edit the final frame and edge effects like a vignette stay in place. The originals are not changed.",
      [{ label: "Send as shot", link: true, left: true, onClick: () => done(null) },
       { label: "Crop to " + info.suggest + " (keeps " + info.keep[info.suggest] + "%)", primary: true, onClick: () => done(info.suggest) }],
      others);
  }
  // Fotos com acabamento do Photoshop que ficam fora do Lightroom: o aviso depois do envio, e as sessões em que a
  // janela já foi vista
  let lrKeptNote = null;
  let psKeptWarned = {};
  try { psKeptWarned = JSON.parse(localStorage.getItem("stillpoint.psKeptWarned") || "{}") || {}; } catch (e) {}
  function savePsKeptWarned() { try { localStorage.setItem("stillpoint.psKeptWarned", JSON.stringify(psKeptWarned)); } catch (e) {} }
  function startLightroom(s, group, scope, groups, cropAsked) {
    if (!cropAsked && !lrJob.id && !sessionCrop[s.name]) {
      Promise.resolve(measureSessionRatios(s)).then((info) => {
        if (!info || !info.mixed) { startLightroom(s, group, scope, groups, true); return; }
        askCropBeforeLightroom(s, info, (r) => {
          if (!r) { startLightroom(s, group, scope, groups, true); return; }
          chooseSessionCrop(s.name, r, info);
          s.crop = r + "|0.500|0.500";
          // Export aberto (passo Edit): o Framing da sessão passa a esse recorte, centralizado, como se escolhido no passo 1
          const est = exp.settings[s.name];
          if (est && est.crop) {
            Object.assign(est.crop, { ratio: r, x: 0.5, y: 0.5, loaded: true });
            if (exp.sameFraming && differentSessions(1).size) exp.sameFraming = false;
          }
          if (!$("exportOverlay").classList.contains("hidden")) renderExport();
          Promise.resolve(typeof window.setSessionCrop === "function" ? window.setSessionCrop(s.name, s.crop) : null)
            .then(() => startLightroom(s, group, scope, groups, true), () => startLightroom(s, group, scope, groups, true));
        });
      }, () => startLightroom(s, group, scope, groups, true));
      return;
    }
    if (lrJob.id) { toast("Lightroom Classic is still opening the last session. Wait for it, or click Cancel in the message below.", 8000, { warn: true }); lrWaitToast(s); return; }
    const list = groups && groups.length ? groups : [];
    Promise.resolve(window.adobeEditInLightroom(s.name, lrCollectionTitle(s), group, scope, ...list)).then((r) => {
      if (!r) return;
      if (!r.ok) { lightroomProblem(r, s, group, scope, list); return; }
      log("Edit in Lightroom Classic: " + sessionShort(s) + (scope === "photo" ? " (photo " + group.slice(0, 2) + ")" : scope === "photos" ? " (" + plural(list.length, "photo", "photos") + ")" : ""), "ok");
      lrWait(r, s, group, scope, list);
    });
  }
  function lightroomProblem(r, s, group, scope, groups) {
    const again = () => startLightroom(s, group, scope, groups, true);
    if (r.problem === "ps") { toast("Photo " + (r.number || "") + " was edited in Photoshop: it stays out of Lightroom Classic. Revert it to the original to edit it there.", 9000, { warn: true }); return; }
    if (r.problem === "missing") {
      dialog("Lightroom Classic is not installed", "Edit in Lightroom Classic needs Adobe Lightroom Classic on this computer. If it is installed in another place, choose it with Locate.", [
        { label: "Cancel", link: true, left: true },
        { label: "Get Lightroom Classic", onClick: () => window.adobeGetApp("lightroom") },
        { label: "Locate…", primary: true, onClick: () => locateAdobe("lightroom", again) },
      ]);
    } else if (r.problem === "old") {
      dialog("Lightroom Classic is too old", "The Stillpoint plugin needs a newer Lightroom Classic. Update it from the Adobe Creative Cloud app, then try again.", [
        { label: "Cancel", link: true, left: true },
        { label: "OK", primary: true },
      ], kvBox([["Found", "Lightroom Classic " + r.version], ["Needed", "Lightroom Classic " + r.minimum + " or newer"]]));
    } else if (r.problem === "catalog") {
      // Sem o catálogo vazio guardado (ou de outra versão do Lightroom): a janela com os slides. Ao achar o catálogo
      // vazio na Mesa, o app guarda uma cópia e cria o catálogo do projeto; "Send to Lightroom Classic" manda de novo.
      catGuide.open({
        variant: r.template === "outdated" ? "updated" : "first",
        os: upd.info && upd.info.os === "windows" ? "win" : "mac",
        project: r.name, from: r.templateVersion || "", to: r.lrVersion || "",
        api: {
          watch: () => window.adobeTemplateWatch(),
          send: again,
          cancel: () => {},
          openSettings: () => openSettings("adobe"),
        },
      });
    } else if (r.problem === "install") {
      dialog("Could not install the Stillpoint plugin", r.error || "The plugin could not be copied to the Lightroom Classic plugin folder.", [{ label: "OK", primary: true }]);
    } else {
      toast(r.error || "Could not open Lightroom Classic.", 8000);
    }
  }
  function kvBox(rows) {
    const box = el("div", "dlg-kv");
    rows.forEach(([k, v]) => { box.appendChild(el("span", "", k)); box.appendChild(el("b", "", v)); });
    return box;
  }
  function stepsBox(lines) {
    const box = el("div"), ol = el("ol", "dlg-steps");
    lines.forEach((t) => ol.appendChild(el("li", "", t)));
    box.appendChild(ol);
    return box;
  }
  function locateAdobe(program, then) {
    if (typeof window.adobeLocate !== "function") return;
    Promise.resolve(window.adobeLocate(program)).then((r) => {
      if (!r) return;
      if (r.info) { adobe.info = r.info; if (!$("settingsOverlay").classList.contains("hidden")) renderAdobeSettings(); }
      if (r.cancelled) return;
      if (!r.ok) { toast(r.error || "That is not the right program.", 8000, { warn: true }); return; }
      log((program === "photoshop" ? "Photoshop" : "Lightroom Classic") + " located", "ok");
      if (then) then();
    });
  }
  // Aviso de espera com Cancel no lugar do ×
  function lrWaitToast(s) {
    toast("Opening " + sessionShort(s) + " in Lightroom Classic… waiting for Lightroom", 600000, { silent: true });
    const body = ui.toast.querySelector(".toast-body");
    const close = body.querySelector(".toast-close");
    const b = el("button", "btn btn-link btn-small toast-action", "Cancel");
    b.type = "button";
    b.addEventListener("click", cancelLightroom);
    close.replaceWith(b);
  }
  function cancelLightroom() {
    if (!lrJob.id) return;
    window.adobeCancel(lrJob.id);
    clearTimeout(lrJob.timer);
    lrJob.id = null;
    hideToast();
    toast("Edit in Lightroom Classic cancelled");
  }
  function lrWait(r, s, group, scope, groups) {
    const id = r.id, start = Date.now();
    let runningSince = r.running ? start : 0, aliveSince = r.alive ? start : 0, otherSince = 0;
    lrJob.id = id;
    lrWaitToast(s);
    const again = () => startLightroom(s, group, scope, groups);
    const finish = () => { clearTimeout(lrJob.timer); lrJob.id = null; };
    const tick = () => {
      if (lrJob.id !== id) return;
      Promise.resolve(window.adobeStatus(id)).then((st) => {
        if (lrJob.id !== id || !st) return;
        const now = Date.now();
        if (st.state === "done") {
          finish(); hideToast();
          toast(sessionShort(s) + " is in Lightroom Classic: Stillpoint › " + (s.inProject && project.open ? project.name : "No project") + " › " + lrCollectionTitle(s));
          if (lrKeptNote && lrKeptNote.session === s.name) { toast(lrKeptNote.text, 9000, { warn: true }); lrKeptNote = null; }
          return;
        }
        if (st.state === "error") {
          finish(); hideToast();
          dialog("Lightroom Classic could not open the session", st.message || "The Stillpoint plugin reported a problem.", [{ label: "OK", primary: true }]);
          return;
        }
        if (st.state === "wrong-catalog") {
          finish(); hideToast();
          dialog("Lightroom Classic has another catalog open", "This project's sessions go to the project's catalog (Settings › Lightroom & Photoshop › One catalog per project), but Lightroom Classic has another one open. Open the project's catalog in Lightroom Classic (File › Open Catalog…), then try again.", [
            { label: "Cancel", link: true, left: true },
            { label: "Try again", primary: true, onClick: again },
          ], kvBox([["Open now", st.catalog || "?"]]));
          return;
        }
        // Pedido para o catálogo do projeto com outro aberto: o Lightroom pergunta se troca ("Relaunch"). Espera até
        // 90 s (o Lightroom reinicia e o plugin espera ele abrir); se ele continuar no outro catálogo (Cancel lá), mostra a janela do outro catálogo.
        if (st.state === "other-catalog") {
          if (!otherSince) {
            otherSince = now;
            toast("Lightroom Classic is asking to switch to the project's catalog: click Relaunch there", 600000, { silent: true });
            const body = ui.toast.querySelector(".toast-body"), close = body && body.querySelector(".toast-close");
            if (close) { const b = el("button", "btn btn-link btn-small toast-action", "Cancel"); b.type = "button"; b.addEventListener("click", cancelLightroom); close.replaceWith(b); }
          }
          if (now - otherSince > 90000) {
            finish(); hideToast(); window.adobeCancel(id);
            dialog("Lightroom Classic has another catalog open", "This project's sessions go to the project's catalog (Settings › Lightroom & Photoshop › One catalog per project), but Lightroom Classic has another one open. Open the project's catalog in Lightroom Classic (File › Open Catalog…), then try again.", [
              { label: "Cancel", link: true, left: true },
              { label: "Try again", primary: true, onClick: again },
            ], kvBox([["Open now", st.catalog || "?"]]));
            return;
          }
          lrJob.timer = setTimeout(tick, 500);
          return;
        }
        if (otherSince) { otherSince = 0; aliveSince = st.alive ? now : 0; runningSince = st.running ? now : 0; }
        if (st.running && !runningSince) runningSince = now;
        if (st.alive && !aliveSince) aliveSince = now;
        // Quanto esperar: o plugin já pegou o pedido ("working") = até 5 min (muitas fotos); plugin ligado = 30 s;
        // Lightroom aberto sem o plugin = 20 s; abrindo agora (ou trocando de catálogo) = 2 min
        const working = st.state === "working";
        // Lightroom aberto agora há pouco (pelo Stillpoint): 45 s depois de ele aparecer aberto, sem o plugin, desiste
        const late = working ? now - start > 300000
          : aliveSince ? now - aliveSince > 30000
          : runningSince && !r.switchCatalog && r.running ? now - runningSince > 20000
          : runningSince && !r.switchCatalog ? now - runningSince > 45000
          : now - start > 120000;
        if (late) {
          finish(); hideToast();
          window.adobeCancel(id);  // o pedido não fica esperando: um Lightroom aberto depois não recebe um pedido velho
          log("Lightroom Classic did not answer: " + Math.round((now - start) / 1000) + " s, Lightroom " + (st.running ? "open" : "not seen open") + ", plugin " + (st.alive ? "on" : "not answering") + (working ? ", request taken" : ", request not taken"), "warn");
          noAnswer(r, s, group, scope, !!st.running, groups);
          return;
        }
        lrJob.timer = setTimeout(tick, 500);
      }, () => { if (lrJob.id === id) lrJob.timer = setTimeout(tick, 1000); });
    };
    lrJob.timer = setTimeout(tick, 400);
  }
  function noAnswer(r, s, group, scope, running, groups) {
    const again = () => startLightroom(s, group, scope, groups);
    const reinstall = () => Promise.resolve(window.adobeInstallPlugin()).then((x) => {
      if (x && x.ok) { toast("Stillpoint plugin reinstalled. Quit Lightroom Classic and open it again, then click Try again."); log("Lightroom plugin reinstalled", "ok"); }
      else dialog("Could not install the Stillpoint plugin", (x && x.error) || "The plugin could not be copied.", [{ label: "OK", primary: true }]);
    });
    const buttons = [
      { label: "Cancel", link: true, left: true, onClick: () => window.adobeCancel(r.id) },
      { label: "Reinstall the plugin", keep: true, onClick: reinstall },
      { label: "Try again", primary: true, onClick: again },
    ];
    if (r.justInstalled && running) {
      dialog("Restart Lightroom Classic", "The Stillpoint plugin was just installed, and Lightroom Classic only loads new plugins when it opens. Quit Lightroom Classic, open it again, then click Try again.", buttons);
      return;
    }
    dialog("The Stillpoint plugin did not answer", running ? "Lightroom Classic is open, but the plugin did not answer in 20 seconds. It may be turned off:"
      : "Lightroom Classic did not open in 2 minutes, or the plugin did not answer. If Lightroom Classic is open, the plugin may be turned off:", buttons,
      stepsBox(["In Lightroom Classic, open File › Plug-in Manager…", "Select Stillpoint in the list on the left.", "Click Enable, then Done."]));
  }
  // Done editing da sessão: tira a etiqueta e a coleção do Lightroom
  function doneEditing(s) {
    if (typeof window.adobeDoneSession !== "function") return;
    Promise.resolve(window.adobeDoneSession(s.name, lrCollectionTitle(s))).then((r) => { if (r && r.sessions) setAdobeEditing(r.sessions); });
  }
  function refreshEditing() {
    if (typeof window.adobeEditing !== "function") return;
    Promise.resolve(window.adobeEditing()).then((r) => { if (r && r.sessions) setAdobeEditing(r.sessions); }, () => {});
  }
  // (O botão "Edit in Lightroom Classic…" sobre a foto grande saiu: a edição fica no Export › Edit — M1, 2026-11-07)

  // ---- Etapa 20: janela "Create the project's catalog first" com 5 slides (protótipo aprovado em 2026-11-06) ----
  // catGuide.open({ variant: "first" | "updated", os: "mac" | "win", project, from, to, api })
  // api: watch() -> Promise({ found, made }) (procura o catálogo vazio na Mesa), send(), cancel(), openSettings()
  const catGuide = (() => {
    const $g = (id) => document.getElementById(id);
    let st = null, timer = 0, advanceTimer = 0;
    const SLIDES = [
      { t: "One empty catalog, once", x: () => st.variant === "updated"
        ? "Stillpoint copies an empty catalog into each project. That empty catalog has to come from the Lightroom Classic you have now."
        : "Stillpoint copies an empty catalog into each new project. You make that empty catalog in Lightroom Classic, once; Stillpoint keeps a copy." },
      { t: "Open New Catalog", x: () => "In Lightroom Classic, choose <b>File › New Catalog…</b>" },
      { t: "Save it on the Desktop", x: () => st.os === "win"
        ? "Click <b>Desktop</b> on the left, name it <b>Template</b>, and click <b>Create</b>."
        : "Name it <b>Template</b>, choose <b>Desktop</b> in Where, and click <b>Create</b>." },
      { t: "Lightroom Classic opens the empty catalog", x: () => "Lightroom Classic restarts with it. Stillpoint finds it on the Desktop and keeps a copy; this step moves on by itself." },
      { t: "All set", x: () => "Stillpoint made the <b>" + esc(st.project) + "</b> catalog. Lightroom Classic asks <b>Relaunch Lightroom with this Catalog?</b>: click <b>Relaunch</b>. The Template folder on the Desktop goes to the " + (st.os === "win" ? "Recycle Bin" : "Trash") + " by itself." },
    ];
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    function render() {
      const box = document.querySelector("#catGuideOverlay .cat-guide");
      box.dataset.os = st.os;
      $g("cgHead").textContent = st.variant === "updated" ? "Make a new catalog template" : "Create the project's catalog first";
      $g("cgLead").textContent = st.variant === "updated"
        ? "Lightroom Classic was updated (" + st.from + " → " + st.to + ") and the empty catalog Stillpoint keeps is from the old version. Create a new one, the same way as the first time."
        : "Each project gets its own Lightroom Classic catalog. Stillpoint makes them from one empty catalog that you create once. It takes about a minute.";
      $g("cgProj1").textContent = st.project;
      $g("cgRelaunchPath").textContent = "Do you want to relaunch Lightroom with …/" + st.project + "/Lightroom/" + st.project + "/" + st.project + ".lrcat?";
      document.querySelectorAll("#cgStage .cg-slide").forEach((s, i) => s.classList.toggle("on", i === st.step));
      const dots = $g("cgDots");
      if (dots.children.length !== SLIDES.length) { dots.innerHTML = ""; SLIDES.forEach(() => dots.appendChild(document.createElement("span"))); }
      [...dots.children].forEach((d, i) => d.classList.toggle("on", i === st.step));
      $g("cgStep").textContent = "Step " + (st.step + 1) + " of " + SLIDES.length;
      $g("cgTitle").textContent = SLIDES[st.step].t;
      $g("cgText").innerHTML = SLIDES[st.step].x();
      const s = $g("cgStatus");
      s.classList.toggle("hidden", st.step !== 3);
      s.classList.toggle("found", st.found);
      $g("cgStatusText").textContent = st.found ? "Found Template on the Desktop. Stillpoint kept a copy." : "Waiting for Template on the Desktop…";
      $g("cgBack").disabled = st.step === 0;
      $g("cgNext").textContent = st.step === SLIDES.length - 1 ? "Send to Lightroom Classic" : "Next";
      $g("cgNext").disabled = st.step === 3 && !st.found;
      play(st.step);
      if (st.step === 3 && st.found && !advanceTimer) advanceTimer = setTimeout(() => { advanceTimer = 0; if (st && st.step === 3) { st.step = 4; render(); } }, 1200);
    }
    function poll() {
      clearTimeout(timer);
      if (!st || st.found) return;
      Promise.resolve(st.api.watch()).then((r) => {
        if (!st) return;
        if (r && r.found) { st.found = true; render(); return; }
        timer = setTimeout(poll, 1000);
      }, () => { if (st) timer = setTimeout(poll, 2000); });
    }
    // ---- Animação dos slides: o cursor vai até cada coisa (pela posição real dela na ilustração) e clica ----
    let playToken = 0, playing = -1;
    const reduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    function play(step) {
      const key = step + ":" + st.os;
      if (playing === key) return;
      playing = key;
      const token = ++playToken;
      const slide = document.querySelectorAll("#cgStage .cg-slide")[step];
      if (!slide) return;
      const lr = slide.querySelector(".lr");
      const cur = slide.querySelector(".cursor");
      const q = (sel) => [...slide.querySelectorAll(sel)].find((e) => e.offsetParent !== null);
      const alive = () => token === playToken && st && slide.classList.contains("on");
      const reset = () => {
        slide.querySelectorAll(".hl,.open,.focus,.down").forEach((e) => e.classList.remove("hl", "open", "focus", "down"));
        slide.querySelectorAll(".x-typed").forEach((e) => { e.textContent = ""; });
        const wv = slide.querySelector(".x-wval"); if (wv) wv.textContent = "Pictures";
        const pics = slide.querySelector(".x-wpics"); if (pics) pics.classList.add("sel");
        const desk = slide.querySelector(".x-wdesk"); if (desk) desk.classList.remove("sel");
        if (cur) { cur.classList.remove("text", "press"); place(lr.clientWidth * .62, lr.clientHeight * .82, 0); }
      };
      // Posição dentro da ilustração (o cursor é filho de .lr)
      function place(x, y, ms) {
        if (!cur) return;
        cur.style.setProperty("--cd", ms + "ms");
        cur.style.setProperty("--cx", Math.round(x) + "px");
        cur.style.setProperty("--cy", Math.round(y) + "px");
      }
      function pointOf(el, fx, fy) {
        const a = el.getBoundingClientRect(), b = lr.getBoundingClientRect();
        // a ilustração pode estar reduzida (o protótipo encolhe a janela): volta para o tamanho dela
        const k = b.width / lr.offsetWidth || 1;
        return [(a.left - b.left + a.width * (fx == null ? .5 : fx)) / k, (a.top - b.top + a.height * (fy == null ? .55 : fy)) / k];
      }
      const chk = () => { if (!alive()) throw new Error("stop"); };
      async function move(el, ms, fx, fy) { chk(); const [x, y] = pointOf(el, fx, fy); place(x, y, ms); await sleep(ms + 60); }
      async function click(el) { chk(); cur && cur.classList.add("press"); if (el) el.classList.add("down"); await sleep(140); cur && cur.classList.remove("press"); if (el) el.classList.remove("down"); await sleep(120); }
      async function type(el, text) { for (const ch of text) { chk(); el.textContent += ch; await sleep(110); } }
      const scripts = {
        1: async () => {   // File › New Catalog…
          const file = q(".x-file"), menu = q(".lr-menu"), item = q(".x-target");
          await sleep(500); await move(file, 900); await click(); file.classList.add("hl"); menu.classList.add("open");
          await sleep(450); await move(item, 600, .35); item.classList.add("hl"); await sleep(350); await click(); await sleep(1400);
        },
        2: async () => {
          if (st.os === "win") {   // Desktop à esquerda, nome, Create
            const desk = q(".x-wdesk"), pics = q(".x-wpics"), name = q(".x-name"), typed = name.querySelector(".x-typed"), create = q(".x-create");
            await sleep(500); await move(desk, 900, .4); desk.classList.add("hl"); await click(); desk.classList.remove("hl"); pics.classList.remove("sel"); desk.classList.add("sel");
            await sleep(300); await move(name, 700, .3); cur.classList.add("text"); await click(); name.classList.add("focus");
            await sleep(250); await type(typed, "Template"); await sleep(400); cur.classList.remove("text");
            await move(create, 800); await click(create); await sleep(1400);
          } else {                 // nome, Where › Desktop, Create
            const name = q(".x-name"), typed = name.querySelector(".x-typed"), where = q(".x-where"), dd = q(".x-dd"), opt = dd.children[0], create = q(".x-create");
            await sleep(500); await move(name, 900, .3); cur.classList.add("text"); await click(); name.classList.add("focus");
            await sleep(250); await type(typed, "Template"); await sleep(400); cur.classList.remove("text"); name.classList.remove("focus");
            await move(where, 700, .5); await click(); dd.classList.add("open");
            await sleep(350); await move(opt, 500, .3); opt.classList.add("hl"); await sleep(300); await click();
            dd.classList.remove("open"); opt.classList.remove("hl"); where.querySelector(".x-wval").textContent = "Desktop";
            await sleep(350); await move(create, 800); await click(create); await sleep(1400);
          }
        },
        4: async () => {   // Relaunch
          const go = q(".x-go");
          await sleep(700); await move(go, 1000); await click(go); await sleep(1600);
        },
      };
      if (lr) lr.classList.remove("fade");
      reset();
      const run = scripts[step];
      if (!run || !cur) return;
      if (reduced()) return;   // sem movimento: fica a primeira imagem do passo
      (async () => {
        await sleep(30);
        let first = true;
        while (alive()) {
          // Antes de recomeçar, tudo some devagar (0,45 s), volta ao começo e reaparece
          if (!first) { lr.classList.add("fade"); await sleep(480); if (!alive()) { lr.classList.remove("fade"); return; } }
          reset(); await sleep(40); lr.classList.remove("fade");
          if (!first) await sleep(500);
          first = false;
          try { await run(); } catch (e) { return; }
        }
      })();
    }
    function close() {
      playToken++; playing = -1;
      clearTimeout(timer); clearTimeout(advanceTimer); advanceTimer = 0;
      st = null;
      $g("catGuideOverlay").classList.add("hidden");
    }
    function open(opts) {
      st = Object.assign({ variant: "first", os: "mac", project: "", from: "", to: "", step: 0, found: false }, opts);
      $g("catGuideOverlay").classList.remove("hidden");
      render();
      poll();
      $g("cgNext").focus();
    }
    $g("cgNext").addEventListener("click", () => {
      if (!st) return;
      if (st.step < SLIDES.length - 1) { st.step++; render(); return; }
      const api = st.api; close(); api.send();
    });
    $g("cgBack").addEventListener("click", () => { if (st && st.step > 0) { st.step--; render(); } });
    $g("cgCancel").addEventListener("click", () => { if (!st) return; const api = st.api; close(); api.cancel && api.cancel(); });
    $g("cgOpen").addEventListener("click", () => { if (!st) return; const api = st.api; close(); api.openSettings(); });
    document.addEventListener("keydown", (e) => {
      if (!st) return;
      if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); $g("cgNext").click(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); $g("cgBack").click(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); $g("cgCancel").click(); }
    }, true);
    return { open, close, isOpen: () => !!st, _found: () => { if (st) { st.found = true; render(); } } };
  })();

  function sessionContextMenu(e, s) {
    const items = [];
    items.push({ label: (s.label ? "Rename label…" : "Add label…"), onClick: () => editSessionLabel(s) });
    if (s.label) items.push({ label: "Remove label", onClick: () => setSessionLabelUndoable(s, "") });
    items.push({ label: "Show session", onClick: () => showSession(s) });
    // Edit in Lightroom Classic, Done editing e Delete edits… saíram daqui: ficam no Export › Edit (M1, 2026-11-07)
    items.push({ label: s.inProject ? "Open originals folder" : "Open folder", onClick: () => {
      if (typeof window.openSessionFolder !== "function") { toast("This build cannot open session folders yet. Build the app again.", 8000); return; }
      window.openSessionFolder(s.name);
    } });
    if (s.inProject) items.push({ label: "Open edited folder", sub: s.edited > 0 ? s.edited + " edited" : "", disabled: !(s.edited > 0), dim: !(s.edited > 0), onClick: () => {
      if (typeof window.openEditedFolder !== "function") { toast("This build cannot open the Edited folder yet. Build the app again.", 8000); return; }
      window.openEditedFolder(s.name);
    } });
    if (project.open) {
      items.push("-");
      items.push({ label: s.inProject ? "Remove from project" : "Add to project", onClick: () => moveToProject(s.name, !s.inProject) });
    }
    items.push("-");
    items.push({ label: "Delete session…", danger: true, onClick: () => deleteSessionAsk(s) });
    popupMenuAt(e.clientX, e.clientY, items);
  }
  function setSessionLabelUndoable(s, after) {
    const before = s.label || "";
    if (before === after) return;
    window.setSessionLabel(s.name, after);
    toast(after ? 'Label "' + after + '" on ' + sessionLabel(s.name).date : "Label removed from " + sessionLabel(s.name).date);
    recordAction({ label: after ? 'Label "' + after + '" on ' + sessionLabel(s.name).date : "Remove label from " + sessionLabel(s.name).date,
                   undo: () => window.setSessionLabel(s.name, before), redo: () => window.setSessionLabel(s.name, after) });
  }
  // Rótulos já usados nas outras sessões: sugestões num menu do app, abaixo do campo
  function editManyLabels(list) {
    const input = $("promptInput");
    delete input.dataset.folderName;
    if (promptSuggestOff) promptSuggestOff();
    promptSuggestOff = attachSuggest(input, () => labelSuggestions(""));
    const same = list.every((x) => (x.label || "") === (list[0].label || "")) ? list[0].label || "" : "";
    const had = list.filter((x) => x.label).length;
    promptDialog("Add label", "A short name for the " + list.length + " selected sessions (shown next to the date)." + (had ? " It replaces the labels they have now." : ""), same, "Add",
      (v) => !v ? "Type a label." : v.length > 60 ? "Up to 60 characters." : "", (v) => setManyLabels(list, v));
  }
  function setManyLabels(list, after) {
    const before = list.map((x) => [x.name, x.label || ""]);
    const apply = (pairs) => pairs.forEach(([name, label]) => window.setSessionLabel(name, label));
    apply(list.map((x) => [x.name, after]));
    const what = after ? 'Label "' + after + '" on ' + plural(list.length, "session", "sessions") : "Labels removed from " + plural(list.length, "session", "sessions");
    toast(what);
    recordAction({ label: after ? 'Label "' + after + '" on ' + plural(list.length, "session", "sessions") : "Remove labels from " + plural(list.length, "session", "sessions"),
                   undo: () => apply(before), redo: () => apply(list.map((x) => [x.name, after])) });
  }
  function labelSuggestions(except) {
    return [...new Set(sessions.filter((x) => x.label && x.name !== except).map((x) => x.label))].sort((a, b) => a.localeCompare(b));
  }
  // Liga um campo de texto a uma lista de sugestões (filtra ao digitar; ↑ ↓ Enter escolhem; clique também)
  function attachSuggest(input, getItems, onPick) {
    let box = null, items = [], active = -1;
    const close = () => { if (box) { box.remove(); box = null; } items = []; active = -1; };
    const render = () => {
      const q = input.value.trim().toLowerCase();
      // Só depois de digitar algo (campo vazio não sugere)
      items = q ? getItems().filter((l) => l.toLowerCase() !== q && l.toLowerCase().includes(q)) : [];
      if (!items.length) { close(); return; }
      if (!box) {
        box = el("div", "suggest");
        box.addEventListener("pointerdown", (e) => e.preventDefault());  // não tira o foco do campo
        document.body.appendChild(box);
      }
      box.innerHTML = "";
      items.forEach((l, i) => {
        const b = el("button", "suggest-item" + (i === active ? " active" : ""), l);
        b.type = "button";
        b.addEventListener("click", () => { input.value = l; close(); onPick && onPick(l); });
        box.appendChild(b);
      });
      const r = input.getBoundingClientRect();
      box.style.left = r.left + "px"; box.style.top = (r.bottom + 4) + "px"; box.style.width = r.width + "px";
    };
    const onInput = () => { active = -1; render(); };
    const onBlur = () => setTimeout(close, 120);
    const onKey = (e) => {
      if (!box) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = e.key === "ArrowDown" ? (active + 1) % items.length : (active - 1 + items.length) % items.length;
        render();
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault(); e.stopImmediatePropagation();
        input.value = items[active]; close(); onPick && onPick(items[active]);
      } else if (e.key === "Escape") { e.stopImmediatePropagation(); close(); }
    };
    input.addEventListener("input", onInput);
    input.addEventListener("focus", onInput);
    input.addEventListener("blur", onBlur);
    input.addEventListener("keydown", onKey, true);
    return () => { close(); input.removeEventListener("input", onInput); input.removeEventListener("focus", onInput); input.removeEventListener("blur", onBlur); input.removeEventListener("keydown", onKey, true); };
  }
  let promptSuggestOff = null;
  function editSessionLabel(s) {
    const input = $("promptInput");
    delete input.dataset.folderName;
    if (promptSuggestOff) promptSuggestOff();
    promptSuggestOff = attachSuggest(input, () => labelSuggestions(s.name));
    promptDialog(s.label ? "Rename label" : "Add label", "A short name for the session " + sessionLabel(s.name).date + " (shown next to the date).", s.label || "", s.label ? "Rename" : "Add",
      (v) => v.length > 60 ? "Up to 60 characters." : "", (v) => setSessionLabelUndoable(s, v));
  }
  // Menu numa posição da tela (botão direito): sempre à direita do ponteiro; se não couber, encosta na borda direita
  function popupMenuAt(x, y, items) {
    const m = buildMenu(items);
    document.body.appendChild(m);
    const left = Math.min(x + 2, window.innerWidth - m.offsetWidth - 8);
    const top = Math.min(y + 2, window.innerHeight - m.offsetHeight - 8);
    m.style.left = Math.max(8, left) + "px"; m.style.top = Math.max(8, top) + "px";
    m.anchor = document.activeElement !== document.body ? document.activeElement : null;
    openMenu = m;
    armMenuClose(m);
    menuKeyboardStart(m);
  }
  function buildMenu(items) {
    closeMenu();
    const m = el("div", "app-menu project-menu");
    m.setAttribute("role", "menu");
    items.forEach((it) => {
      if (it === "-") { m.appendChild(document.createElement("hr")); return; }
      if (it.html) { m.appendChild(it.html); return; }
      const b = el("button", (it.dim ? "dim " : "") + (it.name ? "name " : "") + (it.danger ? "danger" : ""), it.label);
      b.setAttribute("role", "menuitem");
      if (it.sub) { const k = el("span", "app-menu-key", it.sub); b.appendChild(k); }
      if (it.disabled) b.disabled = true;
      b.addEventListener("click", () => { closeMenu(); it.onClick && it.onClick(); });
      m.appendChild(b);
    });
    return m;
  }
  function armMenuClose(m) {
    // pointerdown, não mousedown: as linhas de sessão cancelam o mousedown (arraste) e o menu não fecharia
    setTimeout(() => {
      const away = (e) => { if (!m.contains(e.target)) { closeMenu(); document.removeEventListener("pointerdown", away, true); } };
      document.addEventListener("pointerdown", away, true);
    }, 0);
  }
  function popupMenu(anchor, items, align) {
    const m = buildMenu(items);
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    m.style.top = Math.round(r.bottom + 6) + "px";
    if (align === "right") m.style.right = Math.round(window.innerWidth - r.right) + "px";
    else m.style.left = Math.round(Math.min(r.left, window.innerWidth - m.offsetWidth - 12)) + "px";
    m.anchor = anchor;
    openMenu = m;
    armMenuClose(m);
    menuKeyboardStart(m);
  }
  // Teclado nos menus do app: aberto pelo teclado, o foco vai para a primeira opção; ↑ ↓ (Home/End)
  // andam pelas opções, Enter escolhe, Esc fecha e volta para o botão; o Tab fecha e segue (tratador do Tab)
  function menuItems(m) { return [...m.querySelectorAll("button")].filter((b) => !b.disabled && b.getClientRects().length > 0); }
  function menuKeyboardStart(m) {
    if (!document.documentElement.classList.contains("kbd-focus")) return;
    const first = menuItems(m).find((b) => !b.classList.contains("project-menu-clear")) || menuItems(m)[0];
    if (first) first.focus();
  }
  document.addEventListener("keydown", (e) => {
    if (!openMenu || selectMenu) return;
    const m = openMenu;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopImmediatePropagation();
      const anc = m.anchor; closeMenu();
      if (anc && anc.isConnected) anc.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault(); e.stopImmediatePropagation();
    document.documentElement.classList.add("kbd-focus");
    const list = menuItems(m);
    if (!list.length) return;
    const i = list.indexOf(document.activeElement);
    const j = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1
      : i < 0 ? (e.key === "ArrowDown" ? 0 : list.length - 1)
      : Math.max(0, Math.min(list.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
    list[j].focus();
  }, true);
  function projectMenuItems(withCurrent) {
    const items = [];
    if (project.open) {
      if (withCurrent) {
        const h = el("div", "project-menu-current");
        h.innerHTML = '<span class="project-menu-label" style="padding:0">Current</span><b></b><small></small>';
        h.querySelector("b").textContent = project.name;
        h.querySelector("small").textContent = project.folder + (project.available === false ? "  ·  not reachable" : "");
        items.push({ html: h });
      }
      const off = project.available === false;  // pasta fora do ar: só o que não precisa dela
      if (off) items.push({ label: "Check the folder again", onClick: reloadProjectNow });
      items.push({ label: "Project window…", onClick: openProjectWindow });
      items.push({ label: "Open folder", onClick: () => window.projectOpenFolder(), disabled: off, dim: off });
      items.push({ label: "Rename project…", onClick: renameProject, disabled: off, dim: off });
      items.push("-");
    }
    return items;
  }
  // Lista de recentes + abrir/novo/fechar; abre o menu já com os recentes carregados
  function openProjectMenu(anchor, align, withCurrent) {
    // O menu abre na hora com o que está na tela; a releitura do projeto (pasta que voltou, contagens)
    // corre em paralelo e atualiza a barra — ela não pode segurar o clique
    openProjectMenuNow(anchor, align, withCurrent);
    refreshProject();
  }
  function openProjectMenuNow(anchor, align, withCurrent) {
    Promise.resolve(window.projectRecent && window.projectRecent()).then((r) => {
      const recent = ((r && r.projects) || []).filter((p) => !project.open || p.folder !== project.folder);
      const items = projectMenuItems(withCurrent);
      if (recent.length) {
        // "Recent" à esquerda e, na mesma linha à direita, "Clear recent" discreto (texto, acende no hover)
        const lab = el("div", "project-menu-label project-menu-recent", "Recent");
        if (typeof window.projectRecentSet === "function") {
          const clear = el("button", "project-menu-clear", "Clear recent");
          clear.type = "button";
          clear.title = "Empty this list (Cmd/Ctrl+Z brings it back)";
          clear.addEventListener("click", (e) => { e.stopPropagation(); closeMenu(); clearRecentProjects(((r && r.projects) || []).map((p) => p.folder)); });
          lab.appendChild(clear);
        }
        items.push({ html: lab });
        recent.slice(0, 5).forEach((p) => items.push({
          label: p.name, name: true, sub: p.available ? "" : "not reachable", disabled: !p.available, dim: !p.available,
          onClick: () => Promise.resolve(window.projectOpen(p.folder)).then(projectResult),
        }));
        items.push("-");
      }
      items.push({ label: project.open ? "Switch project…" : "Open project…", onClick: pickProject });  // a mesma janela de recentes do "Switch…"
      items.push({ label: "New project…", onClick: newProject });
      if (project.open) items.push({ label: "Close project", onClick: closeProjectUndoable });
      if (project.open) items.push({ label: "Delete project…", danger: true, onClick: deleteProjectAsk });
      popupMenu(anchor, items, align);
    });
  }
  // ---- Segurar e arrastar uma sessão (eventos de ponteiro, como a lista de câmeras) ----
  // Alvos: o botão do projeto na barra (entra no projeto) e o grupo "Not in project" (sai).
  let notInProjectOpen = false;  // grupo "Not in project" aberto?
  let pendingProjectFocus = false;  // projeto recém-aberto: selecionar a primeira sessão dele quando a lista chegar
  let sessDrag = null;
  // Retângulo do grupo do projeto na lista (do alto da lista até o divisor "Not in project"),
  // em coordenadas da tela, já cortado pela caixa da coluna (o que está rolado para fora não conta)
  function projectGroupRect() {
    const aside = ui.sessionList.parentElement;
    const list = ui.sessionList.getBoundingClientRect(), box = aside.getBoundingClientRect();
    const divider = ui.sessionList.querySelector(".folder-divider");
    const rawTop = list.top - 4, rawBottom = divider ? divider.getBoundingClientRect().top - 6 : list.bottom;
    const top = Math.max(rawTop, box.top), bottom = Math.min(rawBottom, box.bottom - 2);
    return { left: box.left + 6, top, width: aside.clientWidth - 12, height: Math.max(0, bottom - top), rawTop, rawBottom };
  }
  // Posição da zona dentro da coluna (rola junto; a coluna corta e a barra de rolagem fica por cima)
  function placeDropZone(zone, toProject) {
    const aside = ui.sessionList.parentElement;
    const r = toProject ? projectGroupRect() : outsideGroupRect(), box = aside.getBoundingClientRect();
    if (!r) { zone.style.display = "none"; return; }
    zone.style.display = "";
    zone.style.left = "6px"; zone.style.right = "6px";
    zone.style.top = (r.rawTop - box.top + aside.scrollTop) + "px";
    zone.style.height = Math.max(40, r.rawBottom - r.rawTop) + "px";
  }
  // Retângulo do grupo "Not in project" (do divisor até o fim da lista), cortado pela coluna
  function outsideGroupRect() {
    const aside = ui.sessionList.parentElement;
    const list = ui.sessionList.getBoundingClientRect(), box = aside.getBoundingClientRect();
    const divider = ui.sessionList.querySelector(".folder-divider");
    if (!divider) return null;
    // Vai até o fim da coluna: soltar em qualquer ponto abaixo do divisor tira do projeto
    const rawTop = divider.getBoundingClientRect().top - 4, rawBottom = Math.max(list.bottom, box.bottom - 8, rawTop + 64);
    const top = Math.max(rawTop, box.top), bottom = Math.min(rawBottom, box.bottom - 2);
    return { left: box.left + 6, top, width: aside.clientWidth - 12, height: Math.max(0, bottom - top), rawTop, rawBottom };
  }
  // Em cima de um botão (com uma folga em volta, para facilitar soltar em botões pequenos)
  function overNode(x, y, node, pad) {
    const r = node.getBoundingClientRect(), p = pad === undefined ? 8 : pad;
    return r.width > 0 && x >= r.left - p && x <= r.right + p && y >= r.top - p && y <= r.bottom + p;
  }
  function inRect(x, y, r) { return r && x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height; }
  function sessDropTarget(x, y) {
    const d = sessDrag;
    const under = document.elementFromPoint(x, y);
    if (!under) return null;
    const trashBtn = trashTarget();
    if (trashBtn && overNode(x, y, trashBtn)) return { el: trashBtn, trash: true };
    if (!project.open) return null;
    if (!d.s.inProject) {
      if (under.closest("#projectBarBtn")) return { el: $("projectBarBtn"), toProject: true };
      if (d.zone && inRect(x, y, projectGroupRect())) return { el: d.zone, toProject: true };
    } else if (d.zone && (inRect(x, y, outsideGroupRect()) || under.closest(".folder-divider"))) {
      return { el: d.zone, toProject: false };
    }
    return null;
  }
  function sessPointerDown(e, li, s, multi) {
    if (e.button !== 0 || e.target.closest("button")) return;
    if (busy) { if (!multi && (!currentSession || currentSession.name !== s.name)) showSession(s); return; }  // ocupado: escolhe, mas não arrasta
    if (sessDrag) sessEndDrag(null);
    e.preventDefault();  // sem seleção de texto pelo caminho do arraste (o clique continua valendo)
    // Várias marcadas: vão juntas as do mesmo lado da segurada (todas do projeto, ou todas de fora)
    let names = null, all = null;
    if (multi) {
      all = sessions.filter((x) => sessSel.has(x.name)).map((x) => x.name);
      names = all.filter((n) => !!sessions.find((x) => x.name === n).inProject === !!s.inProject);
      if (names.length < 2) names = null;
      if (all.length < 2) all = null;
    }
    // A sessão segurada passa a ser a selecionada (a lista é redesenhada: pega a linha nova)
    if (!all && (!currentSession || currentSession.name !== s.name)) {
      showSession(s);
      li = ui.sessionList.querySelector('li.folder[data-name="' + CSS.escape(s.name) + '"]') || li;
    }
    sessDrag = { li, s, names, all, x: e.clientX, y: e.clientY, moved: false, ghost: null, over: null };
    li.setPointerCapture(e.pointerId);
    li.onpointermove = sessPointerMove;
    li.onpointerup = (ev) => {
      const d = sessDrag;
      if (d && !d.moved && d.all) {
        // Clique simples (sem arrastar) numa das marcadas: desfaz a seleção e abre essa sessão
        sessEndDrag(null);
        sessSel.clear();
        if (!currentSession || currentSession.name !== s.name) showSession(s); else renderSessionList();
        return;
      }
      sessEndDrag(d && d.moved ? sessDropTarget(ev.clientX, ev.clientY) : null);
    };
    // Se a linha sumir no meio (lista redesenhada) ou o sistema cancelar, termina sem soltar
    li.onpointercancel = () => sessEndDrag(null);
    li.onlostpointercapture = () => { if (sessDrag && sessDrag.li === li && !sessDrag.ending) sessEndDrag(null); };
  }
  function sessPointerMove(e) {
    const d = sessDrag;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    if (!d.moved) {
      d.moved = true;
      d.li.classList.add("dragging");
      if (d.all) ui.sessionList.querySelectorAll("li.folder.multi").forEach((x) => x.classList.add("dragging"));
      document.body.classList.add("session-drag", d.s.inProject ? "from-project" : "from-app");
      // Fantasma: cópia da linha que segue o ponteiro
      const r = d.li.getBoundingClientRect();
      d.ghost = d.li.cloneNode(true);
      d.ghost.className = "folder session-ghost";
      d.ghost.style.width = Math.max(r.width, 260) + "px";
      d.ghost.style.left = r.left + "px"; d.ghost.style.top = r.top + "px";
      if (d.all) {
        // Várias: o fantasma vira uma pilha com a contagem
        d.ghost.classList.add("stack");
        d.ghost.appendChild(el("span", "session-ghost-count", plural(d.all.length, "session", "sessions")));
      }
      document.body.appendChild(d.ghost);
      // Zona tracejada: a área do projeto (sessão de fora) ou a área "Not in project" (sessão do projeto)
      if (project.open) d.zone = el("div", "session-drop-zone" + (d.s.inProject ? " out" : ""));
      const what = d.names ? plural(d.names.length, "session", "sessions") + " " : "";
      if (d.zone) d.zone.innerHTML = '<span>' + (d.s.inProject ? "Drop to remove " + what + "from project" : "Drop to add " + what + "to project") + '</span>';
      if (d.zone) ui.sessionList.parentElement.appendChild(d.zone);
      const t = trashTarget();
      if (t) t.classList.add("drop-here");
    }
    if (d.zone) placeDropZone(d.zone, !d.s.inProject);
    d.ghost.style.transform = "translate(" + dx + "px," + dy + "px)";
    const t = sessDropTarget(e.clientX, e.clientY);
    const el2 = t ? t.el : null;
    if (d.over !== el2) {
      if (d.over) d.over.classList.remove("drop-ok");
      if (el2) el2.classList.add("drop-ok");
      d.over = el2;
    }
  }
  function sessEndDrag(target) {
    const d = sessDrag;
    if (!d) return;
    d.ending = true;
    sessDrag = null;
    d.li.onpointermove = d.li.onpointerup = d.li.onpointercancel = d.li.onlostpointercapture = null;
    d.li.classList.remove("dragging");
    ui.sessionList.querySelectorAll("li.folder.dragging").forEach((x) => x.classList.remove("dragging"));
    if (d.ghost) d.ghost.remove();
    if (d.zone) d.zone.remove();
    if (d.over) d.over.classList.remove("drop-ok");
    document.body.classList.remove("session-drag", "from-project", "from-app");
    document.querySelectorAll(".drop-here").forEach((x) => x.classList.remove("drop-here"));
    if (!target || busy) return;
    if (target.trash) { deleteSessionsNow(d.all || [d.s.name]); return; }
    if (d.names) moveMany(d.names, target.toProject);
    else moveToProject(d.s.name, target.toProject);
  }
  function moveToProject(name, toProject) {
    const s = sessions.find((x) => x.name === name);
    if (!s || !project.open || !!s.inProject === toProject) return;
    applyMove([name], toProject).then((ok) => {
      if (ok) recordAction({ label: (toProject ? "Add to project: " : "Remove from project: ") + sessionLabel(name).date,
                              undo: () => applyMove([name], !toProject), redo: () => applyMove([name], toProject) });
    });
  }
  // Move de fato (uma ou várias); devolve Promise<true/false>
  function applyMove(names, toProject) {
    if (!project.open) return Promise.resolve(false);
    if (!toProject) notInProjectOpen = true;  // a sessão que saiu fica à vista
    return Promise.resolve(toProject ? window.addToProject(...names) : window.removeFromProject(...names)).then((r) => {
      if (r && r.error) { toast(r.error, 8000); log(r.error, "error"); return false; }
      toast((toProject ? "Added to project: " : "Removed from project: ") + names.map((n) => sessionLabel(n).date).join(", "));
      return true;
    });
  }
  // Pergunta com campo de texto. validate(valor) devolve uma mensagem de erro ou "".
  function promptDialog(title, text, value, okLabel, validate, onOk, opts) {
    opts = opts || {};
    $("promptTitle").textContent = title;
    $("promptText").textContent = text;
    const input = $("promptInput"), err = $("promptError"), extra = $("promptExtra");
    input.value = value || ""; err.textContent = ""; err.classList.add("hidden");
    $("promptOk").textContent = okLabel || "OK";
    // Botão extra à esquerda (ex.: "Choose another folder…" no New project): fecha a caixa e age
    extra.classList.toggle("hidden", !opts.extra);
    extra.textContent = opts.extra ? opts.extra.label : "";
    $("promptReset").classList.add("hidden");  // "Reset to default" só aparece quando quem abriu a caixa pede
    const close = () => { $("promptOverlay").classList.add("hidden"); $("promptOk").onclick = $("promptCancel").onclick = extra.onclick = $("promptReset").onclick = input.onkeydown = null; };
    extra.onclick = opts.extra ? () => { if (!opts.extra.keepOpen) close(); opts.extra.onClick(); } : null;
    let checking = false;
    const ok = () => {
      if (checking) return;
      const v = input.value.trim();
      checking = true;
      // validate pode devolver o aviso na hora ou numa Promise (ex.: perguntar ao app se o nome existe)
      Promise.resolve(validate ? validate(v) : "").then((problem) => {
        checking = false;
        if (problem) { err.textContent = problem; err.classList.remove("hidden"); input.focus(); return; }
        close(); onOk(v);
      }).catch(() => { checking = false; close(); onOk(v); });
    };
    $("promptOk").onclick = ok;
    $("promptCancel").onclick = close;
    input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } if (e.key === "Escape") { e.preventDefault(); close(); } };
    $("promptOverlay").classList.remove("hidden");
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  function renameProject() {
    if (!project.open) return;
    $("promptInput").dataset.folderName = "1";
    promptDialog("Rename project", "The project folder is renamed too (" + project.folder + ").", project.name, "Rename",
      (v) => !v ? "Type a name." : v[0] === "." ? "The name cannot start with a dot." : "",
      (v) => {
        if (v === project.name) return;
        const before = project.name;
        applyRename(v).then((ok) => {
          if (ok) recordAction({ label: 'Rename project "' + before + '" → "' + v + '"', undo: () => applyRename(before), redo: () => applyRename(v) });
        });
      });
  }
  // Renomeia de fato; devolve Promise<true/false>
  function applyRename(name) {
    if (typeof window.projectRename !== "function") { toast("This build cannot rename projects yet. Build the app again.", 8000); return Promise.resolve(false); }
    return Promise.resolve(window.projectRename(name)).then((r) => {
      if (r && r.error) { dialog("Could not rename the project", r.error, [{ label: "OK", primary: true }]); log(r.error, "error"); return false; }
      if (r && r.project) setProject(r.project);
      toast("Project renamed: " + name); log("Project renamed: " + name, "ok");
      refreshSessions();
      return true;
    });
  }
  function projectCounts(sep) {
    return [plural(project.sessions || 0, "session", "sessions"), plural(project.photos || 0, "photo", "photos"),
            project.edited ? project.edited + " edited" : "", fmtBytes(project.bytes)].filter(Boolean).join(sep);
  }
  // =================== Lixeira (etapa 20) ===================
  // Sessões e fotos apagadas ficam 15 dias. A do app fica na pasta de dados; a do Project, dentro da
  // pasta dele (mesmo disco), e só aparece com ele aberto.
  const trash = { count: 0, bytes: 0, days: 15 };
  function setTrashInfo(e) {
    trash.count = e.count || 0; trash.bytes = +e.bytes || 0; trash.days = e.days || 15;
    refreshDeleted();
    const b = $("trashBtn");
    b.classList.toggle("has", trash.count > 0);
    $("trashCount").textContent = trash.count ? shortNum(trash.count) : "";
    fullTrashOpenBtn.querySelector(".trash-count-full").textContent = trash.count ? shortNum(trash.count) : "";
    // Espaço ocupado, sempre em GB (com mais casas quando é pouco)
    const gb = trash.bytes / 1e9;
    $("trashSize").textContent = !trash.count ? "" : gb >= 999.5 ? (gb / 1000 >= 100 ? (gb / 1000).toFixed(0) : (Math.round(gb / 100) / 10).toString()) + " TB"
      : (gb >= 10 ? gb.toFixed(0) : gb >= 0.1 ? gb.toFixed(1) : gb >= 0.01 ? gb.toFixed(2) : "<0.01") + " GB";
    fullTrashOpenBtn.querySelector(".trash-size-full").textContent = $("trashSize").textContent;
    fullTrashOpenBtn.classList.toggle("has", trash.count > 0);
    b.title = trash.count ? "Trash: " + plural(trash.count, "item", "items") + " · " + fmtBytes(trash.bytes) + " · kept " + trash.days + " days"
                          : "Trash: empty. Deleted sessions and photos stay here for " + trash.days + " days.";
    b.setAttribute("aria-label", b.title);
    fullTrashOpenBtn.title = b.title; fullTrashOpenBtn.setAttribute("aria-label", b.title);
    if ($("trashOverlay") && !$("trashOverlay").classList.contains("hidden")) renderTrash();
  }
  const trashRoving = makeRoving({ root: () => $("trashList"), rows: (r) => [...r.querySelectorAll("li.trash-row:not(.part)")], id: (row) => row.dataset.id });
  function agoText(seconds) {
    const days = Math.floor(seconds / 86400);
    if (days >= 1) return days === 1 ? "yesterday" : days + " days ago";
    const hours = Math.floor(seconds / 3600);
    if (hours >= 1) return plural(hours, "hour", "hours") + " ago";
    const minutes = Math.floor(seconds / 60);
    return minutes >= 1 ? plural(minutes, "minute", "minutes") + " ago" : "just now";
  }
  function openTrash() {
    let ov = $("trashOverlay");
    if (!ov) {
      ov = el("div", "overlay hidden"); ov.id = "trashOverlay";
      ov.addEventListener("click", (e) => { if (e.target === ov) closeTrash(); });
      const d = el("div", "dialog trash-dialog tD");
      d.appendChild(el("h3", "", "Trash"));
      d.appendChild(el("p", "trash-sub"));
      const list = el("ul", "trash-list"); list.id = "trashList";
      d.appendChild(list);
      d.appendChild(el("p", "dhint", "Restore on a row also brings back the rows above it. The striped thumbnail with LR is an edit deleted on its own; it comes back with its photo, or alone from ···."));
      const actions = el("div", "dialog-actions");
      const empty = button("Empty trash", () => {
        dialog("Empty the trash?", "Everything in the trash is deleted for good" + (trashProjectName ? ", including the items of the project " + trashProjectName : "") + ". This cannot be undone.", [
          { label: "Cancel" },
          { label: "Empty trash", danger: true, onClick: () => Promise.resolve(window.trashEmpty()).then(() => { toast("Trash emptied"); log("Trash emptied", "ok"); renderTrash(); }) },
        ]);
      }, { kind: "btn-danger" });
      empty.classList.add("trash-empty-btn");
      const all = button("Restore everything", restoreEverything, { title: "Put every session and photo in the trash back where it was" });
      all.classList.add("trash-restore-all");
      actions.append(empty, el("span", "spacer"), all, button("Close", closeTrash));
      d.appendChild(actions);
      ov.appendChild(d);
      document.body.appendChild(ov);
    }
    renderTrash();
    ov.classList.remove("hidden");
  }
  function closeTrash() { const ov = $("trashOverlay"); if (ov) ov.classList.add("hidden"); }
  let trashProjectName = "";
  function renderTrash() {
    if (typeof window.trashList !== "function") return;
    Promise.resolve(window.trashList()).then((r) => {
      const ov = $("trashOverlay"), list = $("trashList");
      if (!ov || !list || !r) return;
      const items = r.items || [];
      trashProjectName = r.project || "";
      const restoredIds = new Set(items.filter((i) => i.restored).map((i) => i.id));
      const top = items.filter((i) => !i.restored && (!i.parent || restoredIds.has(i.parent)));  // os de dentro de um projeto apagado contam no projeto
      const total = top.reduce((t, i) => t + (+i.bytes || 0), 0);
      ov.querySelector(".trash-sub").textContent = "Deleted items stay here for " + r.days + " days. " +
        (top.length ? plural(top.length, "item", "items") + " · " + fmtBytes(total) + "." : "");
      const focusWas = trashRoving.where(document.activeElement);
      list.innerHTML = "";
      ov.querySelector(".trash-empty-btn").disabled = !items.length;
      ov.querySelector(".trash-restore-all").disabled = !items.length;
      if (!items.length) { list.appendChild(el("li", "trash-empty", "The trash is empty.")); return; }
      const now = Date.now() / 1000;
      const tree = trashTree(items);
      [false, true].forEach((inProject) => {
        const group = tree.filter((n) => n.group === inProject);
        if (!group.length) return;
        if (tree.some((n) => n.group !== inProject) || inProject)
          list.appendChild(el("li", "trash-group", inProject ? "In the project " + (r.project || "") : "In the app"));
        // Descendentes de um item (o que foi apagado antes e depende dele), em qualquer nível
        const descendants = (id) => tree.filter((n) => n.under === id).flatMap((n) => [n, ...descendants(n.item.id)]);
        // Os de cima de um item, do mais alto ao mais baixo
        const ancestors = (node) => { const up = []; let cur = node; while (cur && cur.under) { cur = tree.find((n) => n.item.id === cur.under); if (cur) up.unshift(cur); } return up; };
        // Editada apagada antes da foto: linha pequena presa à foto, não um item do mesmo tamanho (decisão do dono, 2026-11-06)
        const compactEdit = (n) => n.item.editsOnly && n.under && tree.some((p) => p.item.id === n.under && !p.item.whole && !p.item.isProject && !p.item.editsOnly);
        group.forEach((node) => {
          const { item, level, blockedBy } = node;
          if (compactEdit(node)) return;
          // Lixeira D (decisão do dono, 2026-11-06, para testar): uma linha baixa por item, a árvore com linhas de
          // ligação, as miniaturas pequenas no fim da linha e o resto no menu ···
          const li = el("li", "trash-row drow lvl" + level + (item.whole ? " is-session" : " is-photos"));
          li.dataset.id = item.id;
          const label = sessionLabel(item.session);
          if (blockedBy || item.restored) li.classList.add("blocked");
          const kindIcon = el("span", "trash-kind");
          // De onde vieram as editadas do item: Lightroom Classic, Photoshop ou os dois (pedido do dono, 2026-11-12)
          const psSet = new Set(item.psBases || []);
          const editBasesOf = item.editsOnly ? (item.bases || []) : (item.editBases || []);
          const psAll = editBasesOf.length > 0 && editBasesOf.every((b) => psSet.has(b)), psSome = editBasesOf.some((b) => psSet.has(b));
          const appWords = psAll ? "Photoshop" : psSome ? "Lightroom Classic and Photoshop" : "Lightroom Classic";
          if (item.editsOnly) { kindIcon.appendChild(el("span", "trash-app lr", psAll ? "Ps" : psSome ? "Ed" : "Lr")); kindIcon.title = "Edited photos from " + appWords; }
          else {
            kindIcon.innerHTML = icon(item.isProject ? "folder" : item.whole ? "session" : "photo", level ? 13 : 15);
            kindIcon.title = item.isProject ? "A whole project" : item.whole ? "A whole session" : "Photos from a session";
          }
          li.appendChild(kindIcon);
          const offDisk = item.isProject && !item.reachable && !item.restored;
          if (offDisk) li.classList.add("offdisk");
          const main = el("div", "trash-main dmain");
          const bases = (item.bases || []).slice().sort();
          const num = (b) => (String(b).match(/^(\d+)_/) || [])[1] || "";
          const parentNode = tree.find((n) => n.item.id === node.under);
          const insideSession = parentNode && parentNode.item.whole && !parentNode.item.isProject && parentNode.item.session === item.session;
          const insidePhoto = parentNode && !parentNode.item.whole && !parentNode.item.isProject && !parentNode.item.editsOnly;
          // O nome: o projeto; a data da sessão; "Photo 01" (ou "3 photos") dentro da sessão dela; senão com a data
          let name;
          if (item.isProject) name = item.session;
          else if (item.whole) name = label.date + (label.detail ? " · " + label.detail : "");
          else {
            const what = item.editsOnly ? (bases.length === 1 && num(bases[0]) ? "Edit of photo " + num(bases[0]) : plural(item.edits, "edit", "edits"))
              : (item.photos === 1 && bases.length === 1 && num(bases[0]) ? "Photo " + num(bases[0]) : plural(item.photos, "photo", "photos"));
            name = what + (insideSession || insidePhoto ? "" : " · " + label.date);
          }
          const title = el("b", "", name);
          if (item.restored) title.appendChild(el("span", "trash-restored", "✓ Restored"));
          main.appendChild(title);
          const left = Math.max(0, Math.ceil((item.deletedAt + r.days * 86400 - now) / 86400));
          const parts = [];
          if (item.isProject) parts.push("Project" + (item.sessions ? " · " + plural(item.sessions, "session", "sessions") : ""));
          else if (item.whole) parts.push("Session");
          else if (item.editsOnly && !(insideSession || insidePhoto)) parts.push(appWords);
          if (+item.bytes) parts.push(fmtBytes(+item.bytes));
          if (item.restored) parts.push("waiting for the " + (item.isProject ? "items from its trash" : "items below"));
          else if (offDisk) parts.push("the disk with this project is not connected");
          else if (blockedBy) parts.push("deleted before the " + (blockedBy.isProject ? "project" : blockedBy.whole ? "session" : "photo"));
          else parts.push(agoText(now - item.deletedAt));
          const meta = el("small", "", parts.join(" · "));
          if (!item.restored && !blockedBy) {
            meta.appendChild(document.createTextNode(" · "));
            meta.appendChild(el("span", left <= 2 ? "soon" : "", left <= 1 ? "less than a day left" : left + " days left"));
          }
          main.appendChild(meta);
          li.appendChild(main);
          // Miniaturas: cada foto do item (selo LR quando a editada foi junto); a editada apagada sozinha antes
          // fica listrada, com o selo LR
          const edits = tree.filter((n) => n.under === item.id && compactEdit(n) && !n.item.restored);
          // Editadas dos dois programas no mesmo item: a linha "Ed" e, embaixo dela, uma linha por programa, com as
          // miniaturas (pedido do dono, 2026-11-13)
          const mixedApps = !!item.editsOnly && psSome && !psAll && !item.restored;
          const thumbStrip = (thumbs) => {
            const strip = el("span", "dthumbs");
            const MAX = 4;
            thumbs.slice(0, MAX).forEach((t) => {
              const d = el("span", "dt" + (t.striped ? " edit" : ""));
              d.title = (t.striped ? "Edit of " : "") + t.base + (t.badge && !t.striped ? " (with its " + (t.ps ? "Photoshop" : "Lightroom Classic") + " edit)" : "");
              if (num(t.base)) d.appendChild(el("i", "", num(t.base)));
              if (t.badge) d.appendChild(el("u", "", t.ps ? "PS" : "LR"));
              strip.appendChild(d);
              if (typeof window.trashThumb === "function")
                Promise.resolve(window.trashThumb(t.id, t.base, t.edited ? "edited" : "")).then((url) => {
                  if (url) d.style.backgroundImage = (t.striped ? "repeating-linear-gradient(135deg, rgba(0,255,65,.28) 0 4px, transparent 4px 8px), " : "") + 'url("' + url + '")';
                }).catch(() => {});
            });
            if (thumbs.length > MAX) strip.appendChild(el("span", "dt more", "+" + (thumbs.length - MAX)));
            strip.setAttribute("aria-label", plural(thumbs.length, "photo", "photos") + " in this item");
            return strip;
          };
          const editThumb = (b) => ({ base: b, edited: true, badge: true, striped: true, id: item.id, ps: psSet.has(b) });
          if (!item.isProject && !item.restored && !mixedApps) {
            const thumbs = [];
            const withEdit = new Set(item.editsOnly ? [] : item.editBases || []);
            bases.forEach((b) => thumbs.push({ base: b, edited: !!item.editsOnly, badge: item.editsOnly || withEdit.has(b), striped: !!item.editsOnly, id: item.id, ps: psSet.has(b) }));
            edits.forEach((n) => (n.item.bases || []).slice().sort().forEach((b) => thumbs.push({ base: b, edited: true, badge: true, striped: true, id: n.item.id, ps: (n.item.psBases || []).includes(b) })));
            if (thumbs.length) li.appendChild(thumbStrip(thumbs));
          }
          if (!item.restored) {
            const below = descendants(item.id).filter((n) => !n.item.restored);
            const up = ancestors(node).filter((a) => !a.item.restored).map((a) => a.item.isProject ? "the project" : a.item.whole ? "the session" : "the photo");
            const restore = button("Restore", () => {
              // De baixo: traz junto os de cima. De cima com coisas embaixo: pergunta se traz tudo
              if (blockedBy) { restoreEverything(new Set([...ancestors(node).map((a) => a.item.id), item.id])); return; }
              if (!below.length) { restoreTrashItem(item, label); return; }
              const counts = [["session", "sessions", (o) => o.whole && !o.isProject], ["photo item", "photo items", (o) => !o.whole && !o.isProject && !o.editsOnly], ["edit", "edits", (o) => o.editsOnly]]
                .map(([one, many, f]) => { const k = below.filter((n) => f(n.item)).length; return k ? plural(k, one, many) : ""; }).filter(Boolean);
              const what = item.isProject ? "the project" : item.whole ? "the session" : item.photos === 1 ? "the photo" : "the photos";
              dialog("Restore " + what + "?", "The trash also has " + counts.join(", ") + " deleted before " + what + ". Restore them too?", [
                { label: "Cancel" },
                { label: "Only " + what, onClick: () => restoreTrashItem(item, label) },
                { label: "Restore all", primary: true, onClick: () => restoreEverything(new Set([item.id, ...below.map((n) => n.item.id)])) },
              ]);
            }, { kind: "btn-secondary btn-small", title: blockedBy ? "Also brings back " + up.reverse().join(" and ") : item.isProject ? "Put the project folder back" : item.whole ? "Put the session back in the list" : "Put the photos back in their session" });
            if (offDisk) { restore.disabled = true; restore.title = "Connect the disk with this project first"; }
            li.appendChild(restore);
            // ···: apagar de vez (leva junto o que dependia dele) e, para a editada apagada antes da foto, voltar ou apagar só ela
            const linked = tree.filter((n) => n.under === item.id).map((n) => n.item).filter((o) => !o.restored);
            const deleteRow = () => dialog("Delete permanently?", (item.isProject ? "The project " + item.session + " and everything in its folder" : (item.editsOnly ? (item.edits === 1 ? "This edit of " : "These edits of ") : item.whole ? "The session " : item.photos === 1 ? "This photo of " : "These photos of ") + label.date) + " will be deleted for good" +
              (linked.length ? (item.isProject ? ", together with " + plural(linked.length, "item", "items") + " that " + (linked.length === 1 ? "was" : "were") + " in its trash"
                : ", together with " + plural(linked.reduce((t, o) => t + (o.photos || o.edits || 0), 0), "photo", "photos") + " of it deleted before") : "") + ". This cannot be undone.", [
              { label: "Cancel" },
              { label: "Delete permanently", danger: true, onClick: () => Promise.all([item, ...(item.isProject ? [] : linked)].map((o) => window.trashDelete(o.id))).then(() => { log("Deleted permanently from the trash: " + (item.isProject ? item.session : label.date), "tech"); renderTrash(); }) },
            ]);
            const more = button("···", () => {
              const entries = [];
              edits.forEach((n) => {
                const e = n.item;
                const which = (e.bases || []).length === 1 && num(e.bases[0]) ? "the edit of photo " + num(e.bases[0]) : plural(e.edits, "edit", "edits");
                entries.push({ label: "Restore " + which, onClick: () => restoreEverything(new Set([...ancestors(n).map((a) => a.item.id), e.id])) });
                entries.push({ label: "Delete " + which + " permanently", danger: true, onClick: () => dialog("Delete permanently?", (e.edits === 1 ? "This edit" : "These edits") + " will be deleted for good. This cannot be undone.", [
                  { label: "Cancel" }, { label: "Delete permanently", danger: true, onClick: () => Promise.resolve(window.trashDelete(e.id)).then(() => renderTrash()) }]) });
              });
              if (entries.length) entries.push("-");
              entries.push({ label: "Delete permanently", danger: true, disabled: offDisk, onClick: deleteRow });
              popupMenu(more, entries, "right");
            }, { kind: "btn-link btn-small dmore", title: "More" });
            more.setAttribute("aria-label", "More for " + name);
            li.appendChild(more);
          }
          list.appendChild(li);
          if (mixedApps) {
            [false, true].forEach((ps) => {
              const mine = bases.filter((x) => psSet.has(x) === ps);
              if (!mine.length) return;
              const sub = el("li", "trash-row drow part lvl" + Math.min(4, level + 1));
              const seal = el("span", "trash-kind"); seal.appendChild(el("span", "trash-app lr", ps ? "Ps" : "Lr")); seal.title = "Edited photos from " + (ps ? "Photoshop" : "Lightroom Classic");
              sub.appendChild(seal);
              const m = el("div", "trash-main dmain");
              m.appendChild(el("b", "", mine.length === 1 && num(mine[0]) ? "Edit of photo " + num(mine[0]) : plural(mine.length, "edit", "edits")));
              m.appendChild(el("small", "", ps ? "Photoshop" : "Lightroom Classic"));
              sub.appendChild(m);
              sub.appendChild(thumbStrip(mine.map(editThumb)));
              list.appendChild(sub);
            });
          }
        });
      });
      trashRoving.apply();
      if (focusWas && !trashRoving.focusAt(focusWas.id, focusWas.i)) {
        const first = list.querySelector("li.trash-row button") || ov.querySelector(".dialog-actions button:not(:disabled)");
        if (first && document.documentElement.classList.contains("kbd-focus")) first.focus();
      }
    });
  }
  // Árvore da lixeira: projeto → sessões → fotos (o que foi apagado antes e depende do de cima fica abaixo
  // dele, recuado). blockedBy = o de cima, enquanto ele não for restaurado; under = id do de cima.
  function trashTree(items) {
    const out = [];
    const used = new Set();
    // Editada apagada antes da foto dela (Delete edits e depois Delete photo): fica embaixo da foto, como as fotos
    // embaixo da sessão (decisão do dono, 2026-11-06)
    const editParent = (e) => e.editsOnly ? items.find((p) => !p.whole && !p.editsOnly && !p.isProject && !p.restored && p.session === e.session
      && !!p.inProject === !!e.inProject && trashLater(p, e) && (p.bases || []).some((b) => (e.bases || []).includes(b))) : null;
    const photosOf = (session, pool) => pool.filter((x) => !x.whole && !used.has(x.id) && x.session === session.session && trashLater(session, x) && !editParent(x));
    const add = (item, level, parentItem, group) => {
      used.add(item.id);
      out.push({ item, level, under: parentItem ? parentItem.id : "", blockedBy: parentItem && !parentItem.restored ? parentItem : null, group });
      if (!item.whole && !item.editsOnly && !item.isProject)
        items.filter((e) => !used.has(e.id) && editParent(e) === item).forEach((e) => add(e, level + 1, item, group));
    };
    const addSession = (sess, level, parentItem, pool, group) => {
      add(sess, level, parentItem, group);
      if (sess.whole) photosOf(sess, pool).forEach((ph) => add(ph, level + 1, sess, group));
    };
    const tops = items.filter((i) => !i.parent);
    [false, true].forEach((inProject) => {
      const pool = tops.filter((i) => !!i.inProject === inProject);
      // fotos que dependem de uma sessão do mesmo grupo entram depois dela
      const dependent = (o) => (!o.whole && !o.isProject && pool.some((w) => w.whole && !w.isProject && w.session === o.session && trashLater(w, o))) || !!editParent(o);
      pool.forEach((o) => {
        if (used.has(o.id) || dependent(o)) return;
        if (o.isProject) {
          add(o, 0, null, inProject);
          const kids = items.filter((x) => x.parent === o.id);
          const kidDependent = (k) => (!k.whole && kids.some((w) => w.whole && w.session === k.session && trashLater(w, k))) || !!editParent(k);
          kids.forEach((k) => { if (!used.has(k.id) && !kidDependent(k)) addSession(k, 1, o, kids, inProject); });
        } else addSession(o, 0, null, pool, inProject);
      });
    });
    return out;
  }
  // a foi apagado depois de b? (ordem exata em texto: números do mesmo tamanho; senão, pelos segundos)
  function trashLater(a, b) {
    const x = String(a.order || ""), y = String(b.order || "");
    if (x && y && x.length === y.length) return x > y;
    return a.deletedAt > b.deletedAt;
  }
  function restoreTrashItem(item, label) {
    Promise.resolve(window.trashRestore(item.id)).then((r) => {
      if (!r || !r.ok) { toast((r && r.error) || "Could not restore this item.", 8000, { warn: true }); return; }
      if (item.isProject) {
        // Sem projeto aberto, o restaurado já abre (senão parecia que tinha sumido); com outro aberto, fica nos recentes
        const opens = !project.open && r.folder;
        const t = "Project restored: " + item.session + (opens ? "" : ". Open it from the project menu (Recent).");
        toast(t, 6000); log(t, "ok"); renderTrash();
        if (opens) Promise.resolve(window.projectOpen(r.folder)).then(projectResult);
        // Restaurar pela lixeira não é um passo do ⌘Z (decisão do dono, 2026-11-06): o "apagar" dele sai da pilha
        forgetDelete((t) => t.project === item.session);
        return;
      }
      const text = (item.whole ? "Session restored: " : plural(item.photos, "photo", "photos") + " restored to ") + label.date;
      toast(text); log(text, "ok");
      renderTrash();
      // Restaurar pela lixeira não é um passo do ⌘Z (decisão do dono, 2026-11-06): o "apagar" dele sai da pilha
      forgetDelete((t) => (t.sessions || []).includes(item.session));
    });
  }
  // Restore everything: primeiro as sessões inteiras, depois as fotos (as que dependiam de uma sessão
  // apagada depois delas voltam para dentro dela). Não entra no ⌘Z (decisão X do dono, 2026-11-06).
  // only (opcional): só esses itens (o Restore de um item com os de cima, ou com os de baixo)
  function restoreEverything(only) {
    // Em rodadas: o que está liberado volta (sessões e projetos primeiro); o que dependia dele fica
    // liberado na rodada seguinte (fotos apagadas antes, a lixeira de um projeto)
    const done = [];
    let failed = 0;
    const tried = new Set();
    const wanted = new Set();
    const round = (n) => Promise.resolve(window.trashList()).then((r) => {
      // Os ids dos itens de um projeto mudam quando ele volta (a lixeira dele passa a ser a do projeto aberto): o filtro
      // compara também pela sessão e pelo momento em que foi apagado
      const key = (i) => i.session + "|" + i.deletedAt + "|" + (i.editsOnly ? "e" : i.whole ? "s" : i.isProject ? "p" : "f");
      const onlyKeys = only ? new Set(((r && r.items) || []).filter((i) => only.has(i.id)).map(key)) : null;
      if (only && n === 0) onlyKeys.forEach((k) => wanted.add(k));
      const ready = trashTree((r && r.items) || []).filter((x) => !x.item.restored && !x.blockedBy && !tried.has(x.item.id) && !(x.item.isProject && !x.item.reachable)
        && (!only || wanted.has(key(x.item)))).map((x) => x.item);
      if (!ready.length || n > 6) return;
      const ordered = ready.filter((i) => i.whole).concat(ready.filter((i) => !i.whole));
      const step = (k) => {
        if (k >= ordered.length) return Promise.resolve();
        const item = ordered[k];
        tried.add(item.id);
        return Promise.resolve(window.trashRestore(item.id)).then((x) => {
          if (x && x.ok) done.push({ session: item.session, whole: item.whole, files: x.files || [], project: item.isProject ? x.folder : "" });
          else { failed++; log("Could not restore " + (item.isProject ? "the project " + item.session : sessionLabel(item.session).date) + ": " + ((x && x.error) || "unknown reason"), "warn"); }
          // Projeto que voltou com nada aberto: abre já, para a lixeira dele (sessões, fotos, editadas) entrar na
          // próxima rodada (teste do dono, 2026-11-06: antes elas ficavam para trás)
          if (x && x.ok && item.isProject && !project.open && x.folder && typeof window.projectOpen === "function")
            return Promise.resolve(window.projectOpen(x.folder)).then((o) => { projectResult(o); return step(k + 1); });
          return step(k + 1);
        });
      };
      return step(0).then(() => round(n + 1));
    });
    {
      const step = round;
      step(0).then(() => {
        renderTrash();
        const text = "Restored from the trash: " + plural(done.length, "item", "items") + (failed ? " (" + failed + " could not be restored)" : "");
        toast(text, failed ? 8000 : undefined, failed ? { warn: true } : undefined); log(text, failed ? "warn" : "ok");
        if (!done.length) return;
        const projects = done.filter((d) => d.project);
        // Sem projeto aberto: abre o projeto que voltou (o primeiro, se forem vários); os outros ficam nos recentes
        if (projects.length && !project.open) Promise.resolve(window.projectOpen(projects[0].project)).then(projectResult);
        else refreshSessions();
        if (projects.length) toast(text + " · " + (projects.length === 1 ? "the project " + projects[0].session + (project.open ? " is in Recent" : " is open again") : plural(projects.length, "project", "projects") + " back in Recent"), 6000);
        // Restaurar pela lixeira não é um passo do ⌘Z (decisão do dono, 2026-11-06): os "apagar" do que voltou saem da pilha
        done.forEach((d) => forgetDelete((t) => d.project ? t.project === d.session || t.project === d.project : (t.sessions || []).includes(d.session)));
      });
    }
  }
  $("trashBtn").addEventListener("click", openTrash);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || selectMenu || openMenu || !$("trashOverlay") || $("trashOverlay").classList.contains("hidden") || !$("dialogOverlay").classList.contains("hidden")) return;
    e.preventDefault(); e.stopImmediatePropagation();
    closeTrash();
    $("trashBtn").focus();
  }, true);

  function renderProjectBar() {
    const open = !!project.open;
    const b = $("projectBarBtn");
    b.classList.toggle("on", open);
    b.classList.toggle("unavailable", open && project.available === false);
    // Nome com limite de caracteres, para não ocupar a barra; o nome inteiro aparece ao parar o mouse
    const PROJECT_NAME_MAX = 24;
    const name = open ? project.name || "" : "No project";
    $("projectBarName").textContent = name.length > PROJECT_NAME_MAX ? name.slice(0, PROJECT_NAME_MAX - 1).trimEnd() + "…" : name;
    $("projectBarMeta").textContent = open ? (project.available === false ? "not reachable" : [shortNum(project.sessions || 0), shortNum(project.photos || 0), project.edited ? shortNum(project.edited) + " edited" : ""].filter((x) => x !== "").join(" · ")) : "";
    b.title = open ? project.name + "\n" + project.folder + (project.available === false ? "" : "\n" + plural(project.sessions || 0, "session", "sessions") + " · " + plural(project.photos || 0, "photo", "photos") + (project.edited ? " · " + project.edited + " edited" : "")) : "Open or create a project (a folder of yours that keeps the sessions)";
    $("projectReload").classList.toggle("hidden", !(open && project.available === false));
    $("projectWindowBtn").classList.toggle("hidden", !open);
  }
  $("projectBarBtn").addEventListener("click", (e) => {
    if (e.target.closest("#projectReload")) return;  // o ↻ só relê a pasta, sem abrir o menu
    openProjectMenu(e.currentTarget, "left", true);
  });
  // ↻ (pasta do projeto fora do ar): tenta ler de novo agora; se voltou, as sessões aparecem
  function reloadProjectNow() {
    const was = project.available;
    const r = $("projectReload");
    r.classList.remove("spin"); void r.offsetWidth; r.classList.add("spin");
    refreshProject(() => {
      if (was === false && project.available !== false) toast("Project reachable again: " + project.name);
      else if (project.available === false) toast("Project folder still not reachable: " + project.folder, 3000, { warn: true, silent: true });
    });
  }
  $("projectReload").addEventListener("click", (e) => { e.stopPropagation(); reloadProjectNow(); });
  $("projectReload").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); reloadProjectNow(); } });
  $("projectWindowBtn").addEventListener("click", openProjectWindow);
  // Campo de nome de pasta: os caracteres proibidos nem entram (sem precisar de aviso depois)
  const FOLDER_FORBIDDEN = /[\\/:*?"<>|]/g;
  function blockFolderChars(input, onlyWhenFlagged) {
    input.addEventListener("beforeinput", (e) => {
      if (onlyWhenFlagged && !input.dataset.folderName) return;
      // Tecla com caractere proibido: barra; colar com vários: o "input" abaixo limpa
      if (e.data && e.data.length === 1 && FOLDER_FORBIDDEN.test(e.data)) { FOLDER_FORBIDDEN.lastIndex = 0; e.preventDefault(); toast("A folder name cannot have / \\ : * ? \" < > |", TOAST_MS, { silent: true, warn: true }); }
      FOLDER_FORBIDDEN.lastIndex = 0;
    });
    input.addEventListener("input", () => {  // colar com caracteres proibidos: limpa
      if (onlyWhenFlagged && !input.dataset.folderName) return;
      const clean = input.value.replace(FOLDER_FORBIDDEN, "");
      if (clean !== input.value) { const pos = Math.max(0, (input.selectionStart || 0) - (input.value.length - clean.length)); input.value = clean; try { input.setSelectionRange(pos, pos); } catch (e) {} toast("Characters a folder name cannot have were removed (/ \\ : * ? \" < > |)", TOAST_MS, { silent: true, warn: true }); }
    });
  }
  blockFolderChars($("promptInput"), true);  // só quando o campo pede um nome de pasta (Rename project)
  // Nome do projeto no topo da janela Project: editar e Enter (ou sair do campo) renomeia a pasta
  (function () {
    const input = $("projectNameInput");
    blockFolderChars(input);
    const problem = (v) => !v ? "Type a name." : v[0] === "." ? "The name cannot start with a dot." : "";
    const commit = () => {
      const v = input.value.trim();
      if (!project.open || v === project.name) { input.value = project.name || ""; input.classList.remove("invalid"); return; }
      const why = problem(v);
      if (why) { input.classList.add("invalid"); toast(why, 5000, { silent: true, warn: true }); input.focus(); return; }
      const before = project.name;
      applyRename(v).then((ok) => {
        if (ok) recordAction({ label: 'Rename project "' + before + '" → "' + v + '"', undo: () => applyRename(before), redo: () => applyRename(v) });
        else input.value = project.name || "";
        input.classList.remove("invalid");
      });
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      if (e.key === "Escape") { e.preventDefault(); input.value = project.name || ""; input.classList.remove("invalid"); input.blur(); }
    });
    input.addEventListener("input", () => input.classList.toggle("invalid", !!problem(input.value.trim())));
    input.addEventListener("change", commit);
  })();

  function projectResult(r) {
    if (!r || r.cancelled) return;
    if (r.error) { toast(r.error, 8000); log(r.error, "error"); return; }
    if (r.notProject) {
      dialog("Not a project folder", "This folder has no " + "stillpoint-project.json" + ". Create a new project in it? Stillpoint adds the project file and the Originals, Edited and Exports folders; nothing already there is touched.", [
        { label: "Cancel" },
        { label: "Create project here", primary: true, onClick: () => Promise.resolve(window.projectCreateAt(r.folder)).then(projectResult) },
      ]);
      return;
    }
    const opened = r.project && r.project.open && (!project.open || project.folder !== r.project.folder);
    if (opened) pendingProjectFocus = true;
    if (r.project) setProject(r.project);
    if (r.project && r.project.open) { toast("Project: " + r.project.name); log("Project opened: " + r.project.name, "ok"); }
    refreshSessions();
  }
  function callProject(fn, ...args) {
    if (typeof window[fn] !== "function") { toast("This build has no project support (" + fn + ")", 8000); log("Missing app function: " + fn, "error"); return Promise.resolve(null); }
    return Promise.resolve(window[fn](...args)).catch((e) => { log("Project: " + fn + " failed: " + e, "error"); return null; });
  }
  // Pasta onde os projetos novos são criados (uiReady/projectsFolderInfo; Settings → Change…)
  let projectsFolder = "";
  const shortPath = (p) => String(p || "").replace(/^\/Users\/[^/]+(?=\/)/, "~");  // Mac: ~/Pictures/Stillpoint
  function newProject() {
    log("New project…", "tech");
    if (typeof window.projectsFolderInfo !== "function") { callProject("projectNew").then(projectResult); return; }  // app antigo
    $("promptInput").dataset.folderName = "1";
    // Outra pasta (só para este projeto): a caixa continua aberta; depois de escolher, a pessoa dá o nome
    let base = "";
    const where = () => "A folder with this name will be created in " + shortPath(base || projectsFolder) + ".";
    promptDialog("New project", where(), "", "Create",
      (v) => {
        if (!v) return "Type a name for the project.";
        if (v[0] === ".") return "The name cannot start with a dot.";
        if (typeof window.projectNameFree !== "function") return "";
        return Promise.resolve(window.projectNameFree(v, base)).then((r) => !r || r.free ? ""
          : (r.project ? "There is already a project named \"" + v + "\" in " + shortPath(r.folder) + ". Open it from Recent or choose another name."
                       : "There is already a folder named \"" + v + "\" in " + shortPath(r.folder) + ". Choose another name."));
      },
      (v) => {
        const before = project.open ? project.folder : "";
        return callProject("projectNew", v, base).then((r) => {
          projectResult(r);
          // Desfazer: volta ao projeto de antes (ou a nenhum) e apaga a pasta criada, se ela ainda
          // estiver vazia (com algo dentro, fica no disco e o app avisa). Refazer cria de novo.
          if (r && r.project && r.project.open && !r.error) {
            const made = r.project.folder, name = r.project.name;
            recordAction({ label: "New project " + name,
              undo: () => (before ? Promise.resolve(window.projectOpen(before)) : Promise.resolve(window.projectClose())).then((x) => {
                projectResult(x);
                if (x && x.error) return false;
                if (typeof window.projectDiscardNew !== "function") return true;
                return Promise.resolve(window.projectDiscardNew(made)).then((d) => {
                  if (d && !d.ok && d.reason === "notEmpty") toast("The folder " + shortPath(made) + " already has files, so it stays on the disk.", 6000, { warn: true });
                  return true;
                });
              }),
              redo: () => Promise.resolve(window.projectCreateAt ? window.projectCreateAt(made) : window.projectOpen(made)).then((x) => { projectResult(x); return !(x && x.error); }) });
          }
        });
      },
      { extra: { label: "Choose another folder…", keepOpen: typeof window.projectChooseParent === "function", onClick: () => {
        if (typeof window.projectChooseParent !== "function") { callProject("projectNew", "").then(projectResult); return; }  // app antigo
        Promise.resolve(window.projectChooseParent(base || projectsFolder)).then((r) => {
          if (r && r.folder) { base = r.folder; $("promptText").textContent = where(); $("promptError").classList.add("hidden"); }
          $("promptReset").classList.toggle("hidden", !base);
          $("promptInput").focus();
        });
      } } });
    // Voltar para a pasta padrão (aparece depois de escolher outra)
    $("promptReset").onclick = () => {
      base = "";
      $("promptText").textContent = where(); $("promptError").classList.add("hidden");
      $("promptReset").classList.add("hidden");
      $("promptInput").focus();
    };
  }
  // Apagar o projeto: a pasta inteira vai para a lixeira (no mesmo disco, 15 dias); Cmd+Z traz de volta e abre
  function deleteProjectAsk() {
    if (!project.open) return;
    const name = project.name, folder = project.folder;
    dialog("Delete the project " + name + "?",
      "The whole project folder (" + plural(project.sessions || 0, "session", "sessions") + (project.bytes ? ", " + fmtBytes(project.bytes) : "") + ") goes to the Trash, where it stays for " + trash.days +
      " days. It stays on the same disk, in a hidden folder next to it, so nothing is copied. The project closes.", [
      { label: "Cancel" },
      { label: "Delete project", danger: true, onClick: () => {
        closeProjectWindow();
        const del = () => Promise.resolve(window.projectDelete()).then((r) => {
          if (!r || !r.ok) { const msg = (r && r.error) || "Could not delete the project."; toast(msg, 8000, { warn: true }); log(msg, "error"); return null; }
          if (r.project) setProject(r.project);
          refreshSessions();
          toast("Project moved to the Trash: " + name); log("Project moved to the Trash: " + name, "ok");
          return r.id;
        });
        del().then((id) => {
          if (!id) return;
          let current = id;
          recordAction({ trash: { project: name }, label: "Delete project " + name,
            undo: () => Promise.resolve(window.trashRestore(current)).then((x) => {
              if (!x || !x.ok) { toast((x && x.error) || "Could not restore the project.", 8000, { warn: true }); return false; }
              return Promise.resolve(window.projectOpen(folder)).then((o) => { projectResult(o); return true; });
            }),
            redo: () => del().then((nid) => { if (nid) current = nid; return !!nid; }) });
        });
      } },
    ]);
  }
  // Fechar o projeto com desfazer (Ctrl/Cmd+Z abre de novo; refazer fecha outra vez)
  function closeProjectUndoable() {
    const name = project.name, folder = project.folder;
    const close = () => Promise.resolve(window.projectClose()).then((r) => { toast("Project closed: " + name + " (the sessions stay in its folder)"); projectResult(r); return !(r && r.error); });
    close().then((ok) => {
      if (!ok) return;
      recordAction({ label: "Close project " + name,
        undo: () => Promise.resolve(window.projectOpen(folder)).then((r) => { projectResult(r); return !(r && (r.error || r.notProject)); }),
        redo: close });
    });
  }
  function clearRecentProjects(all) {
    const keep = all.filter((f) => project.open && f === project.folder);
    const apply = (list) => Promise.resolve(window.projectRecentSet(...list));
    apply(keep).then(() => {
      toast("Recent projects cleared");
      recordAction({ label: "Clear recent projects", undo: () => apply(all), redo: () => apply(keep) });
    });
  }
  let projectsFolderCustom = false;  // escolhida em Settings (senão a padrão)
  function renderProjectsFolder() {
    const el_ = $("settingsProjectsFolder");
    if (el_) el_.textContent = shortPath(projectsFolder) || "—";
    $("settingsProjectsFolderReset").classList.toggle("hidden", !projectsFolderCustom);
  }
  function refreshProjectsFolder() {
    if (typeof window.projectsFolderInfo !== "function") return;
    Promise.resolve(window.projectsFolderInfo()).then((r) => {
      if (!r) return;
      projectsFolder = r.folder || projectsFolder; projectsFolderCustom = !!r.custom;
      renderProjectsFolder();
    });
  }
  // Volta para a pasta padrão (Imagens/Stillpoint); a pasta de salvar sem projeto vai junto (…/Exports)
  $("settingsProjectsFolderReset").addEventListener("click", () => {
    Promise.resolve(window.projectsFolderChange("reset")).then((r) => {
      if (!r) return;
      projectsFolder = r.folder || projectsFolder; projectsFolderCustom = false;
      exp.destDefault = null;
      renderProjectsFolder();
      toast("New projects folder: " + shortPath(projectsFolder) + " (default)");
    });
  });
  $("settingsProjectsFolderChange").addEventListener("click", () => {
    if (typeof window.projectsFolderChange !== "function") { toast("This build cannot change the projects folder yet. Build the app again.", 8000); return; }
    Promise.resolve(window.projectsFolderChange()).then((r) => {
      if (!r || r.cancelled) return;
      projectsFolder = r.folder || projectsFolder;
      projectsFolderCustom = r.custom !== false;
      exp.destDefault = null;
      renderProjectsFolder();
      toast("New projects folder: " + shortPath(projectsFolder));
    });
  });
  function browseProject() { callProject("projectOpen", "").then(projectResult); }
  // Escolher um Project: recentes + "Choose folder…" + "New project…"
  const pickRoving = makeRoving({ root: () => $("projectRecentList"), rows: (r) => [...r.querySelectorAll(".project-recent-item")], controls: (row) => [row], id: (row) => row.dataset.folder });
  function pickProject() {
    const list = $("projectRecentList"); list.innerHTML = "";
    Promise.resolve(window.projectRecent()).then((r) => {
      const recent = (r && r.projects) || [];
      if (!recent.length) { const p = document.createElement("p"); p.className = "empty"; p.textContent = "No recent projects."; list.appendChild(p); }
      recent.forEach((p) => {
        const b = document.createElement("button");
        b.className = "btn btn-secondary project-recent-item" + (project.open && p.folder === project.folder ? " current" : "");
        b.disabled = !p.available;
        b.innerHTML = '<b></b><small></small>';
        b.querySelector("b").textContent = p.name + (p.available ? "" : "  ·  not reachable");
        b.querySelector("small").textContent = p.folder;
        b.addEventListener("click", () => { $("projectPickOverlay").classList.add("hidden"); Promise.resolve(window.projectOpen(p.folder)).then(projectResult); });
        b.dataset.folder = p.folder;
        list.appendChild(b);
      });
      pickRoving.cur = "";
      pickRoving.apply();
    });
    $("projectPickOverlay").classList.remove("hidden");
  }
  $("projectPickCancel").addEventListener("click", () => $("projectPickOverlay").classList.add("hidden"));
  $("projectPickBrowse").addEventListener("click", () => { $("projectPickOverlay").classList.add("hidden"); browseProject(); });
  $("projectPickNew").addEventListener("click", () => { $("projectPickOverlay").classList.add("hidden"); newProject(); });

  // ---- Janela Project ----
  function projectSessions() { return sessions.filter((s) => s.inProject); }
  let projectSelTouched = false;  // a pessoa já mexeu na seleção? (senão, todas marcadas)
  function openProjectWindow() {
    if (!project.open) return;
    const names = projectSessions().map((s) => s.name);
    [...projectSel].forEach((n) => { if (!names.includes(n)) projectSel.delete(n); });
    if (!projectSelTouched || !projectSel.size) names.forEach((n) => projectSel.add(n));
    renderProjectWindow();
    $("projectOverlay").classList.remove("hidden");
    refreshProject(null, true);  // com o tamanho das pastas (só aqui: é a parte lenta)
    // O campo do nome já vem com o foco (cursor no fim, como se tivesse clicado nele)
    setTimeout(() => { const i = $("projectNameInput"); i.focus(); const n = i.value.length; i.setSelectionRange(n, n); }, 0);
  }
  // Relê as sessões e o estado do Project (ex.: fotos que o Lightroom acabou de gravar em
  // Edited/): ao abrir a janela Project e sempre que o app volta a ser a janela da frente.
  // Relê o projeto e as sessões (ao voltar ao primeiro plano, ao abrir o menu do botão e no ↻).
  // Se a pasta estava fora do ar e voltou, o app religa sozinho (projectInfo faz isso do lado C++).
  function refreshProject(done, withSize) {
    if (!project.open || typeof window.projectInfo !== "function") { if (done) done(); return; }
    Promise.all([window.projectInfo(withSize ? "size" : ""), window.listSessions()]).then(([r, list]) => {
      if (r && r.project) setProject(r.project);
      setSessions(list);
      if (done) done();
    }).catch(() => { if (done) done(); });
  }
  window.addEventListener("focus", () => refreshProject());
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshProject(); });
  function closeProjectWindow() { $("projectOverlay").classList.add("hidden"); }
  const projectRoving = makeRoving({ root: () => $("projectList"), rows: (r) => [...r.querySelectorAll("li.project-row")], id: (row) => row.dataset.name });
  function renderProjectWindow() {
    const list = projectSessions();
    const nameInput = $("projectNameInput");
    if (document.activeElement !== nameInput) { nameInput.value = project.name || ""; nameInput.classList.remove("invalid"); }
    $("projectSub").textContent = [project.folder, plural(project.sessions || 0, "session", "sessions"), plural(project.photos || 0, "photo", "photos"), fmtBytes(project.bytes)].filter(Boolean).join(" · ");
    const ul = $("projectList");
    const focusWas = projectRoving.where(document.activeElement);
    ul.innerHTML = "";
    $("projectEmpty").classList.toggle("hidden", list.length > 0);
    [...projectSel].forEach((n) => { if (!list.some((s) => s.name === n)) projectSel.delete(n); });
    list.forEach((s) => {
      const label = sessionLabel(s.name);
      const total = s.photos.length;
      const li = document.createElement("li");
      li.className = "project-row" + (projectSel.has(s.name) ? " sel" : "");
      li.innerHTML = '<label class="export-check"><input type="checkbox"><span class="save-check" aria-hidden="true"></span></label>' +
        '<span class="export-thumb"></span>' +
        '<span class="project-row-main"><input class="project-label" type="text" maxlength="60" placeholder="Label (optional)"><span class="folder-meta"></span></span>' +
        '<span class="project-row-count"></span><span class="project-row-edited"></span>' +
        '<button class="btn btn-link btn-small project-row-play" title="Show this session">Show</button>';
      const box = li.querySelector("input[type=checkbox]"); box.checked = projectSel.has(s.name);
      box.addEventListener("change", () => { projectSelTouched = true; if (box.checked) projectSel.add(s.name); else projectSel.delete(s.name); li.classList.toggle("sel", box.checked); updateProjectCount(); });
      const labelInput = li.querySelector(".project-label"); labelInput.value = s.label || "";
      attachSuggest(labelInput, () => labelSuggestions(s.name), () => labelInput.dispatchEvent(new Event("change")));
      labelInput.title = "Click to name this session, for example \"Pose 7\"";
      labelInput.addEventListener("change", () => setSessionLabelUndoable(s, labelInput.value.trim()));
      labelInput.addEventListener("keydown", (e) => { if (e.key === "Enter") labelInput.blur(); e.stopPropagation(); });
      li.querySelector(".folder-meta").textContent = [label.date, s.timing || label.detail].filter(Boolean).join(" · ");
      li.querySelector(".project-row-count").textContent = String(total);
      const ed = li.querySelector(".project-row-edited");
      if (s.edited > 0) { const t = projectTag(s, true); ed.appendChild(t); }
      else { const t = document.createElement("span"); t.className = "project-tag dim"; t.textContent = "originals"; ed.appendChild(t); }
      // Avisos na coluna Session, embaixo da data, como na lista Sessions (a coluna Edited fica só com as editadas)
      const warnBox = el("span", "project-row-warns");
      { const ri = ratioInfoCached(s.name); if (ri && ri.mixed) warnBox.appendChild(mixedTag(s.name, ri)); }
      if (s.missing > 0) warnBox.appendChild(missingTag(s.missing));
      if (deletedBySession[s.name]) warnBox.appendChild(deletedTag(deletedBySession[s.name]));
      if (editTagFor(s.name)) warnBox.appendChild(editTagFor(s.name));
      if (warnBox.childNodes.length) li.querySelector(".project-row-main").appendChild(warnBox);
      // (O botão direito "Edit in Lightroom Classic" saiu: a edição fica no Export › Edit — M1, 2026-11-07)
      const first = s.photos.find((p) => p.previewable);
      if (first) sessionPhoto(s.name, first.file, 320).then((url) => { if (url) li.querySelector(".export-thumb").style.backgroundImage = "url(" + url + ")"; });
      li.querySelector(".project-row-play").addEventListener("click", () => { closeProjectWindow(); showSession(s); });
      li.dataset.name = s.name;
      ul.appendChild(li);
    });
    updateProjectCount();
    projectRoving.apply();
    if (focusWas) projectRoving.focusAt(focusWas.id, focusWas.i);
  }
  function updateProjectCount() {
    const list = projectSessions();
    const n = projectSel.size;
    $("projectListCount").textContent = n + " of " + plural(list.length, "session", "sessions") + " selected";
    $("projectExportBtn").disabled = n === 0 || project.available === false;
    $("projectExportBtn").textContent = n ? "Export " + plural(n, "session", "sessions") + "…" : "Export…";
    $("projectRemoveBtn").disabled = n === 0;
    $("projectDeleteBtn").disabled = n === 0;
    $("projectDeleteBtn").textContent = n > 1 ? "Delete " + n + " sessions…" : n === 1 ? "Delete 1 session…" : "Delete…";
    $("projectSelectAll").disabled = n === list.length;
    $("projectUnselectAll").disabled = n === 0;
    // "Edited only": as sessões com alguma foto editada (pedido do dono, 2026-11-10; antes só as com todas editadas)
    const editedOnes = list.filter((s) => s.edited > 0);
    $("projectSelectEdited").disabled = !editedOnes.length;
    $("projectHint").textContent = project.available === false ? "The project folder is not reachable." : "";
  }
  $("projectSelectAll").addEventListener("click", () => { projectSelTouched = true; projectSessions().forEach((s) => projectSel.add(s.name)); renderProjectWindow(); });
  $("projectUnselectAll").addEventListener("click", () => { projectSelTouched = true; projectSel.clear(); renderProjectWindow(); });
  $("projectSelectEdited").addEventListener("click", () => { projectSelTouched = true; projectSel.clear(); projectSessions().filter((s) => s.edited > 0).forEach((s) => projectSel.add(s.name)); renderProjectWindow(); });
  $("projectCloseBtn").addEventListener("click", closeProjectWindow);
  $("projectFolderBtn").addEventListener("click", () => window.projectOpenFolder());
  $("projectSwitchBtn").addEventListener("click", () => pickProject());  // a janela Project fica aberta por baixo
  $("projectDeleteProjectBtn").addEventListener("click", deleteProjectAsk);
  $("projectCloseProjectBtn").addEventListener("click", () => {
    dialog("Close the project?", "The project's sessions leave the list (they stay in " + project.folder + "; nothing is deleted). New sessions go back to staying in the app until you export them. You can open the project again any time.", [
      { label: "Cancel" },
      { label: "Close project", primary: true, onClick: () => { closeProjectWindow(); closeProjectUndoable(); } },
    ]);
  });
  $("projectDeleteBtn").addEventListener("click", () => {
    const names = projectSessions().filter((s) => projectSel.has(s.name)).map((s) => s.name);
    if (names.length === 1) { deleteSessionAsk(sessions.find((x) => x.name === names[0])); return; }
    deleteMany(names, () => { names.forEach((n) => projectSel.delete(n)); });
  });
  $("projectRemoveBtn").addEventListener("click", () => {
    const names = [...projectSel];
    dialog(names.length === 1 ? "Remove the session from the project?" : "Remove " + names.length + " sessions from the project?",
      "The photos move back to the app (out of the project folder); nothing is deleted. They count as not exported again.", [
      { label: "Cancel" },
      { label: "Remove", primary: true, onClick: () => applyMove(names, false).then((ok) => {
        renderProjectWindow();
        if (ok) recordAction({ label: "Remove from project: " + plural(names.length, "session", "sessions"), undo: () => applyMove(names, true), redo: () => applyMove(names, false) });
      }) },
    ]);
  });
  // Export…: a janela de salvar, só com as sessões do Project e "Use edited photos"
  $("projectExportBtn").addEventListener("click", () => {
    const names = [...projectSel];
    if (!names.length) return;
    closeProjectWindow();
    exp.exitAfter = false;
    openExport(names);
  });

  // =================== Ações ===================
  ui.restartBtn.addEventListener("click", () => {
    dialog("Restart camera connections?", "Use this when a camera is on and plugged in but does not connect. All cameras reconnect.", [
      { label: "Cancel" },
      { label: "Restart", primary: true, onClick: () => window.restartConnections() },
    ]);
  });
  ui.shootBtn.addEventListener("click", () => startShoot(false));
  function startShoot(confirmed) {
    if (busy && busyAction === "shoot") return cancelShoot();
    const plan = timingPlan();
    if (plan.warn && !plan.shots.length) { toast(plan.warn, 6000); return; }
    // Câmera repetindo cedo demais: a foto vai faltar; pergunta antes (decisão de 2026-10-22)
    const repeat = timingTightestRepeat(plan.shots);
    if (!confirmed && repeat && repeat.gap < CAMERA_REPEAT_MS) {
      const early = plan.shots.filter((sh) => sh.pass > 0 && repeatGap(plan.shots, sh) < CAMERA_REPEAT_MS);
      const cams = [...new Set(early.map((sh) => sh.order))].sort((a, b) => a - b);
      dialog(plural(early.length, "photo", "photos") + " will be missing",
        (cams.length === 1 ? "Camera " + cams[0] + " repeats" : "Cameras " + cams.join(", ") + " repeat") + " too soon: " +
        "a camera needs at least " + fmtS(CAMERA_REPEAT_MS) + " between its own shots and refuses the photo otherwise. " +
        "Fix it in Timing (a longer interval or gap, or a direction without the return) or shoot anyway with " +
        (early.length === 1 ? "that photo" : "those photos") + " missing.",
        [{ label: "Fix timing" }, { label: "Shoot anyway", primary: true, onClick: () => startShoot(true) }]);
      return;
    }
    shootPlan = plan;
    shootMissing = [];
    const schedule = timing.mode === "all" ? "" : plan.shots.map((s) => s.cam + ":" + s.t).join(",");
    // Som: "disparo,grupos" (1/0)
    const sounds = (sound.sound ? "1" : "0") + "," + (sound.sound && sound.sounds ? "1" : "0");
    window.shoot(String(intValue(ui.countdown, 0, 0)), String(intValue(ui.sessions, 1, 1)), String(intValue(ui.downloadWait, 1, 10)), schedule, sounds,
      timing.mode === "all" ? "All at once" : timingSummaryText(plan));
  }
  // Espaço entre esta foto e a anterior da mesma câmera no plano (ms); Infinity se é a primeira
  function repeatGap(shots, shot) {
    let prev = -Infinity;
    shots.forEach((sh) => { if (sh.order === shot.order && sh.t < shot.t && sh.t > prev) prev = sh.t; });
    return prev === -Infinity ? Infinity : shot.t - prev;
  }

  // =================== Live view (janela separada: assets/ui/live.html) ===================
  // O botão abre (ou traz de volta) a janela Live 1; dentro dela dá para abrir a 2ª.
  // As janelas Live pedem o disparo e o cancelamento por aqui (o plano do Timing é desta página).
  $("liveBtn").addEventListener("click", () => { log("Live view opened", "tech"); window.openLive("1"); });
  // Folha de teste do lenticular direto da tela principal (sem abrir a janela de salvar)
  $("pitchBtn").innerHTML = icon("lens", 15);
  $("pitchBtn").addEventListener("click", () => openPitchTest(null));
  window.liveShootRequest = () => { if (!ui.shootBtn.disabled && !(busy && busyAction === "shoot")) ui.shootBtn.click(); };
  window.liveCancelRequest = () => cancelShoot();
  // Som do disparo (contagem, "it's bullet time", bip dos grupos): ajuste do app, guardado em
  // settings.txt (live=); o botão da barra de cima e o das janelas Live mudam o mesmo valor
  var sound = { sound: true, sounds: true };
  function renderSoundBtn() {
    $("soundBtn").classList.toggle("off", !sound.sound);
    $("soundBtn").title = "Sound of the countdown and the shots: " + (sound.sound ? "on" : "off");
  }
  $("soundBtn").addEventListener("click", () => window.liveSetSound(sound.sound ? "0" : "1", sound.sounds ? "1" : "0"));

  // =================== Timing: como as câmeras disparam ===================
  // Modos: todas juntas; Sweep (uma câmera depois da outra: intervalo livre a partir de
  // 0,05 s, atalhos 0,1/0,2/0,3/0,4, direção, loops); grupos; ímpares/pares; custom (passos:
  // câmeras + tempo depois do passo anterior).
  // O plano vira "câmera:ms,..." para o app; vazio = todas juntas, como sempre.
  // Decisão de 2026-10-21: "One after another" e "Sweep" eram o mesmo plano com duas caras;
  // viraram um modo só, "Sweep". Um settings.txt antigo (mode "seq", ou "sweep" com os campos
  // sweep/sweepDirection) é convertido ao carregar.
  // Direction (Sweep: câmeras; Groups: grupos; Odd / even: ímpares/pares): fwd = 1 → N,
  // back = N → 1, pingpong = 1 → N → 1 (os do meio repetem; com loops, 1…N…2 repetido e o 1 no fim).
  const TIMING_DEFAULT = { mode: "all", interval: 0.2, direction: "fwd", loops: 1, groups: 2, gap: 1, groupsDirection: "fwd", oeGap: 1, oeDirection: "fwd", stepsDirection: "fwd", steps: [{ after: 0, cams: [1, 2, 3] }, { after: 1, cams: [4, 5, 6] }] };
  const TIMING_MODES = [["all", "All at once"], ["sweep", "Sweep"], ["groups", "Groups"], ["oddeven", "Odd / even"], ["custom", "Custom"]];
  const TIMING_SHORT = { all: "At once", sweep: "Sweep", groups: "Groups", oddeven: "Odd / even", custom: "Custom" };
  const SWEEP_INTERVALS = [0.1, 0.2, 0.3, 0.4];  // atalhos; o campo aceita qualquer valor
  // Medido em 2026-10-22 (T7, RAW, SdkMultiprocTest --repeat): a câmera recusa ("busy") uma
  // nova foto até ~0,93 s depois da anterior ACEITA, e a ordem de disparo leva 0,1–0,23 s para
  // chegar; com 1,0 s no plano ela recusou um sim, outro não. Abaixo de 1,2 s, o app avisa.
  const CAMERA_REPEAT_MS = 1200;
  let timing = JSON.parse(JSON.stringify(TIMING_DEFAULT));
  let timingOpen = false;
  let timingSaveTimer = 0;
  function timingLoad(text) {
    if (!text) return;
    try {
      const t = JSON.parse(text);
      if (t && typeof t === "object") {
        // Formatos antigos (antes da fusão): "seq" vira Sweep com o mesmo intervalo;
        // "sweep" antigo guardava o intervalo em `sweep` e a direção em `sweepDirection`.
        if (t.mode === "seq") t.mode = "sweep";
        else if (t.mode === "sweep" && t.sweep !== undefined) { t.interval = t.sweep; if (t.sweepDirection) t.direction = t.sweepDirection; }
        delete t.sweep; delete t.sweepDirection;
        timing = Object.assign(JSON.parse(JSON.stringify(TIMING_DEFAULT)), t);
      }
      if (!TIMING_MODES.some(([m]) => m === timing.mode)) timing.mode = "all";
      if (!Array.isArray(timing.steps) || !timing.steps.length) timing.steps = JSON.parse(JSON.stringify(TIMING_DEFAULT.steps));
    } catch (e) { timing = JSON.parse(JSON.stringify(TIMING_DEFAULT)); }
  }
  function timingSave() {
    clearTimeout(timingSaveTimer);
    timingSaveTimer = setTimeout(() => {
      rigPanelSave();  // (o Timing é de cada Project; sem Project, vale o padrão de fábrica e nada é guardado)
      const t = $("timingText"); if (t && t.textContent) log("Timing: " + t.textContent, "tech");
    }, 300);
  }
  const num = (v, min, max, fallback) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
  const fmtS = (ms) => (Math.round(ms / 100) / 10) + " s";
  // Plano: lista de { cam (nome), order, t (ms), pass (0 = primeira foto da câmera) }
  function timingPlan() {
    const cams = placedCameras().filter((c) => c.connected).sort((a, b) => a.order - b.order);
    const N = cams.length;
    const byOrder = (o) => cams[o - 1];
    const shots = [];
    let warn = "";
    const add = (o, t) => { const c = byOrder(o); if (!c) return; shots.push({ cam: c.name, order: o, t: Math.round(t), pass: shots.filter((s) => s.order === o).length }); };
    const loops = Math.max(1, Math.round(num(timing.loops, 1, 99, 1)));
    if (N === 0) return { shots, warn: "", total: "", N };
    if (timing.mode === "all") {
      for (let o = 1; o <= N; o++) add(o, 0);
    } else if (timing.mode === "sweep") {
      const ms = num(timing.interval, 0.05, 600, 0.2) * 1000;
      const slots = directionSlots(timing.direction, N, loops);
      slots.forEach((o, k) => add(o, k * ms));
    } else if (timing.mode === "groups") {
      const g = Math.max(1, Math.min(N, Math.round(num(timing.groups, 1, 99, 2))));
      const gap = num(timing.gap, 0.05, 600, 1) * 1000;
      const size = Math.ceil(N / g);
      // Cada "slot" é um grupo inteiro disparando junto; a direção ordena os grupos
      const slots = directionSlots(timing.groupsDirection, g, loops);
      slots.forEach((grp, k) => { for (let o = 1; o <= N; o++) if (Math.floor((o - 1) / size) === grp - 1) add(o, k * gap); });
    } else if (timing.mode === "oddeven") {
      const gap = num(timing.oeGap, 0.05, 600, 1) * 1000;
      // Dois "slots": 1 = ímpares, 2 = pares; a direção diz quem vai primeiro (e a ida e volta)
      const slots = directionSlots(timing.oeDirection, 2, loops);
      slots.forEach((set, k) => { for (let o = 1; o <= N; o++) if ((o % 2 === 1) === (set === 1)) add(o, k * gap); });
    } else if (timing.mode === "custom") {
      // Passos como "slots" na direção escolhida; o tempo entre dois passos vizinhos é o "after"
      // do passo de número maior, nos dois sentidos (1 → 2 e 2 → 1 usam o after do passo 2).
      // Entre o fim de uma volta e o começo da seguinte: o after do passo 2 (ou 1 s com um passo só).
      const after = (i) => num(timing.steps[i].after, 0, 600, 1) * 1000;
      const slots = directionSlots(timing.stepsDirection, timing.steps.length, loops);
      const repeatGap = timing.steps.length > 1 ? after(1) : 1000;
      let t = 0;
      slots.forEach((stepNo, k) => {
        if (k > 0) {
          const prev = slots[k - 1];
          // Passos vizinhos: o after do maior; volta de loop (último → primeiro): o after do passo 2
          t += Math.abs(prev - stepNo) === 1 ? after(Math.max(prev, stepNo) - 1) : repeatGap;
        }
        (timing.steps[stepNo - 1].cams || []).filter((o) => o >= 1 && o <= N).sort((x, y) => x - y).forEach((o) => add(o, t));
      });
      const used = new Set(); timing.steps.forEach((st) => (st.cams || []).forEach((o) => used.add(o)));
      const missing = []; for (let o = 1; o <= N; o++) if (!used.has(o)) missing.push(o);
      if (missing.length) warn = (missing.length === 1 ? "Camera " + missing[0] + " is" : "Cameras " + missing.join(", ") + " are") + " not in any step and will not fire.";
      if (!shots.length) warn = "No camera is in any step. Add cameras to the steps.";
    }
    shots.sort((a, b) => a.t - b.t || a.order - b.order);
    // Mesma câmera repetindo cedo demais (loops, ida e volta, custom): a câmera recusa a
    // foto. Menor espaço entre duas fotos da mesma câmera, em qualquer modo.
    const repeat = timingTightestRepeat(shots);
    if (repeat && repeat.gap < CAMERA_REPEAT_MS) {
      const text = "Camera " + repeat.order + " would shoot again " + fmtS(repeat.gap) + " after its previous shot" +
        (repeat.count > 1 ? " (" + repeat.count + " cameras repeat too soon)" : "") +
        ". A camera needs at least " + fmtS(CAMERA_REPEAT_MS) + " between its own shots; that photo will be missing.";
      warn = warn ? warn + " " + text : text;
    }
    const span = shots.length ? shots[shots.length - 1].t : 0;
    const total = !shots.length ? "" : span === 0 ? shots.length + " shots at once" : shots.length + " shots over " + fmtS(span);
    return { shots, warn, total, N };
  }
  // Ordem de 1..n segundo a direção, repetida `loops` vezes: fwd 1..n; back n..1;
  // pingpong 1..n..2 repetido e o 1 no fim (nunca a mesma posição duas vezes seguidas).
  function directionSlots(direction, n, loops) {
    const fwd = Array.from({ length: n }, (_, i) => i + 1);
    let order = fwd;
    if (direction === "back") order = fwd.slice().reverse();
    else if (direction === "pingpong") order = n > 1 ? fwd.concat(fwd.slice(1, -1).reverse()) : fwd;
    const out = [];
    for (let l = 0; l < loops; l++) out.push(...order);
    if (direction === "pingpong" && n > 1) out.push(1);
    return out;
  }
  function directionLabel(direction, n, first, last) {
    const a = first || "1", b = last || String(n);
    return direction === "back" ? b + " → " + a : direction === "pingpong" ? a + " → " + b + " → " + a : a + " → " + b;
  }
  // Menor espaço entre duas fotos da mesma câmera no plano (ms), qual câmera e quantas
  // câmeras ficam abaixo do limite. null quando nenhuma câmera repete.
  function timingTightestRepeat(shots) {
    const byCam = new Map();
    shots.forEach((s) => { if (!byCam.has(s.order)) byCam.set(s.order, []); byCam.get(s.order).push(s.t); });
    let best = null, count = 0;
    byCam.forEach((times, order) => {
      times.sort((a, b) => a - b);
      let gap = Infinity;
      for (let i = 1; i < times.length; i++) gap = Math.min(gap, times[i] - times[i - 1]);
      if (gap === Infinity) return;
      if (gap < CAMERA_REPEAT_MS) count++;
      if (!best || gap < best.gap) best = { order, gap };
    });
    return best ? { order: best.order, gap: best.gap, count } : null;
  }
  function timingLabel(orders) {
    if (orders.length === 1) return String(orders[0]);
    const sorted = orders.slice().sort((a, b) => a - b);
    if (sorted.every((v, i) => i === 0 || v === sorted[i - 1] + 1)) return sorted[0] + "–" + sorted[sorted.length - 1];
    if (sorted.every((v) => v % 2 === 1)) return "odd (" + sorted.length + ")";
    if (sorted.every((v) => v % 2 === 0)) return "even (" + sorted.length + ")";
    return sorted.length > 6 ? sorted.length + " cams" : sorted.join(",");
  }
  function renderTimeline(root, plan, small) {
    root.innerHTML = "";
    root.classList.remove("stagger", "band");
    const axis = el("div", "axis"); root.appendChild(axis);
    if (!plan.shots.length) return;
    const tmax = Math.max(1, plan.shots[plan.shots.length - 1].t);
    const width = root.clientWidth || 500;
    const X = (t) => 14 + (plan.shots[plan.shots.length - 1].t ? (t / tmax) * (width - 28) : 0);
    const groups = new Map();
    plan.shots.forEach((s) => { const k = s.t + "|" + (s.pass ? 1 : 0); if (!groups.has(k)) groups.set(k, { t: s.t, pass: s.pass, orders: [] }); groups.get(k).orders.push(s.order); });
    const list = [...groups.values()];
    // Apertado (bolinhas a menos de 20 px): alterna em duas alturas para os números lerem
    let minGap = Infinity;
    for (let i = 1; i < list.length; i++) minGap = Math.min(minGap, X(list[i].t) - X(list[i - 1].t));
    const stagger = list.length > 1 && minGap < 20;
    if (stagger) root.classList.add("stagger");
    list.forEach((g, i) => {
      const d = el("span", "dot" + (g.pass ? " second" : "") + (stagger && i % 2 ? " low" : ""), timingLabel(g.orders));
      d.style.left = X(g.t) + "px";
      d.title = (g.orders.length === 1 ? "Camera " + g.orders[0] : "Cameras " + g.orders.join(", ")) + " at " + fmtS(g.t);
      root.appendChild(d);
    });
    // Muitos disparos (forma A, decisão do dono em 2026-11-23): quando as etiquetas se sobrepõem mesmo em duas
    // alturas, viram uma faixa do primeiro ao último disparo, com um traço fino por disparo e os números das
    // câmeras em cima, só onde cabem
    const made = [...root.querySelectorAll(".dot")];
    const band = stagger && made.some((d, i) => i >= 2 && X(list[i].t) - X(list[i - 2].t) < (d.offsetWidth + made[i - 2].offsetWidth) / 2 + 2);
    root.classList.toggle("band", band);
    if (band) {
      root.classList.remove("stagger");
      made.forEach((d) => d.remove());
      const x0 = X(list[0].t), x1 = X(list[list.length - 1].t), room = small ? 36 : 46;
      const b = el("span", "tl-band"); b.style.left = x0 + "px"; b.style.width = x1 - x0 + "px"; root.appendChild(b);
      const lab = [list[0]];
      list.forEach((g) => { if (X(g.t) - X(lab[lab.length - 1].t) >= room && x1 - X(g.t) >= room) lab.push(g); });
      if (list.length > 1) lab.push(list[list.length - 1]);
      const marked = new Set(lab);
      list.forEach((g) => {
        const sh = el("span", "tl-shot" + (marked.has(g) ? " lead" : "")); sh.style.left = X(g.t) + "px";
        sh.title = (g.orders.length === 1 ? "Camera " + g.orders[0] : "Cameras " + g.orders.join(", ")) + " at " + fmtS(g.t);
        root.appendChild(sh);
      });
      lab.forEach((g) => { const nm = el("span", "tl-num", timingLabel(g.orders)); nm.style.left = X(g.t) + "px"; root.appendChild(nm); });
    }
    if (!small) [0, 0.5, 1].forEach((f) => {
      if (plan.shots[plan.shots.length - 1].t === 0 && f > 0) return;
      const tick = el("span", "tick" + (f === 0 ? " first" : ""), fmtS(f * tmax)); tick.style.left = X(f * tmax) + "px"; root.appendChild(tick);
    });
  }
  function timingSummaryText(plan) {
    const name = TIMING_MODES.find(([m]) => m === timing.mode)[1];
    const parts = [name];
    const loops = Math.round(num(timing.loops, 1, 99, 1));
    if (timing.mode === "sweep") parts.push(num(timing.interval, 0.05, 600, 0.2) + " s", directionLabel(timing.direction, plan.N));
    if (timing.mode === "groups") {
      const g = Math.max(1, Math.min(Math.max(plan.N, 1), Math.round(num(timing.groups, 1, 99, 2))));
      parts.push(g + " groups · " + num(timing.gap, 0.05, 600, 1) + " s", directionLabel(timing.groupsDirection, g));
    }
    if (timing.mode === "oddeven") parts.push(directionLabel(timing.oeDirection, 2, "odd", "even") + " · " + num(timing.oeGap, 0.05, 600, 1) + " s");
    if (timing.mode === "custom") parts.push(timing.steps.length + " steps", directionLabel(timing.stepsDirection, timing.steps.length));
    if (timing.mode !== "all" && loops > 1) parts.push("×" + loops);
    return parts.join(" · ");
  }
  function directionOptions(n, first, last) {
    return [["fwd", directionLabel("fwd", n, first, last)], ["back", directionLabel("back", n, first, last)], ["pingpong", directionLabel("pingpong", n, first, last)]];
  }
  function field(label, unit, value, onChange, opts) {
    const o = opts || {};
    const lab = el("label", "field"); lab.appendChild(el("span", "", label));
    const wrap = el("span", "input-unit");
    const input = document.createElement("input"); input.type = "text"; input.inputMode = "decimal"; input.autocomplete = "off"; input.value = String(value);
    input.addEventListener("change", () => { onChange(input.value); renderTiming(); });
    wrap.appendChild(input); if (unit) wrap.appendChild(el("em", "", unit)); lab.appendChild(wrap);
    if (o.title) lab.title = o.title;
    return lab;
  }
  function selectField(label, options, current, onChange) {
    const lab = el("label", "field"); lab.appendChild(el("span", "", label));
    lab.appendChild(csSelect(options, current, (v) => { onChange(v); renderTiming(); }));
    return lab;
  }
  // Redesenha o Timing deslizando a altura (troca de modo, passos, campos). still: sem
  // animação (mudança de tamanho da janela)
  let timingMode = null;
  function renderTiming(still) {
    const adv = $("timingAdv"), fields = $("timingFields");
    const was = timingOpen && !adv.classList.contains("hidden") ? adv.offsetHeight : null;
    const modeChanged = timingMode !== null && timingMode !== timing.mode;
    timingMode = timing.mode;
    renderTimingNow();
    if (still === true || was === null || !timingOpen) return;
    slideHeight(adv, was);
    if (modeChanged) [fields, $("timingCustom")].forEach((n) => n.animate && !n.classList.contains("hidden") && n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: EASE_MS, easing: "ease" }));
  }
  function renderTimingNow() {
    const plan = timingPlan();
    const custom = timing.mode !== "all";
    $("timingText").textContent = timingSummaryText(plan) + (plan.total ? " · " + plan.total : "");
    $("timingTag").classList.toggle("hidden", !custom);
    // Verde: só avisa que o disparo não é simultâneo; amarelo quando o plano tem um problema
    $("timingTag").classList.toggle("warn", !!plan.warn);
    $("timingTag").title = plan.warn || "The cameras do not all fire at once (" + timingSummaryText(plan) + ")";
    $("timingToggle").textContent = timingOpen ? "Hide" : "Advanced";
    $("timingAdv").classList.toggle("hidden", !timingOpen);
    $("timingMini").classList.toggle("hidden", timingOpen || !custom || !plan.shots.length);
    if (!timingOpen && custom) renderTimeline($("timingMini").querySelector(".tl"), plan, true);
    if (!timingOpen) return;
    const modes = $("timingModes"); modes.innerHTML = "";
    const seg = segmented(TIMING_MODES.map(([m]) => [m, TIMING_SHORT[m]]), timing.mode, (v) => { timing.mode = v; timingSave(); renderTiming(); });
    while (seg.firstChild) modes.appendChild(seg.firstChild);
    const f = $("timingFields"); f.innerHTML = "";
    if (timing.mode === "sweep") {
      // Intervalo: campo livre (a partir de 0,05 s) e atalhos 0,1 / 0,2 / 0,3 / 0,4 s
      const interval = num(timing.interval, 0.05, 600, 0.2);
      f.appendChild(field("Interval", "sec", interval, (v) => { timing.interval = num(v, 0.05, 600, 0.2); timingSave(); }, { title: "Time from one camera to the next. Shortcuts on the right; any value from 0.05 s." }));
      const lab = el("label", "field sweep-field"); lab.appendChild(el("span", "", "Shortcuts"));
      lab.appendChild(segmented(SWEEP_INTERVALS.map((v) => [String(v), String(v)]), String(interval), (v) => { timing.interval = Number(v); timingSave(); renderTiming(); }));
      f.appendChild(lab);
      f.appendChild(selectField("Direction", directionOptions(plan.N), timing.direction, (v) => { timing.direction = v; timingSave(); }));
    }
    if (timing.mode === "groups") {
      const g = Math.max(1, Math.min(Math.max(plan.N, 1), Math.round(num(timing.groups, 1, 99, 2))));
      f.appendChild(field("Groups", "", timing.groups, (v) => { timing.groups = Math.round(num(v, 1, 99, 2)); timingSave(); }));
      f.appendChild(field("Gap", "sec", timing.gap, (v) => { timing.gap = num(v, 0.05, 600, 1); timingSave(); }, { title: "Time between one group and the next." }));
      f.appendChild(selectField("Direction", directionOptions(g), timing.groupsDirection, (v) => { timing.groupsDirection = v; timingSave(); }));
    }
    if (timing.mode === "oddeven") {
      f.appendChild(field("Gap", "sec", timing.oeGap, (v) => { timing.oeGap = num(v, 0.05, 600, 1); timingSave(); }, { title: "Time between the odd cameras and the even ones." }));
      f.appendChild(selectField("Direction", directionOptions(2, "odd", "even"), timing.oeDirection, (v) => { timing.oeDirection = v; timingSave(); }));
    }
    if (timing.mode !== "all") f.appendChild(field("Loops", "", timing.loops, (v) => { timing.loops = Math.round(num(v, 1, 99, 1)); timingSave(); }, { title: "Repeats the whole pattern this many times." }));
    if (timing.mode === "custom") f.appendChild(selectField("Direction", directionOptions(timing.steps.length), timing.stepsDirection, (v) => { timing.stepsDirection = v; timingSave(); }));
    const cust = $("timingCustom"); cust.innerHTML = ""; cust.classList.toggle("hidden", timing.mode !== "custom");
    if (timing.mode === "custom") renderTimingSteps(cust, plan.N);
    $("timingTotal").textContent = plan.total;
    renderTimeline($("timingTimeline"), plan, false);
    $("timingWarn").textContent = plan.warn; $("timingWarn").classList.toggle("hidden", !plan.warn);
  }
  function renderTimingSteps(root, N) {
    const used = new Map(); timing.steps.forEach((st, i) => (st.cams || []).forEach((o) => { if (!used.has(o)) used.set(o, i); }));
    timing.steps.forEach((st, i) => {
      const row = el("div", "timing-step");
      row.appendChild(el("span", "step-n", "Step " + (i + 1)));
      const after = el("span", "step-after");
      if (i === 0) after.appendChild(el("span", "", "at start"));
      else {
        after.appendChild(el("span", "", "after"));
        const wrap = el("span", "input-unit");
        const input = document.createElement("input"); input.type = "text"; input.inputMode = "decimal"; input.autocomplete = "off"; input.value = String(st.after);
        input.addEventListener("change", () => { st.after = num(input.value, 0, 600, 1); timingSave(); renderTiming(); });
        wrap.appendChild(input); wrap.appendChild(el("em", "", "s")); after.appendChild(wrap);
      }
      row.appendChild(after);
      const chips = el("span", "step-cams");
      for (let o = 1; o <= Math.max(N, 1); o++) {
        const on = (st.cams || []).includes(o);
        const chip = el("button", "cam-chip" + (on ? " on" : "") + (!on && used.has(o) && used.get(o) !== i ? " used" : ""), String(o));
        chip.type = "button";
        chip.title = on ? "Click to take camera " + o + " out of this step" : used.has(o) ? "Camera " + o + " is in step " + (used.get(o) + 1) + "; click to move it here" : "Click to add camera " + o + " to this step";
        chip.dataset.o = String(o);
        // Teclado (Enter/espaço): um de cada vez. Com o mouse quem cuida é o arraste logo abaixo
        chip.addEventListener("click", (e) => {
          if (e.detail !== 0) return;
          chipSet(st, o, !on);
          timingSave(); renderTiming();
        });
        // Clicar e segurar: arrastando por cima dos números, todos ficam como o primeiro ficou (entram ou saem do
        // passo). Pedido do dono, 2026-11-23, para rigs com muitas câmeras
        chip.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          chipPaintStart(e, st, chips, !on);
        });
        chips.appendChild(chip);
      }
      // Resumo do passo ("44 cameras · 1–44"): aparece no lugar dos números enquanto se arrasta um passo e, com
      // muitas câmeras, ao lado do botão que mostra ou recolhe os números
      const mine = (st.cams || []).filter((o) => o >= 1 && o <= N);
      const sumText = !mine.length ? "No cameras" : mine.length + (mine.length === 1 ? " camera · " : " cameras · ") + stepRanges(mine);
      const main = el("div", "step-main");
      main.appendChild(el("span", "step-sum", sumText));
      const body = el("div", "step-body");
      body.appendChild(chips);
      // Muitas câmeras (forma D, decisão do dono em 2026-11-23): o passo é uma barra que representa o rig inteiro,
      // com o trecho deste passo aceso e o que já está em outro passo mais claro; ao lado, quantas câmeras, e o
      // botão "Grid" que abre a grade dos números (com animação) ou fecha
      if (N > STEP_SHORT_FROM) {
        const open = stepOpen.has(st);
        row.classList.add("has-bar");
        row.classList.toggle("open", open);
        chips.classList.toggle("shut", !open);
        const head = el("div", "step-head");
        const col = el("div", "step-rig");
        const bar = el("div", "step-bar");
        bar.title = sumText;
        const own = new Set(mine);
        for (let o = 1; o <= N; ++o) bar.appendChild(el("i", own.has(o) ? "on" : used.has(o) ? "used" : ""));
        col.appendChild(bar);
        const marks = el("div", "step-bar-nums");
        let gap = 1; [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].some((v) => { gap = v; return N / v <= 4.5; });
        const nums = [1]; for (let o = gap; o < N - gap / 2; o += gap) nums.push(o); nums.push(N);
        nums.forEach((o, k) => { const m = el("span", k === 0 ? "first" : k === nums.length - 1 ? "last" : "", String(o)); m.style.left = (100 * (o - 0.5)) / N + "%"; marks.appendChild(m); });
        col.appendChild(marks);
        head.appendChild(col);
        head.appendChild(el("span", "step-count", mine.length + (mine.length === 1 ? " camera" : " cameras")));
        const label = (on) => (on ? "▴ Hide grid" : "▾ Grid");
        const toggle = button(label(open), () => {
          const now = !stepOpen.has(st);
          if (now) stepOpen.add(st); else stepOpen.delete(st);
          toggle.textContent = label(now);
          row.classList.toggle("open", now);
          chips.classList.remove("shut");
          const h = chips.offsetHeight;
          chips.classList.add("anim");
          const a = chips.animate([{ maxHeight: (now ? 0 : h) + "px" }, { maxHeight: (now ? h : 0) + "px" }], { duration: 200, easing: "ease" });
          a.onfinish = a.oncancel = () => { chips.classList.remove("anim"); chips.classList.toggle("shut", !stepOpen.has(st)); };
        });
        toggle.classList.add("step-grid-btn");
        head.appendChild(toggle);
        main.appendChild(head);
      }
      main.appendChild(body);
      row.appendChild(main);
      const remove = button("", () => { timing.steps.splice(i, 1); timingSave(); renderTiming(); }, { icon: "close", title: "Remove this step", kind: "btn-link step-x" });
      remove.disabled = timing.steps.length <= 1;
      row.appendChild(remove);
      // Segurar e arrastar muda a ordem dos passos (como nas câmeras); cada passo leva o seu "after"
      row.classList.toggle("can-drag", timing.steps.length > 1);
      row.addEventListener("pointerdown", (e) => stepPointerDown(e, row, i, root));
      root.appendChild(row);
    });
    root.appendChild(button("Add step", () => { timing.steps.push({ after: 1, cams: [] }); timingSave(); renderTiming(); }, { kind: "btn-link" }));
  }

  // Custom com muitas câmeras: a partir daqui os números de cada passo começam recolhidos; stepOpen guarda os
  // passos que o usuário abriu (só nesta sessão do app)
  const STEP_SHORT_FROM = 44;
  // "1–44, 150, 160–170"
  function stepRanges(list) {
    const out = [];
    list.slice().sort((x, y) => x - y).forEach((n) => { const l = out[out.length - 1]; if (l && l[1] === n - 1) l[1] = n; else out.push([n, n]); });
    return out.map((r) => (r[0] === r[1] ? String(r[0]) : r[0] + "–" + r[1])).join(", ");
  }
  const stepOpen = new WeakSet();

  // ----- Custom: marcar várias câmeras de um passo arrastando por cima dos números -----
  let chipPaint = null;
  function chipSet(st, o, add) {
    if (add) { timing.steps.forEach((other) => { other.cams = (other.cams || []).filter((x) => x !== o); }); st.cams = (st.cams || []).concat(o); }
    else st.cams = (st.cams || []).filter((x) => x !== o);
  }
  function chipPaintAt(x, y) {
    const p = chipPaint;
    const hit = document.elementFromPoint(x, y);
    const chip = hit && hit.closest ? hit.closest(".cam-chip") : null;
    if (!chip || chip.parentElement !== p.chips) return;
    const o = Number(chip.dataset.o);
    if (p.done.has(o)) return;
    p.done.add(o);
    chipSet(p.st, o, p.add);
    // Só a aparência, sem redesenhar: o redesenho troca os botões e cortaria o arraste
    chip.classList.toggle("on", p.add);
    if (p.add) {
      chip.classList.remove("used");
      p.chips.closest("#timingCustom").querySelectorAll('.step-cams .cam-chip[data-o="' + o + '"]').forEach((c) => { if (c !== chip) { c.classList.remove("on"); c.classList.add("used"); } });
    }
  }
  function chipPaintMove(e) {
    const p = chipPaint;
    if (!p) return;
    // Mouse rápido pula números: preenche o caminho desde o último ponto
    const dx = e.clientX - p.x, dy = e.clientY - p.y, n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 8));
    for (let k = 1; k <= n; ++k) chipPaintAt(p.x + (dx * k) / n, p.y + (dy * k) / n);
    p.x = e.clientX; p.y = e.clientY;
  }
  function chipPaintEnd() {
    if (!chipPaint) return;
    chipPaint = null;
    window.removeEventListener("pointermove", chipPaintMove, true);
    window.removeEventListener("pointerup", chipPaintEnd, true);
    window.removeEventListener("pointercancel", chipPaintEnd, true);
    timingSave(); renderTiming();
  }
  function chipPaintStart(e, st, chips, add) {
    chipPaint = { st, chips, add, done: new Set(), x: e.clientX, y: e.clientY };
    chipPaintAt(e.clientX, e.clientY);
    window.addEventListener("pointermove", chipPaintMove, true);
    window.addEventListener("pointerup", chipPaintEnd, true);
    window.addEventListener("pointercancel", chipPaintEnd, true);
  }

  // ----- Arrastar passos do Custom para reordenar -----
  let stepDrag = null;
  function stepRows(root) { return [...root.querySelectorAll(".timing-step")]; }
  function stepPointerDown(e, row, index, root) {
    if (e.button !== 0 || timing.steps.length <= 1 || e.target.closest("button, input, select")) return;
    e.preventDefault();  // sem seleção de texto pelo caminho do arraste
    stepDrag = { row, index, root, y: e.clientY, moved: false };
    row.setPointerCapture(e.pointerId);
    row.onpointermove = stepPointerMove;
    row.onpointerup = (ev) => stepEndDrag(stepDrag && stepDrag.moved ? stepInsertion(ev.clientY) : null);
    row.onpointercancel = () => stepEndDrag(null);
  }
  function stepInsertion(y) {
    return stepRows(stepDrag.root).filter((r) => {
      if (r === stepDrag.row) return false;
      const b = r.getBoundingClientRect();
      return b.top + b.height / 2 < y;
    }).length;
  }
  function stepScroller(node) {
    for (let n = node.parentElement; n; n = n.parentElement) {
      const oy = getComputedStyle(n).overflowY;
      if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return document.scrollingElement;
  }
  // Põe o passo arrastado debaixo do mouse e o marcador no lugar onde ele cairia
  function stepDragPlace() {
    const d = stepDrag;
    if (!d || !d.moved) return;
    const r = d.row.getBoundingClientRect();
    d.ty = d.lastY - (r.top - d.ty + r.height / 2);
    d.row.style.transform = "translateY(" + d.ty + "px)";
    const others = stepRows(d.root).filter((x) => x !== d.row);
    const target = stepInsertion(d.lastY);
    let marker = d.root.querySelector(".camera-drop");
    if (!marker) { marker = document.createElement("div"); marker.className = "camera-drop"; d.root.appendChild(marker); }
    const top = !others.length ? 0 : target < others.length ? others[target].offsetTop - 5
      : others[others.length - 1].offsetTop + others[others.length - 1].offsetHeight + 3;
    marker.style.top = top + "px";
  }
  // Perto da borda de cima ou de baixo da área que rola, a lista rola sozinha enquanto se arrasta
  function stepAutoScroll() {
    const d = stepDrag;
    if (!d || !d.moved) return;
    const sc = d.scroller, b = sc === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : sc.getBoundingClientRect();
    // Enquanto os passos encolhem, o passo arrastado continua à vista: a lista rola até ele ficar debaixo do mouse
    if (performance.now() - d.since < 320) {
      const r = d.row.getBoundingClientRect();
      sc.scrollTop += r.top - d.ty + r.height / 2 - d.lastY;
      stepDragPlace();
    }
    const edge = 48, up = b.top + edge - d.lastY, down = d.lastY - (b.bottom - edge);
    const v = up > 0 ? -Math.min(18, 4 + up / 3) : down > 0 ? Math.min(18, 4 + down / 3) : 0;
    if (v) { const before = sc.scrollTop; sc.scrollTop += v; if (sc.scrollTop !== before) stepDragPlace(); }
    d.raf = requestAnimationFrame(stepAutoScroll);
  }
  function stepPointerMove(e) {
    const d = stepDrag;
    if (!d) return;
    d.lastY = e.clientY;
    if (!d.moved) {
      if (Math.abs(e.clientY - d.y) < 6) return;
      d.moved = true;
      d.ty = 0;
      d.row.classList.add("dragging");
      // Com muitas câmeras cada passo fica mais alto que o painel e não dá para chegar no outro passo (pedido do
      // dono, 2026-11-23): durante o arraste os passos encolhem para uma linha com o resumo das câmeras
      // O recolhimento é animado, para não ser brusco (pedido do dono, 2026-11-23)
      const bodies = [...d.root.querySelectorAll(".step-body")];
      bodies.forEach((b) => { b.style.height = b.offsetHeight + "px"; });
      d.root.classList.add("reordering");
      void d.root.offsetHeight;
      bodies.forEach((b) => { b.style.height = "0px"; });
      d.scroller = stepScroller(d.root);
      d.since = performance.now();
      d.raf = requestAnimationFrame(stepAutoScroll);
    }
    stepDragPlace();
  }
  function stepEndDrag(target) {
    const d = stepDrag;
    stepDrag = null;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    d.row.onpointermove = d.row.onpointerup = d.row.onpointercancel = null;
    d.row.classList.remove("dragging");
    d.row.style.transform = "";
    d.root.classList.remove("reordering");
    d.root.querySelectorAll(".step-body").forEach((b) => { b.style.height = ""; });
    const marker = d.root.querySelector(".camera-drop");
    if (marker) marker.remove();
    const show = (index) => { const r = stepRows(d.root)[index]; if (r && d.moved) r.scrollIntoView({ block: "nearest" }); };
    if (target === null || target === d.index) { show(d.index); return; }
    const [step] = timing.steps.splice(d.index, 1);
    timing.steps.splice(target, 0, step);
    timingSave(); renderTiming(true);
    show(target);
  }
  $("timingToggle").addEventListener("click", () => {
    timingOpen = !timingOpen;
    document.body.classList.toggle("timing-open", timingOpen);  // o painel Bullet time cresce (deslizando, no CSS)
    if (timingOpen) {
      renderTiming(true);
      slideOpen($("timingAdv"));
    } else {
      // Fecha deslizando; só no fim some (e aparece o resumo pequeno)
      $("timingToggle").textContent = "Advanced";
      slideClosed($("timingAdv"), () => { renderTiming(true); const mini = $("timingMini"); if (!mini.classList.contains("hidden")) slideOpen(mini); });
    }
  });
  window.addEventListener("resize", () => renderTiming(true));

  // Cancelar o bullet time: botão na contagem, Esc na contagem ou o botão de disparo
  // (que vira "Cancel bullet time" enquanto roda). O que já foi disparado não volta.
  function cancelShoot() {
    if (!(busy && busyAction === "shoot") || shootCancelling) return;
    shootCancelling = true;
    $("countdownCancel").disabled = true;
    updateButtons();
    window.cancelShoot();
  }
  $("countdownCancel").addEventListener("click", cancelShoot);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || ui.countdownOverlay.classList.contains("hidden")) return;
    e.stopImmediatePropagation();
    cancelShoot();
  }, true);
  ui.logToggle.addEventListener("click", () => {
    ui.log.classList.toggle("expanded");
    ui.log.classList.toggle("collapsed");
    ui.logList.scrollTop = ui.logList.scrollHeight;
    statsWatch(ui.log.classList.contains("expanded"));
  });
  // Esc com o Activity aberto fecha ele (se nada estiver por cima: janela, menu, aviso ou tela cheia)
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !ui.log.classList.contains("expanded")) return;
    if ([...document.querySelectorAll(".overlay:not(.hidden)")].some((o) => o.getClientRects().length > 0)) return;
    if (selectMenu || document.querySelector("body > .project-menu") || isFullscreen()) return;
    e.preventDefault();
    ui.logToggle.click();
    ui.logToggle.focus();
  });
  // Barra de cima: o texto não quebra; quando falta espaço, some primeiro o que importa menos
  // (1 tamanho da lixeira, 2 números do projeto, 3 versão do app, 4 texto do "Update", 5 só o número
  // de câmeras)
  const topbar = document.querySelector(".topbar");
  const FIT_STEPS = 5;  // 5: "30 cameras ready" vira só "30"
  let fitting = false, fitQueued = false;
  function fitTopbar() {
    fitQueued = false;
    if (!topbar || fitting) return;
    fitting = true;
    for (let k = 1; k <= FIT_STEPS; k++) topbar.classList.remove("fit-" + k);
    for (let k = 1; k <= FIT_STEPS && topbar.scrollWidth > topbar.clientWidth + 1; k++) topbar.classList.add("fit-" + k);
    fitting = false;
  }
  function queueFit() { if (!fitQueued) { fitQueued = true; requestAnimationFrame(fitTopbar); } }
  if (topbar) {
    window.addEventListener("resize", queueFit);
    // Textos da barra mudando (projeto, lixeira, câmeras, atualização): confere de novo
    new MutationObserver((list) => { if (list.some((m) => m.target !== topbar)) queueFit(); })
      .observe(topbar, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
    queueFit();
  }
  ui.restartAppBtn.addEventListener("click", restartApp);
  // Show technical details: as linhas técnicas entram e saem sem a lista "pular". A linha comum que
  // estava no alto da área visível fica no mesmo lugar (se a lista estava no fim, continua no fim);
  // as linhas técnicas que aparecem surgem devagar.
  ui.techToggle.addEventListener("change", () => {
    const list = ui.logList, on = ui.techToggle.checked;
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 4;
    const top = list.getBoundingClientRect().top;
    const anchor = [...list.children].find((li) => !li.classList.contains("tech") && li.getBoundingClientRect().bottom > top + 1);
    const before = anchor ? anchor.getBoundingClientRect().top - top : 0;
    list.classList.toggle("show-tech", on);
    ui.log.classList.toggle("show-tech", on);
    if (atEnd) list.scrollTop = list.scrollHeight;
    else if (anchor) list.scrollTop += (anchor.getBoundingClientRect().top - top) - before;
    if (on) {
      const box = list.getBoundingClientRect();
      [...list.querySelectorAll("li.tech")].forEach((li) => {
        const r = li.getBoundingClientRect();
        if (r.bottom >= box.top && r.top <= box.bottom && li.animate) li.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
      });
    }
  });

  // ----- Uso do computador no rodapé do Activity (2.12.4) -----
  // Mede só com o painel aberto (a cada 2 s); fechado, custo zero. A primeira amostra só dá a
  // base da % de CPU, então os primeiros 2 s mostram "—".
  let statsTimer = null;
  let statsLast = null;  // último evento, para a cópia da Activity
  function statsWatch(on) {
    if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
    if (!on || typeof window.systemStats !== "function") return;
    const ask = () => { try { window.systemStats(); } catch (e) {} };
    ask();
    statsTimer = setInterval(ask, 2000);
  }
  const fmtGB = (b) => (b > 0 ? (b >= 100e9 ? Math.round(b / 1e9) : (b / 1e9).toFixed(1)) + " GB" : "—");
  const fmtMB = (b) => (b > 0 ? Math.round(b / 1e6) + " MB" : "—");
  const fmtPct = (v) => (typeof v === "number" ? v.toFixed(v < 10 ? 1 : 0) + "%" : "—");
  function statsText(e, tech) {
    if (!e || !e.ok) return { app: "Stillpoint —", sys: "Computer —" };
    const app = ["Stillpoint " + fmtPct(e.appCpu) + " CPU", fmtMB(e.appMemory),
      "1 + " + plural(Math.max(0, (e.processes || 1) - 1), "camera process", "camera processes")]
      .concat(tech ? [plural(e.threads || 0, "thread", "threads")] : []).join(" · ");
    const sys = ["Computer " + fmtPct(e.systemCpu) + " CPU", fmtGB(e.memoryAvailable) + " of " + fmtGB(e.memoryTotal) + " free",
      (e.diskLabel || "Disk") + " " + (e.diskFree >= 0 ? fmtGB(e.diskFree) + " free" : "—")].join(" · ");
    return { app, sys };
  }
  function renderStats(e) {
    statsLast = e;
    const t = statsText(e, false);
    const appEl = $("logStatsApp"), sysEl = $("logStatsSys");
    appEl.textContent = t.app;
    if (e && e.ok) { const th = el("span", "tech-only", " · " + plural(e.threads || 0, "thread", "threads")); appEl.appendChild(th); }
    sysEl.textContent = t.sys;
  }

  // Copia a atividade que está na tela (com os detalhes técnicos, se ligados)
  function copyText(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed"; area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    area.remove();
    if (!ok && navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
    return Promise.resolve(ok);
  }
  ui.copyLogBtn.addEventListener("click", () => {
    const lines = [...ui.logList.children]
      .filter((li) => li.offsetParent !== null)
      .map((li) => li.querySelector(".log-time").textContent + "  " + li.querySelector(".log-text").textContent);
    if (statsLast && statsLast.ok) { const t = statsText(statsLast, ui.techToggle.checked); lines.push("Usage: " + t.app + " | " + t.sys); }
    copyText(lines.join("\n")).then((ok) => toast(ok ? "Activity copied (" + plural(lines.length, "line", "lines") + ")" : "Could not copy the activity"));
  });

  updateButtons();
  renderCameras();
  readyStatus();
  // Ao fim da procura inicial, mostra o guia se nenhuma câmera apareceu
  setTimeout(() => { renderCameras(); readyStatus(); }, SEARCH_GRACE_MS + 100);
  // Lixeira: o número no botão desde a abertura
  if (typeof window.trashList === "function")
    Promise.resolve(window.trashList()).then((r) => { const all = r ? (r.items || []) : [], rids = new Set(all.filter((i) => i.restored).map((i) => i.id)); const top = all.filter((i) => !i.restored && (!i.parent || rids.has(i.parent))); if (r) setTrashInfo({ count: top.length, bytes: top.reduce((t, i) => t + (+i.bytes || 0), 0), days: r.days }); });
  Promise.resolve(window.uiReady()).then((info) => {
    refreshSessions();
    refreshEditing();
    checkLrLive();  // recados do plugin (editadas que chegaram), mesmo sem sessão "In Lightroom"
    if (info && info.unsavedSessions > 0) offerRecovery(info.unsavedSessions);
    if (info && info.testRestart) { testRestart = true; ui.restartAppBtn.classList.remove("hidden"); }
    upd.info = info || null;
    loadPrefs(info);
    if (info && info.project) setProject(info.project);
    if (info && info.projectsFolder) { projectsFolder = info.projectsFolder; renderProjectsFolder(); }
    // (o Timing deixou de ser lembrado no aplicativo inteiro: vem do Project aberto, ou é o padrão; decisão do dono, 2026-11-11)
    if (rigFolder === null) { rigFolder = ""; rigPanelApply(""); rigCheckSoon(1500); }
    else renderTiming();
    if (info && info.live) {
      try { const l = JSON.parse(info.live); sound = { sound: l.sound !== false, sounds: l.sounds !== false }; } catch (e) {}
    }
    renderSoundBtn();
    if (info && info.fakeCameras) log("Fake cameras: " + info.fakeCameras + " (STILLPOINT_FAKE_CAMERAS). Shots make test photos.", "warn");
    if (info && info.os === "windows") menuEl.btn.classList.remove("hidden");
    if (info && info.version) {
      $("brandVersion").textContent = "v" + info.version;
      $("brandVersion").title = "Stillpoint " + info.version;
    }
    if (info && info.previousVersion && isNewer(info.version, info.previousVersion))
      toast("Updated to Stillpoint " + info.version, 5000);
    checkForUpdate();
  });
})();
