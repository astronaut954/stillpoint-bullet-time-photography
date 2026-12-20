// Janela Live: o que está acontecendo no disparo, em tamanho de palco (uma janela
// separada: tela cheia num segundo monitor/TV ou flutuante). Recebe os mesmos avisos do
// programa que a página principal (window.onCoreEvent -> Live.handle) e desenha:
// contagem inicial, as câmeras na ordem do rig (disparadas, disparando agora, próximas),
// a contagem até o próximo grupo, as fotos chegando e a sequência tocando em loop no fim.
//
// Dois modos: Operator (tudo: câmeras, plano, fotos recebidas, erros) e Audience (só a
// contagem, "hold still", a contagem entre grupos e a sequência no fim).
// Layout das câmeras: arc (padrão), circle ou line. Display: janela (sempre à frente ou
// não) ou tela cheia num monitor escolhido; isso quem faz é o app (cb.display).
//
// A página (live.html) chama Live.init(callbacks, opções, som), Live.setCameras(lista),
// Live.setSound(som) e, quando a sessão nova chega, Live.playback(fotos, carregar).
// Live.handle(evento) recebe os avisos. O som (ligado/desligado, bip por grupo) é um
// ajuste do app inteiro, não da janela: a página só pede a mudança (cb.setSound).
window.Live = (function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const DEFAULTS = { mode: "operator", layout: "arc", display: "window", screen: "", onTop: false, speed: 1, reverse: true };
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5];  // 1x = 220 ms por foto, como na janela principal
  const NUMERIC_GAP_MS = 1500;   // contagem em números só para intervalos maiores que isto
  const FLASH_MS = 320;          // quanto tempo a câmera fica branca depois de disparar
  const PIN_MS = 15000;          // parada numa sessão: volta a tocar todas depois disto (decisão do dono, 2026-11-05)

  const S = {
    open: false,
    opts: Object.assign({}, DEFAULTS),
    sound: { sound: true, sounds: true },
    screens: [],               // [{name, primary}] do app
    cams: [],                  // [{name, number, model, connected}] na ordem do rig
    plan: null,                // {all, countdown, sessions, shots:[{cam, number, t}], groups:[{t, idx:[...]}]}
    session: { index: 1, total: 1 },
    phase: "idle",             // idle | countdown | firing | receiving | done | cancelled | failed
    countdown: 0,
    t0: 0,                     // instante (performance.now) do primeiro disparo
    fired: new Set(),          // índices (1..n) do plano já disparados
    failed: new Set(),         // nomes de câmeras com erro no disparo
    lost: new Set(),           // câmeras cuja foto não chegou
    received: { done: 0, total: 0 },
    elapsedMs: 0,              // duração do disparo (do primeiro ao último)
    play: { urls: [], i: 0, dir: 1, timer: 0, waiting: false },
    // Várias sessões num disparo (decisão do dono, 2026-11-05: caminho B com as setas da A). list: as sessões que já
    // chegaram neste disparo ({name, urls}); cur: a que está tocando; pinned: parada numa só (‹ › ou ← → no
    // Operator); volta sozinha para "Playing all" depois de PIN_MS
    multi: { list: [], cur: 0, pinned: false, active: false, pinTimer: 0 },
    raf: 0,
    hideTimer: 0,
    rigVisible: false,
  };
  let cb = {};
  let el = null;

  // ---------------------------------------------------------------- utilidades
  function fmtS(ms) { return (Math.max(0, ms) / 1000).toFixed(1) + " s"; }
  function camNumber(name) {
    const c = S.cams.find((x) => x.name === name);
    return c ? c.number : 0;
  }
  function camList(numbers) {
    const list = numbers.slice().sort((a, b) => a - b);
    if (list.length <= 6) return list.join(", ");
    return list.slice(0, 5).join(", ") + " … " + list[list.length - 1];
  }
  function groupsOf(shots) {
    const groups = [];
    shots.forEach((s, i) => {
      const last = groups[groups.length - 1];
      if (last && last.t === s.t) last.idx.push(i + 1);
      else groups.push({ t: s.t, idx: [i + 1] });
    });
    return groups;
  }
  function planSummary() {
    const p = S.plan;
    if (!p) return S.cams.length ? S.cams.length + " cameras" : "";
    const n = p.shots.length;
    if (p.all) return n + " cameras · all at once";
    const g = p.groups.length;
    const total = p.shots[n - 1].t;
    if (g === n) return n + " shots · one after another · " + fmtS(total);
    return n + " shots · " + g + " groups · " + fmtS(total);
  }

  // ---------------------------------------------------------------- montagem
  function build() {
    el = {
      root: $("live"),
      top: $("liveTop"), topInfo: $("liveTopInfo"), topRight: $("liveTopRight"),
      big: $("liveBig"), sub: $("liveSub"),
      st: $("liveStatus"), stN: $("liveStatusN"), stT: $("liveStatusT"),
      rig: $("liveRig"), next: $("liveNext"), legend: $("liveLegend"),
      bar: $("liveBar"), fill: $("liveBarFill"), ticks: $("liveBarTicks"),
      film: $("liveFilm"), stage: $("liveStage"), stageImg: $("liveStageImg"),
      hint: $("liveHint"), tools: $("liveTools"), flash: $("liveFlash"),
      sess: $("liveSess"), sessLabel: $("liveSessLabel"), sessMode: $("liveSessMode"), sessAll: $("liveSessAll"),
      sessPrev: $("liveSessPrev"), sessNext: $("liveSessNext"), reset: $("liveReset"), playMore: $("livePlayMore"),
      modeBtns: Array.from(document.querySelectorAll("#liveTools [data-mode]")),
      layoutBtns: Array.from(document.querySelectorAll("#liveTools [data-layout]")),
      displayBtns: Array.from(document.querySelectorAll("#liveTools [data-display]")),
      onTop: $("liveOnTop"), onTopLabel: $("liveOnTopLabel"), another: $("liveAnother"),
      sounds: $("liveSounds"), close: $("liveClose"),
      slower: $("liveSlower"), faster: $("liveFaster"), speed: $("liveSpeed"), reverse: $("liveReverse"),
      screens: $("liveScreens"), screensList: $("liveScreensList"), screensCancel: $("liveScreensCancel"), screensIdentify: $("liveScreensIdentify"), changeDisplay: $("liveChangeDisplay"),
    };
    el.sounds.addEventListener("change", () => setSound({ sounds: el.sounds.checked }));
    el.slower.addEventListener("click", () => changeSpeed(-1));
    el.faster.addEventListener("click", () => changeSpeed(1));
    el.reverse.addEventListener("change", () => setOpts({ reverse: el.reverse.checked }));
    el.screensCancel.addEventListener("click", () => el.screens.classList.add("hidden"));
    el.screensIdentify.addEventListener("click", () => { if (cb.identify) cb.identify(); });
    el.changeDisplay.addEventListener("click", () => chooseScreen());
    el.modeBtns.forEach((b) => b.addEventListener("click", () => setOpts({ mode: b.dataset.mode })));
    el.layoutBtns.forEach((b) => b.addEventListener("click", () => setOpts({ layout: b.dataset.layout })));
    el.displayBtns.forEach((b) => b.addEventListener("click", () => { if (b.dataset.display === "full") askFullScreen(); else setOpts({ display: "window" }); }));
    el.onTop.addEventListener("change", () => setOpts({ onTop: el.onTop.checked }));
    el.another.addEventListener("click", () => { if (cb.another) cb.another(); });
    el.close.addEventListener("click", close);
    el.sessPrev.addEventListener("click", () => pickSession(S.multi.cur - 1, true));
    el.sessNext.addEventListener("click", () => pickSession(S.multi.cur + 1, true));
    el.sessAll.addEventListener("click", () => pickSession(S.multi.cur, false));
    el.reset.addEventListener("click", () => resetView());
    el.root.addEventListener("mousemove", showTools);
    el.root.addEventListener("mousedown", showTools);
    // Um botão clicado não fica com o foco: Space continua sendo "disparar", não o botão
    // (só com o mouse: pelo teclado, Enter, o foco fica no botão para o Tab seguir dali)
    el.root.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && e.detail > 0) b.blur(); });
    window.addEventListener("resize", () => { if (S.open) layoutRig(); });
    document.addEventListener("keydown", onKey, true);
    // Teclado: o Tab passa pelas opções (que aparecem e ficam à mostra enquanto o foco estiver
    // nelas), com contorno verde; Enter aperta o botão e marca/desmarca as caixas.
    document.addEventListener("keydown", onTab, true);
    // Cmd+` (Mac): volta para a janela principal / a outra Live; com Shift, a anterior
    document.addEventListener("keydown", (e) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.code !== "Backquote" || typeof window.cycleWindows !== "function") return;
      e.preventDefault(); e.stopImmediatePropagation();
      window.cycleWindows(e.shiftKey ? "1" : "0");
    }, true);
    document.addEventListener("mousedown", () => document.documentElement.classList.remove("kbd-focus"), true);
    document.addEventListener("focusin", () => { if (document.documentElement.classList.contains("kbd-focus")) showTools(); });
  }
  function focusables(scope) {
    return [...scope.querySelectorAll("button, input, select, a[href], [tabindex]")].filter((x) =>
      !x.disabled && x.tabIndex >= 0 && x.getClientRects().length > 0 && !x.closest(".hidden"));
  }
  function onTab(e) {
    if (!S.open) return;
    if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type === "checkbox") {
      e.preventDefault(); e.stopImmediatePropagation();
      e.target.click();
      return;
    }
    if (e.key !== "Tab" || e.metaKey || e.ctrlKey || e.altKey) return;
    const scope = el.screens.classList.contains("hidden") ? el.root : el.screens;
    const list = focusables(scope);
    if (!list.length) return;
    e.preventDefault();
    document.documentElement.classList.add("kbd-focus");
    showTools();
    const i = list.indexOf(document.activeElement);
    const next = i < 0 ? (e.shiftKey ? list[list.length - 1] : list[0]) : list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length];
    next.focus();
  }

  function showTools() {
    if (!el) return;
    el.root.classList.add("tools-visible");
    clearTimeout(S.hideTimer);
    S.hideTimer = setTimeout(function hide() {
      // Com o foco do teclado numa opção, continua à mostra
      const a = document.activeElement;
      if (document.documentElement.classList.contains("kbd-focus") && a && a !== document.body && el.root.contains(a)) { S.hideTimer = setTimeout(hide, 2500); return; }
      el.root.classList.remove("tools-visible");
    }, 2500);
  }

  function onKey(e) {
    if (!S.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!el.screens.classList.contains("hidden")) el.screens.classList.add("hidden");
      else if (S.phase === "countdown" || S.phase === "firing" || S.phase === "receiving") { if (cb.cancel) cb.cancel(); }
      else if (S.opts.display === "full") setOpts({ display: "window" });
      else close();
    } else if (e.key === "f" || e.key === "F") {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
      e.preventDefault();
      if (S.opts.display === "full") setOpts({ display: "window" }); else askFullScreen();
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && multiOn() && S.opts.mode === "operator") {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
      e.preventDefault();
      pickSession(S.multi.cur + (e.key === "ArrowRight" ? 1 : -1), true);
    } else if ((e.key === "a" || e.key === "A") && multiOn() && S.multi.pinned && S.opts.mode === "operator" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
      e.preventDefault();
      pickSession(S.multi.cur, false);
    } else if (e.key === " ") {
      if (e.target.tagName === "INPUT") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if ((S.phase === "idle" || S.phase === "done" || S.phase === "cancelled" || S.phase === "failed") && cb.shoot) cb.shoot();
    }
  }

  // Tela cheia: com mais de um monitor, pergunta em qual; com um só, vai direto
  // Tela cheia: com um monitor, direto; com um monitor já escolhido antes e ainda ligado,
  // direto também (não pergunta toda vez); senão, pergunta. `always` força a pergunta
  // ("Change display"). Decisões de 2026-10-28.
  function askFullScreen(always) {
    if (S.screens.length < 2) { setOpts({ display: "full", screen: S.screens[0] ? S.screens[0].name : "" }); return; }
    if (!always && S.opts.screen && S.screens.some((sc) => sc.name === S.opts.screen)) { setOpts({ display: "full", applyDisplay: S.opts.display === "full" }); return; }
    chooseScreen();
  }
  function chooseScreen() {
    el.screensList.innerHTML = "";
    S.screens.forEach((sc, i) => {
      const b = document.createElement("button");
      b.className = "btn btn-secondary" + (sc.name === S.opts.screen ? " current" : "");
      b.innerHTML = '<span class="live-screen-n"></span>';
      b.querySelector(".live-screen-n").textContent = String(i + 1);
      b.appendChild(document.createTextNode(sc.name + (sc.primary ? "  ·  main display" : "")));
      b.addEventListener("click", () => { el.screens.classList.add("hidden"); setOpts({ display: "full", screen: sc.name, applyDisplay: true }); });
      el.screensList.appendChild(b);
    });
    el.screens.classList.remove("hidden");
  }
  function changeSpeed(delta) {
    const i = Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(S.opts.speed) + delta));
    setOpts({ speed: SPEEDS[i] });
  }

  function setOpts(change, silent) {
    const before = JSON.stringify([S.opts.display, S.opts.screen, S.opts.onTop]);
    const applyDisplay = !!change.applyDisplay;
    delete change.applyDisplay;
    Object.assign(S.opts, change);
    if (!["operator", "audience"].includes(S.opts.mode)) S.opts.mode = "operator";
    if (!["arc", "circle", "line"].includes(S.opts.layout)) S.opts.layout = "arc";
    if (!["window", "full"].includes(S.opts.display)) S.opts.display = "window";
    S.opts.onTop = !!S.opts.onTop;
    S.opts.screen = String(S.opts.screen || "");
    if (!SPEEDS.includes(Number(S.opts.speed))) S.opts.speed = 1;
    S.opts.speed = Number(S.opts.speed);
    S.opts.reverse = S.opts.reverse !== false;
    if (S.opts.display === "full" && !S.screens.some((sc) => sc.name === S.opts.screen))
      S.opts.screen = (S.screens.find((sc) => !sc.primary) || S.screens[0] || { name: "" }).name;
    if (!silent && cb.save) cb.save(Object.assign({}, S.opts));
    const after = JSON.stringify([S.opts.display, S.opts.screen, S.opts.onTop]);
    if (((!silent && before !== after) || applyDisplay) && cb.display) cb.display(Object.assign({}, S.opts));
    renderOpts();
    if (el && S.open) layoutRig();
    if (S.play.urls.length) restartPlayTimer();
    render();
  }
  function setSound(change) {
    Object.assign(S.sound, change);
    if (cb.setSound) cb.setSound(Object.assign({}, S.sound));
    renderOpts();
  }
  function renderOpts() {
    if (!el) return;
    el.root.classList.toggle("audience", S.opts.mode === "audience");
    // Duas janelas Live abertas (decisão do dono, 2026-11-05): uma Operator e a outra Audience, o modo fica preso e só
    // mostra qual é esta; fechando uma, volta a dar para trocar
    const locked = (S.lives || 0) > 1;
    el.modeBtns.forEach((b) => {
      b.classList.toggle("on", b.dataset.mode === S.opts.mode);
      b.disabled = locked;
      b.title = locked ? "Two Live windows are open: one is Operator, the other Audience. Close one to change the mode." : "";
    });
    if (el.modeBtns[0]) el.modeBtns[0].parentElement.classList.toggle("locked", locked);
    el.layoutBtns.forEach((b) => b.classList.toggle("on", b.dataset.layout === S.opts.layout));
    el.displayBtns.forEach((b) => b.classList.toggle("on", b.dataset.display === S.opts.display));
    el.onTop.checked = S.opts.onTop;
    const v = S.opts.speed;
    el.speed.textContent = (v % 1 === 0 ? v.toFixed(1) : String(v)) + "x";
    el.slower.disabled = SPEEDS.indexOf(v) === 0;
    el.faster.disabled = SPEEDS.indexOf(v) === SPEEDS.length - 1;
    el.reverse.checked = S.opts.reverse;
    el.onTopLabel.classList.toggle("hidden", S.opts.display === "full");
    el.changeDisplay.classList.toggle("hidden", !(S.opts.display === "full" && S.screens.length > 1));
    el.another.classList.toggle("hidden", !cb.another);
    // Duas Live já abertas: desligado até uma fechar
    el.another.disabled = S.lives >= 2;
    el.another.title = S.lives >= 2 ? "Two Live windows are open. Close one to open another."
      : "A second Live window, for example Operator here and Audience on the TV";
    el.sounds.checked = S.sound.sounds;
  }

  // ---------------------------------------------------------------- câmeras (rig)
  function rigNodes() {
    return Array.from(el.rig.querySelectorAll(".live-cam"));
  }
  function buildRig() {
    el.rig.innerHTML = "";
    S.cams.forEach((c) => {
      const d = document.createElement("div");
      d.className = "live-cam";
      d.dataset.name = c.name;
      d.innerHTML = "<span></span>";
      d.firstChild.textContent = c.number || "";
      d.title = c.model ? c.model + " (" + c.name + ")" : c.name;
      el.rig.appendChild(d);
    });
    layoutRig();
  }
  // Posições das n câmeras (em % do palco) e o centro do desenho. "wide" é o desenho para muitas câmeras (forma A
  // escolhida pelo dono em 2026-11-23): usa a largura toda da janela e espalha as câmeras a distâncias iguais
  function rigPoints(layout, wide, n, w, h) {
    const out = [];
    if (layout === "line") {
      const m = wide ? 2 : 8;
      for (let i = 0; i < n; ++i) out.push({ x: n === 1 ? 50 : m + ((100 - 2 * m) * i) / (n - 1), y: 50, cx: 50, cy: -1e6 });
      return out;
    }
    const circle = layout === "circle";
    // arco: do canto inferior esquerdo, por cima, ao canto inferior direito
    const start = circle ? -Math.PI / 2 : Math.PI * 1.06, end = circle ? Math.PI * 1.5 : -Math.PI * 0.06;
    const cx = 50, cy = circle ? (wide ? 52 : 56) : (wide ? 70 : 62);
    const rx = circle ? (wide ? 44 : 38 * (h / w)) : (wide ? 40 : 42 * Math.min(1, (h / w) * 1.6));
    const ry = circle ? (wide ? 40 : 38) : (wide ? 62 : 48);
    const at = (a) => ({ x: cx + rx * Math.cos(a), y: circle ? cy + ry * Math.sin(a) : cy - ry * Math.sin(a), cx, cy });
    const steps = circle ? n : n - 1;
    if (!wide || n < 2) {
      for (let i = 0; i < n; ++i) out.push(at(n === 1 && !circle ? Math.PI / 2 : start + ((end - start) * i) / steps));
      return out;
    }
    // Distâncias iguais ao longo da curva (em px): senão, numa janela larga, as câmeras se amontoam nas pontas
    const K = 720, len = [0];
    let prev = at(start);
    for (let k = 1; k <= K; ++k) {
      const p = at(start + ((end - start) * k) / K);
      len.push(len[k - 1] + Math.hypot(((p.x - prev.x) * w) / 100, ((p.y - prev.y) * h) / 100));
      prev = p;
    }
    let k = 0;
    for (let i = 0; i < n; ++i) {
      const want = (len[K] * i) / steps;
      while (k < K - 1 && len[k + 1] < want) ++k;
      const f = len[k + 1] > len[k] ? (want - len[k]) / (len[k + 1] - len[k]) : 0;
      out.push(at(start + ((end - start) * (k + Math.min(1, f))) / K));
    }
    return out;
  }
  // Menor distância (px) entre câmeras vizinhas
  function rigGap(pts, w, h) {
    let gap = Infinity;
    for (let i = 1; i < pts.length; ++i)
      gap = Math.min(gap, Math.hypot(((pts[i].x - pts[i - 1].x) * w) / 100, ((pts[i].y - pts[i - 1].y) * h) / 100));
    return gap;
  }
  // Posições em % do palco: arco (200° em volta do assunto, embaixo), círculo ou linha.
  // Quando as bolinhas de 30 px (o menor tamanho com número legível) se encostariam, o desenho passa a usar a largura
  // toda da janela ("many"); se ainda assim não cabem com número, viram pontos ("tiny"): um por câmera, encolhido até
  // caberem todos, com os números por fora de 10 em 10, e só a câmera que dispara cresce e mostra o número
  function layoutRig() {
    const nodes = rigNodes();
    const n = nodes.length;
    if (!n) return;
    const w = el.rig.clientWidth || 1, h = el.rig.clientHeight || 1;
    const layout = S.opts.layout;
    let size = Math.max(30, Math.min(64, Math.min(w / (n * 1.25), h / 6)));
    let pts = rigPoints(layout, false, n, w, h);
    const many = n > 1 && rigGap(pts, w, h) < size * 1.1;
    let tiny = false;
    if (many) {
      pts = rigPoints(layout, true, n, w, h);
      const gap = rigGap(pts, w, h);
      tiny = gap < 30 * 1.1;
      size = tiny ? Math.max(4, Math.min(26, gap * 0.82)) : Math.min(size, gap / 1.1);
    }
    el.rig.style.setProperty("--cam-size", size + "px");
    el.rig.querySelectorAll(".live-ten").forEach((e) => e.remove());
    const placed = [];
    nodes.forEach((node, i) => {
      const p = pts[i];
      node.style.left = p.x + "%";
      node.style.top = p.y + "%";
      const num = Number(node.firstChild.textContent) || i + 1;
      if (!tiny || !(i === 0 || num % 10 === 0)) return;
      // Número por fora do desenho (na linha, embaixo), a uma distância que não encosta na câmera que cresce
      let dx = ((p.x - p.cx) * w) / 100, dy = ((p.y - p.cy) * h) / 100;
      if (layout === "line") { dx = 0; dy = 1; }
      const len = Math.hypot(dx, dy) || 1, off = 30;
      const lx = (p.x * w) / 100 + (dx / len) * off, ly = (p.y * h) / 100 + (dy / len) * off;
      // No círculo a última câmera fica ao lado da primeira: o número que cairia em cima de outro não aparece
      // (a folga conta a largura de cada número: antes era fixa, para três algarismos, e o "10" sumia por estar
      // "perto demais" do "1", mesmo cabendo; captura do dono, 2026-12-20)
      const chars = String(num).length;
      if (placed.some((q) => Math.abs(q[0] - lx) < (q[2] + chars) * 3.75 + 6 && Math.abs(q[1] - ly) < 16)) return;
      placed.push([lx, ly, chars]);
      const t = document.createElement("span");
      t.className = "live-ten";
      t.textContent = num;
      t.style.left = (lx * 100) / w + "%";
      t.style.top = (ly * 100) / h + "%";
      el.rig.appendChild(t);
    });
    el.rig.classList.toggle("line", layout === "line");
    el.rig.classList.toggle("circle", layout === "circle");
    el.rig.classList.toggle("many", many);
    el.rig.classList.toggle("tiny", tiny);
  }

  // ---------------------------------------------------------------- estado do disparo
  function currentGroup() {
    // Último grupo com algum item disparado; -1 antes do primeiro
    const g = S.plan ? S.plan.groups : [];
    let cur = -1;
    g.forEach((grp, i) => { if (grp.idx.some((k) => S.fired.has(k))) cur = i; });
    return cur;
  }
  function nextGroupIndex() {
    const g = S.plan ? S.plan.groups : [];
    for (let i = 0; i < g.length; i++)
      if (!g[i].idx.every((k) => S.fired.has(k))) return i;
    return -1;
  }

  function renderRig() {
    const p = S.plan;
    const firedCams = new Set(), nextCams = new Set();
    if (p && !p.all) {
      p.shots.forEach((s, i) => { if (S.fired.has(i + 1)) firedCams.add(s.cam); });
      const ni = nextGroupIndex();
      if (ni >= 0 && (S.phase === "firing")) p.groups[ni].idx.forEach((k) => nextCams.add(p.shots[k - 1].cam));
    }
    rigNodes().forEach((node) => {
      const name = node.dataset.name;
      const allFired = p && p.all && (S.phase === "receiving" || S.phase === "done");
      node.classList.toggle("on", (firedCams.has(name) || allFired) && !S.failed.has(name) && !S.lost.has(name));
      node.classList.toggle("next", nextCams.has(name) && !firedCams.has(name));
      node.classList.toggle("bad", S.failed.has(name) || S.lost.has(name));
      node.classList.toggle("idle", !p || S.phase === "idle" || S.phase === "countdown");
    });
  }
  // Clarão na tela a cada disparo (reinicia a animação se ainda estiver no meio)
  function flashScreen() {
    if (!el || !S.open) return;
    el.flash.classList.remove("on");
    void el.flash.offsetWidth;
    el.flash.classList.add("on");
  }
  function flashCam(name) {
    rigNodes().forEach((node) => {
      if (node.dataset.name !== name) return;
      node.classList.add("cur");
      setTimeout(() => node.classList.remove("cur"), FLASH_MS);
    });
  }

  function renderBar() {
    const p = S.plan;
    const audience = S.opts.mode === "audience";
    if (!p || p.all || !p.shots.length || S.phase === "cancelled" || S.phase === "failed" || (audience && S.phase !== "firing") || S.play.urls.length) { el.bar.classList.add("hidden"); return; }
    el.bar.classList.remove("hidden");
    const total = Math.max(1, p.shots[p.shots.length - 1].t);
    if (el.ticks.childElementCount !== p.groups.length) {
      // Um traço por rodada (grupo), com as câmeras dela embaixo ("1–3", "4", "7–9")
      el.ticks.innerHTML = "";
      p.groups.forEach((g) => {
        const i = document.createElement("i");
        i.style.left = (100 * g.t) / total + "%";
        const nums = g.idx.map((k) => p.shots[k - 1].number).sort((a, b) => a - b);
        const consecutive = nums.every((n, j) => j === 0 || n === nums[j - 1] + 1);
        const label = document.createElement("span");
        label.textContent = nums.length === 1 ? String(nums[0]) : consecutive ? nums[0] + "–" + nums[nums.length - 1] : nums.join(",");
        i.appendChild(label);
        el.ticks.appendChild(i);
      });
      // Muitas rodadas (forma A, decisão do dono em 2026-11-23): os traços e os números aparecem só na primeira
      // câmera e de 10 em 10 (ou de 20, 50... se nem assim cabem); com rodadas de várias câmeras, onde cabem
      const bw = el.bar.clientWidth || 1, crowded = bw / p.groups.length < 30;
      el.bar.classList.toggle("crowded", crowded);
      if (crowded) {
        const ticks = Array.from(el.ticks.children), X = (k) => (bw * p.groups[k].t) / total;
        const single = p.groups.every((g) => g.idx.length === 1);
        let step = 10;
        if (single) [10, 20, 50, 100, 200, 500].some((v) => { step = v; return (bw / p.groups.length) * v >= 34; });
        let lastX = -1e9;
        ticks.forEach((i, k) => {
          const num = p.shots[p.groups[k].idx[0] - 1].number;
          const main = k === 0 || (single ? num % step === 0 && X(k) - lastX >= 30 : X(k) - lastX >= 64 && bw - X(k) >= 64) || (!single && k === ticks.length - 1);
          if (main) lastX = X(k);
          i.classList.toggle("main", main);
        });
      }
    }
    const ni = nextGroupIndex();
    Array.from(el.ticks.children).forEach((i, k) => {
      const done = p.groups[k].idx.every((idx) => S.fired.has(idx));
      i.classList.toggle("done", done);
      i.classList.toggle("next", S.phase === "firing" && k === ni);
    });
    let pct = 0;
    if (S.phase === "firing") pct = Math.min(100, (100 * (performance.now() - S.t0)) / total);
    else if (S.phase === "receiving" || S.phase === "done") pct = 100;
    el.fill.style.width = pct + "%";
  }

  // Texto grande no meio (contagem, "k / n", segundos até o próximo grupo)
  function renderCenter() {
    const p = S.plan;
    const audience = S.opts.mode === "audience";
    const big = (n, sub, word) => { el.big.textContent = n; el.sub.textContent = sub; el.big.classList.toggle("word", !!word); el.big.classList.remove("hidden"); el.sub.classList.toggle("hidden", !sub); el.st.classList.add("hidden"); };
    const status = (n, t, large) => { el.stN.textContent = n; el.stT.textContent = t; el.st.classList.toggle("large", !!large); el.root.classList.toggle("large-status", !!large); el.st.classList.remove("hidden"); el.big.classList.add("hidden"); el.sub.classList.add("hidden"); };
    const nothing = () => { el.big.classList.add("hidden"); el.sub.classList.add("hidden"); el.st.classList.add("hidden"); };
    el.root.classList.remove("large-status");
    el.next.textContent = "";
    el.next.classList.add("hidden");

    switch (S.phase) {
      case "idle":
        if (audience) nothing();
        else status("", S.cams.length ? "Ready · " + planSummary() : "Waiting for cameras");
        break;
      case "countdown":
        // "Preparar, apontar, fogo": Ready nos primeiros segundos, Aim a 2 s, Fire! no último
        big(String(S.countdown), S.countdown >= 3 ? "Ready" : S.countdown === 2 ? "Aim" : "Fire!");
        break;
      case "firing": {
        const n = p.shots.length;
        const ni = nextGroupIndex();
        const now = performance.now() - S.t0;
        const nextIn = ni >= 0 ? p.groups[ni].t - now : 0;
        // Intervalo entre o próximo grupo e o anterior (sempre o grupo anterior, mesmo
        // enquanto o próximo está disparando câmera a câmera: senão o intervalo dava zero
        // por um instante e aparecia um "Fire!" grande piscando)
        const gap = ni > 0 ? p.groups[ni].t - p.groups[ni - 1].t : 0;
        const pauses = p.groups.some((g, i) => i > 0 && g.t - p.groups[i - 1].t > NUMERIC_GAP_MS);
        const nextCams = ni >= 0 ? p.groups[ni].idx.map((k) => p.shots[k - 1].number) : [];
        if (ni >= 0 && gap > NUMERIC_GAP_MS && nextIn > 0) {
          // Intervalo longo: contagem em números (no modo Operator, sem cobrir as câmeras).
          // Para quem é fotografado, grupos com pausa são poses diferentes: "Next pose" na
          // contagem e "Hold still" só no último meio segundo antes de disparar
          const label = nextCams.length > 1 ? "Next group: cameras " + camList(nextCams) : "Next: camera " + nextCams[0];
          if (audience) big(fmtS(nextIn), nextIn <= 500 ? "Fire!" : "Next pose");
          else status(fmtS(nextIn), label, true);
        } else if (audience) {
          // Plano com pausas: na hora do grupo fica o "0.0 s · Fire!" da contagem (sem a palavra
          // grande piscando); disparos seguidos (intervalos curtos) ou todas de uma vez: "Fire!"
          if (pauses) big("0.0 s", "Fire!");
          else big("Fire!", "", true);
        } else {
          const k = S.fired.size;
          status(k + " / " + n, k ? "Firing · camera " + camNumber(p.shots[Math.max(...S.fired) - 1].cam) : "Firing");
        }
        if (!audience && ni >= 0 && nextIn > 0 && !(gap > NUMERIC_GAP_MS)) {
          el.next.textContent = (nextCams.length > 1 ? "Next: cameras " + camList(nextCams) : "Next: camera " + nextCams[0]) + " in " + fmtS(nextIn);
          el.next.classList.remove("hidden");
        }
        break;
      }
      case "receiving":
        if (audience) big(S.play.urls.length ? "" : "Got it!", "", true);
        else status(S.received.done + " / " + S.received.total, "Receiving photos");
        break;
      case "done":
        if (audience) nothing();
        else {
          const n = S.received.total || (p ? p.shots.length : 0);
          status(S.received.done + " / " + n + " received", S.play.urls.length ? (multiOn() ? (S.multi.pinned ? "Playing session " + (S.multi.cur + 1) : "Playing all sessions") : "Playing the sequence")
            : (S.lost.size ? "Some photos did not arrive" : "Done"));
        }
        break;
      case "cancelled":
        big("Cancelled", "", true);
        break;
      case "failed":
        big("Stopped", "The session stopped before the end", true);
        break;
    }
  }

  function renderTop() {
    const p = S.plan;
    const audience = S.opts.mode === "audience";
    let info = "";
    if (!audience) {
      if (S.phase === "done" && S.elapsedMs > 0) info = "Done · " + S.received.done + " photos · " + fmtS(S.elapsedMs);
      else info = planSummary();
    }
    el.topInfo.textContent = info;
    const sessions = p ? p.sessions : S.session.total;
    const multi = multiOn();
    // No fim de um disparo com várias sessões: o Operator ganha ‹ Session 2 of 3 › e o estado; o Audience, o texto
    el.topRight.textContent = multi ? (audience ? "Session " + (S.multi.cur + 1) + " of " + S.multi.list.length : "")
      : !audience && sessions > 1 ? "Session " + S.session.index + " of " + sessions : "";
    el.topRight.classList.toggle("live-sess-aud", multi && audience);
    el.sess.classList.toggle("hidden", !(multi && !audience));
    el.reset.classList.toggle("hidden", !(S.phase === "done" && S.play.urls.length));
    el.playMore.classList.toggle("hidden", el.reset.classList.contains("hidden") && el.sess.classList.contains("hidden"));
    if (multi && !audience) {
      el.sessLabel.textContent = "Session " + (S.multi.cur + 1) + " of " + S.multi.list.length;
      el.sessMode.textContent = S.multi.pinned ? "Pinned" : "Playing all";
      el.sessMode.classList.toggle("pinned", S.multi.pinned);
      el.sessAll.classList.toggle("hidden", !S.multi.pinned);
    }
    el.hint.textContent =
      S.phase === "countdown" || S.phase === "firing" || S.phase === "receiving" ? "Esc · cancel"
      : (multi && !audience ? "← → · other sessions    " + (S.multi.pinned ? "A · play all    " : "") : "")
        + "Space · " + (S.phase === "done" ? "shoot again" : "bullet time") + "    F · full screen    Esc · " + (S.opts.display === "full" ? "leave full screen" : "close");
    el.legend.classList.toggle("hidden", audience || !p || p.all || S.phase === "idle" || S.phase === "countdown" || !!S.play.urls.length);
  }

  function render() {
    if (!el || !S.open) return;
    renderTop();
    renderCenter();
    renderRig();
    renderBar();
    renderPlayback();
    const showRig = S.opts.mode === "operator" && !["countdown", "cancelled", "failed"].includes(S.phase) && !S.play.urls.length;
    el.root.classList.toggle("has-rig", showRig);
    el.root.classList.toggle("playing", !!S.play.urls.length);
    // As posições dependem do tamanho da área, que só existe com ela visível
    if (showRig && !S.rigVisible) layoutRig();
    S.rigVisible = showRig;
  }

  // Relógio da contagem: um timer fixo (requestAnimationFrame fica lento numa janela
  // que não está em foco)
  function tick() {
    if (!S.open || S.phase !== "firing") { clearInterval(S.raf); S.raf = 0; return; }
    renderCenter();
    renderBar();
  }
  function startTicking() { if (!S.raf) S.raf = setInterval(tick, 40); }

  // ---------------------------------------------------------------- sequência tocando em loop
  function stopPlayback() {
    clearInterval(S.play.timer);
    S.play = { urls: [], i: 0, dir: 1, timer: 0, waiting: false };
    if (el) { el.film.innerHTML = ""; el.film.dataset.key = ""; el.stageImg.removeAttribute("src"); }
  }
  function renderPlayback() {
    const urls = S.play.urls;
    el.film.classList.toggle("hidden", !urls.length);
    el.stage.classList.toggle("hidden", !urls.length);
    if (!urls.length) { el.root.classList.remove("film-win"); return; }
    // Muitas fotos (forma B, decisão do dono em 2026-11-23): as miniaturas não cabem num tamanho que se veja, então
    // aparecem só as vizinhas da foto atual (até quatro de cada lado), com o número embaixo; a fileira anda junto
    const n = urls.length, room = (el.root.clientWidth || 1000) - 56;
    const win = n * 46 > room;
    const show = win ? Math.max(3, Math.min(9, n, (Math.floor((room - 150) / 92) - 1) | 1)) : n;
    const key = (win ? "w" + show + "|" : "") + urls.join("|");
    el.film.classList.toggle("win", win);
    el.root.classList.toggle("film-win", win);
    if (el.film.dataset.key !== key) {
      el.film.dataset.key = key;
      el.film.innerHTML = "";
      if (win) {
        const first = document.createElement("span"); first.className = "edge"; first.textContent = "1  ‹"; el.film.appendChild(first);
        for (let k = 0; k < show; ++k) el.film.appendChild(document.createElement("div"));
        const last = document.createElement("span"); last.className = "edge"; last.textContent = "›  " + n; el.film.appendChild(last);
      } else urls.forEach((u, i) => {
        const d = document.createElement("div");
        d.style.backgroundImage = "url(" + u + ")";
        d.title = String(i + 1);
        el.film.appendChild(d);
      });
    }
    const slots = Array.from(el.film.querySelectorAll("div"));
    if (win) {
      const start = Math.max(0, Math.min(n - show, S.play.i - ((show - 1) >> 1)));
      slots.forEach((d, k) => {
        const i = start + k;
        if (d.dataset.n !== String(i + 1)) { d.dataset.n = String(i + 1); d.style.backgroundImage = "url(" + urls[i] + ")"; d.title = String(i + 1); }
        d.classList.toggle("cur", i === S.play.i);
        d.style.opacity = String(Math.max(0.3, 1 - Math.abs(i - S.play.i) * 0.13));
      });
    } else slots.forEach((d, i) => d.classList.toggle("cur", i === S.play.i));
    const url = urls[S.play.i];
    if (el.stageImg.getAttribute("src") !== url) el.stageImg.src = url;
  }
  // Vai e volta (1, 2, 3, 2, 1...) com Reverse loop; senão recomeça do início
  function restartPlayTimer() {
    clearInterval(S.play.timer);
    S.play.timer = 0;
    const n = S.play.urls.length;
    if (n < 2) return;
    S.play.timer = setInterval(() => {
      let lap = false;
      if (S.opts.reverse) {
        let next = S.play.i + (S.play.dir || 1);
        if (next >= n) { S.play.dir = -1; next = n - 2; }
        else if (next < 0) { S.play.dir = 1; next = 1; lap = true; }
        S.play.i = next;
      } else {
        S.play.i = (S.play.i + 1) % n;
        lap = S.play.i === 0;
      }
      // Uma volta inteira (1 → 9 → 1, ou 1 → 9): em "Playing all", a sessão seguinte
      if (lap && multiOn() && !S.multi.pinned) { showMulti((S.multi.cur + 1) % S.multi.list.length, true); render(); return; }
      renderPlayback();
    }, Math.round(220 / S.opts.speed));
  }
  // A lista de sessões do app (a mais nova primeiro), a cada aviso "sessions": guarda os nomes que já existiam
  // antes do disparo, para saber quais são deste disparo
  function noteSessions(list) {
    S.lastNames = (list || []).map((x) => x.name);
    // Sessões apagadas (ou que saíram da lista) não continuam tocando: tira da volta; se não sobrar nenhuma, Reset
    const have = new Set(S.lastNames);
    if (S.multi.active) {
      const keep = S.multi.list.filter((x) => have.has(x.name));
      if (keep.length !== S.multi.list.length) {
        if (!keep.length) { resetView(); return; }
        const curName = S.multi.list[S.multi.cur] && S.multi.list[S.multi.cur].name;
        S.multi.list = keep;
        if (keep.length < 2) { S.multi.active = false; S.play.name = keep[0].name; S.play.urls = keep[0].urls; S.play.i = 0; restartPlayTimer(); render(); return; }
        const k = keep.findIndex((x) => x.name === curName);
        showMulti(k >= 0 ? k : 0, false);
        render();
      }
    } else if (S.play.name && S.play.urls.length && !have.has(S.play.name)) resetView();
  }
  // fotos: [{file, order}] da sessão nova; load(session, file) -> Promise<url>; list: a lista do app (a mais nova primeiro).
  // O app manda a lista só no fim do disparo inteiro: com "Sessions" > 1, as sessões deste disparo são as primeiras
  // da lista que não existiam antes dele (no máximo "Sessions")
  function playback(photos, load, name, list) {
    if (!S.open || !S.play.waiting) return;
    S.play.waiting = false;
    const loadAll = (ph, sname) => Promise.all(ph.slice().sort((a, b) => a.order - b.order).map((x) => Promise.resolve(load(sname, x.file)).catch(() => null)))
      .then((urls) => urls.filter(Boolean));
    const total = S.session.total;
    const before = new Set(S.multi.before || []);
    // As sessões de um disparo têm o mesmo código no nome ("2026-11-05_01-02-03_AB12_session_02"): junta pelo código
    // da mais nova (entre as "Sessions" mais novas: as câmeras simuladas usam sempre "FAKE"), em ordem de sessão; sem código, as primeiras da lista que não existiam antes do disparo
    const code = (n) => { const m = /_([A-Z0-9]+)_session_(\d+)$/.exec(n || ""); return m ? { id: m[1], k: +m[2] } : null; };
    const mineCode = code(name);
    let mine = [];
    if (total > 1 && Array.isArray(list)) {
      mine = mineCode
        ? list.slice(0, total).filter((x) => { const c = code(x.name); return c && c.id === mineCode.id && x.photos && x.photos.length; }).sort((a, b) => code(a.name).k - code(b.name).k)
        : list.slice(0, total).filter((x) => !before.has(x.name) && x.photos && x.photos.length).reverse();
    }
    if (mine.length > 1) {
      Promise.all(mine.map((x) => loadAll(x.photos, x.name).then((urls) => ({ name: x.name, urls })))).then((all) => {
        if (!S.open || S.phase !== "done") return;
        S.multi.list = all.filter((x) => x.urls.length);
        if (S.multi.list.length > 1) { S.multi.active = true; S.multi.pinned = false; clearTimeout(S.multi.pinTimer); showMulti(0, false); render(); return; }
        S.play.urls = S.multi.list.length ? S.multi.list[0].urls : [];
        S.play.i = 0; S.play.dir = 1; restartPlayTimer(); render();
      });
      return;
    }
    loadAll(photos, name).then((urls) => {
      if (!S.open || S.phase !== "done") return;
      S.play.name = name || "";
      S.play.urls = urls;
      S.play.i = 0;
      S.play.dir = 1;
      restartPlayTimer();
      render();
    });
  }
  // Reset (decisão do dono, 2026-11-05): para a sequência e volta para a tela de pronto ("Ready · …")
  function resetView() {
    clearTimeout(S.multi.pinTimer);
    S.multi = { list: [], cur: 0, pinned: false, active: false, pinTimer: 0, before: S.multi.before };
    S.play.name = "";
    stopPlayback();
    S.phase = "idle";
    S.received = { done: 0, total: 0 };
    S.elapsedMs = 0;
    render();
  }
  function multiOn() { return S.multi.active && S.multi.list.length > 1 && S.phase === "done"; }
  // Mostra a sessão k (do começo). broadcast: o Operator avisa as outras janelas Live (o Audience acompanha)
  function showMulti(k, broadcast) {
    const n = S.multi.list.length;
    if (!n) return;
    S.multi.cur = ((k % n) + n) % n;
    S.play.urls = S.multi.list[S.multi.cur].urls;
    S.play.i = 0;
    S.play.dir = 1;
    restartPlayTimer();
    if (broadcast && S.opts.mode === "operator" && cb.pick) cb.pick(S.multi.cur, S.multi.pinned);
  }
  // ‹ › / ← → (pinned = true) ou "Play all" / A / os 15 s (pinned = false)
  function pickSession(k, pinned) {
    if (!multiOn()) return;
    S.multi.pinned = pinned;
    clearTimeout(S.multi.pinTimer);
    if (pinned) S.multi.pinTimer = setTimeout(() => { if (multiOn() && S.multi.pinned) pickSession(S.multi.cur, false); }, PIN_MS);
    if (pinned) showMulti(k, true);
    else if (S.opts.mode === "operator" && cb.pick) cb.pick(S.multi.cur, false);  // continua de onde está
    render();
  }
  // Aviso de outra janela Live (livePick): segue a mesma sessão
  function remotePick(k, pinned) {
    if (!S.multi.active || !S.multi.list.length) return;
    const same = k === S.multi.cur && pinned === S.multi.pinned;
    if (same) return;
    S.multi.pinned = pinned;
    clearTimeout(S.multi.pinTimer);
    if (pinned) S.multi.pinTimer = setTimeout(() => { if (S.multi.pinned) { S.multi.pinned = false; render(); } }, PIN_MS);
    if (k !== S.multi.cur) showMulti(k, false);
    render();
  }

  // ---------------------------------------------------------------- avisos do programa
  function resetShot() {
    S.fired = new Set();
    S.failed = new Set();
    S.lost = new Set();
    S.received = { done: 0, total: 0 };
    S.elapsedMs = 0;
    stopPlayback();
  }
  const handlers = {
    livePlan(e) {
      clearTimeout(S.multi.pinTimer);
      S.multi = { list: [], cur: 0, pinned: false, active: false, pinTimer: 0, before: (S.lastNames || []).slice() };  // disparo novo: começa em "Playing all"
      S.plan = { all: !!e.all, countdown: e.countdown, sessions: e.sessions, shots: e.shots || [], groups: groupsOf(e.shots || []) };
      S.session = { index: 1, total: e.sessions };
      S.phase = "idle";
      resetShot();
      if (el) { el.ticks.innerHTML = ""; }
    },
    sessionStarted(e) {
      S.session = { index: e.index, total: e.total };
      S.phase = "idle";
      resetShot();
      if (el) el.ticks.innerHTML = "";
    },
    countdownStarted(e) { S.phase = "countdown"; S.countdown = e.seconds; },
    countdownTick(e) { S.phase = "countdown"; S.countdown = e.seconds; },
    trigger() {
      S.t0 = performance.now();
      if (S.plan && S.plan.all) {
        S.phase = "receiving";
        S.received.total = S.plan.shots.length;
        flashScreen();
        if (el) rigNodes().forEach((n) => flashCam(n.dataset.name));
      } else {
        S.phase = "firing";
        startTicking();
      }
    },
    shotFired(e) {
      if (!S.plan || S.plan.all) return;
      S.fired.add(e.index);
      // Acerta o relógio pelo disparo que chegou, só para a frente: um disparo atrasado
      // (câmeras de um grupo saem uma por vez) adia os próximos; nunca volta a contagem
      const shot = S.plan.shots[e.index - 1];
      if (shot) S.t0 = Math.max(S.t0, performance.now() - shot.t);
      if (e.ok) { flashCam(e.camera); flashScreen(); } else S.failed.add(e.camera);
      if (e.index >= e.total) {
        S.phase = "receiving";
        S.elapsedMs = shot ? shot.t : 0;
        S.received.total = e.total - S.failed.size;
      }
    },
    shotFailed(e) { S.failed.add(e.camera); },
    waitingDownloads() { if (S.phase === "firing" && S.plan && S.plan.all) S.phase = "receiving"; },
    downloadProgress(e) {
      S.received = { done: e.done, total: e.total };
      if (S.phase === "firing" && S.plan && S.plan.all) S.phase = "receiving";
    },
    downloadTimeout(e) { (e.lost || []).forEach((n) => S.lost.add(n)); },
    sessionCompleted() {
      S.phase = "done";
      S.play.waiting = true;
    },
    sessionInterrupted() { S.phase = "failed"; },
    sequenceCancelled() { S.phase = "cancelled"; stopPlayback(); S.multi.active = false; },
    livePick(e) { remotePick(+e.session || 0, !!e.pinned); },
    sequenceFinished(e) {
      if (S.phase === "cancelled") return;
      if (!e.completed && S.phase !== "done") S.phase = "failed";
    },
  };

  function handle(event) {
    const h = handlers[event.type];
    if (!h) return;
    h(event);
    render();
  }

  // ---------------------------------------------------------------- API
  // callbacks: shoot, cancel, save(opções), display(opções), setSound(som), close, another
  // opts: opções desta janela (objeto ou JSON); sound: {sound, sounds}; screens: [{name, primary}]
  function init(callbacks, opts, sound, screens) {
    cb = callbacks || {};
    build();
    let parsed = opts || {};
    if (typeof parsed === "string") { try { parsed = JSON.parse(parsed) || {}; } catch (err) { parsed = {}; } }
    S.screens = Array.isArray(screens) ? screens : [];
    if (sound) Object.assign(S.sound, sound);
    setOpts(Object.assign({}, DEFAULTS, parsed), true);
  }
  // Quantas janelas Live estão abertas (aviso do app ao abrir/fechar uma)
  // e o número desta janela entre as abertas (1 = "Live", 2 = "Live 2")
  function setLives(n, rank) {
    S.lives = n || 0;
    if (rank) {
      const name = rank === 1 ? "Stillpoint · Live" : "Stillpoint · Live " + rank;
      document.title = name;
      const b = $("liveTop") && $("liveTop").querySelector("b");
      if (b) b.textContent = name;
    }
    if (el) renderOpts();
  }
  function setSoundState(sound) { Object.assign(S.sound, sound || {}); renderOpts(); }
  function setScreens(screens) {
    S.screens = Array.isArray(screens) ? screens : [];
    // Em tela cheia num monitor que sumiu (TV desligada): passa para o principal
    if (S.opts.display === "full" && S.screens.length && !S.screens.some((sc) => sc.name === S.opts.screen)) {
      const main = S.screens.find((sc) => sc.primary) || S.screens[0];
      setOpts({ display: "full", screen: main.name, applyDisplay: true });
    }
    renderOpts();
  }
  function setCameras(list) {
    S.cams = (list || []).filter((c) => c.connected).map((c) => ({ name: c.name, number: c.order, model: c.model, connected: true }))
      .sort((a, b) => a.number - b.number);
    if (el && S.open) { buildRig(); render(); }
  }
  function open() {
    if (!el) return;
    S.open = true;
    el.root.classList.remove("hidden");
    renderOpts();
    buildRig();
    render();
    showTools();
    if (S.phase === "firing") startTicking();
    if (cb.opened) cb.opened();
  }
  function close() {
    if (!el) return;
    // Em tela cheia, Close só sai da tela cheia (como o Esc); fechar de verdade é o passo
    // seguinte, já em janela (decisão de 2026-10-28)
    if (S.opts.display === "full") { setOpts({ display: "window" }); return; }
    if (cb.close) { cb.close(); return; }  // janela separada: o app esconde a janela
    S.open = false;
    el.root.classList.add("hidden");
  }
  function isOpen() { return S.open; }
  function options() { return Object.assign({}, S.opts); }

  return { init, setCameras, open, close, isOpen, handle, playback, noteSessions, options, setOptions: setOpts, setSound: setSoundState, setScreens, setLives };
})();
